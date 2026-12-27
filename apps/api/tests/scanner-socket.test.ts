import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { type Server, type Socket, connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ScannerClientOptions, scanWithScanner } from "../src/scanner/client.js";
import {
  SCAN_LIMITS,
  SCAN_LIMIT_SETTINGS,
  loadScanLimits,
  parseScanLimits,
} from "../src/scanner/limits.js";
import { unfinishedFacts } from "../src/scanner/factcheck.js";
import { encodeFacts, encodeRequest, parseRequest } from "../src/scanner/protocol.js";
import { type ScannerServerOptions, createScannerServer } from "../src/scanner/server.js";
import { SHA, archive, chunks, file, header, ROOT } from "./archive-fixtures.js";

const code = (value: string) => expect.objectContaining({ name: "ScanError", code: value });
const good = gzipSync(archive(file("a.ts", "one\n"), file("b.md", "two\n")));

let folder: string;
let socketPath: string;
let cleanups: (() => Promise<unknown> | void)[];

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "devmirror-scanner-"));
  socketPath = join(folder, "s.sock");
  cleanups = [];
});

afterEach(async () => {
  for (const cleanup of cleanups) await cleanup();
  rmSync(folder, { recursive: true, force: true });
});

const listen = (server: Server) =>
  new Promise<void>((resolve) => server.listen(socketPath, () => resolve()));

async function startScanner(options: ScannerServerOptions = {}): Promise<void> {
  const { server, close } = createScannerServer({ execArgv: ["--import", "tsx"], ...options });
  await listen(server);
  cleanups.push(close);
}

/** A scanner under an attacker's control: `behave` gets the raw connection. */
async function startHostile(behave: (socket: Socket) => void): Promise<void> {
  const sockets = new Set<Socket>();
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    sockets.add(socket);
    socket.on("error", () => undefined);
    behave(socket);
  });
  await listen(server);
  cleanups.push(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
}

const scan = (options: Partial<ScannerClientOptions> = {}) =>
  scanWithScanner({
    socketPath,
    source: chunks(good),
    commitSha: SHA,
    limits: { ...SCAN_LIMITS },
    timeoutMs: 20_000,
    ...options,
  });

/** An archive that never finishes: the first bytes, then silence. */
async function* endless(): AsyncGenerator<Uint8Array> {
  yield good.subarray(0, 50);
  await new Promise(() => undefined);
}

describe("the scanner over its socket", { timeout: 20_000 }, () => {
  it("scans, and the next scan gets a fresh child", async () => {
    await startScanner();
    const first = await scan();
    expect(first.files.map((entry) => entry.path)).toEqual(["a.ts", "b.md"]);
    expect(first.summary.commitVerified).toBe(true);
    expect(await scan()).toEqual(first);
  });

  it("passes on the refusal of a malicious archive, then still works", async () => {
    await startScanner();
    const evil = gzipSync(archive(header({ name: `${ROOT}/../../etc/cron.d/x` })));
    await expect(scan({ source: chunks(evil) })).rejects.toEqual(code("ARCHIVE_UNSAFE_PATH"));
    expect((await scan()).files).toHaveLength(2);
  });

  it("refuses a second scan while one runs; a health check does not disturb it", async () => {
    await startScanner({ slotWaitMs: 300 });
    const controller = new AbortController();
    const running = scan({ source: endless(), signal: controller.signal });
    running.catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await new Promise<void>((resolve) => {
      const probe = connect(socketPath, () => probe.end());
      probe.on("close", () => resolve()).resume();
    });
    await expect(scan()).rejects.toEqual(code("SCANNER_BUSY"));
    controller.abort(new Error("cancelled"));
    await expect(running).rejects.toThrow("cancelled");
    // The disconnect killed the child, so the slot becomes free again.
    await expect
      .poll(
        () =>
          scan().then(
            (result) => result.files.length,
            () => 0,
          ),
        { timeout: 10_000 },
      )
      .toBe(2);
  });

  it("links files, and uses their configuration", async () => {
    await startScanner();
    const source = () =>
      chunks(
        gzipSync(
          archive(
            file("a.ts", 'import { b } from "@/b";\nb();\n'),
            file("src/b.ts", "export function b() {}\n"),
            file("tsconfig.json", '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }'),
          ),
        ),
      );
    const { links } = await scan({ source: source() });
    expect(links.relations.map(({ type, target }) => [type, target.index, target.symbol])).toEqual([
      ["IMPORTS", 1, null],
      ["CALLS", 1, 0],
    ]);
    expect(links.outcomes.map((outcome) => outcome?.status)).toEqual([
      "resolved",
      "resolved",
      undefined,
    ]);
  });

  it("parses, and a file that hangs the parser does not stop the others", async () => {
    await startScanner();
    const { files, parse } = await scan({
      source: chunks(
        gzipSync(
          archive(
            file("a.ts", "export function one() {}\n"),
            file("hang.ts", "async(".repeat(24)),
            file("b.js", "class Two {}\n"),
            file("c.md", "text\n"),
            file("d.min.js", "var skipped;\n"),
          ),
        ),
      ),
      limits: { ...SCAN_LIMITS, maxFileParseMs: 700 },
    });
    expect(files.map((entry) => [entry.path, entry.parse, entry.symbols[0]?.name])).toEqual([
      ["a.ts", "parsed", "one"],
      ["hang.ts", "timed_out", undefined],
      ["b.js", "parsed", "Two"],
      ["c.md", null, undefined],
      ["d.min.js", "skipped", undefined],
    ]);
    expect(parse).toMatchObject({ symbols: 2, files: { parsed: 2, timed_out: 1, skipped: 1 } });
  });

  it("a scan that dies takes its parser with it, even one stuck in a file", async () => {
    await startScanner();
    /** The parent of a process, or undefined once it is gone (or only waits to be reaped). */
    const parentOf = (pid: string) => {
      try {
        const [state, parent] = readFileSync(`/proc/${pid}/stat`, "utf8")
          .replace(/^.*\) /, "")
          .split(" ");
        return state === "Z" ? undefined : parent;
      } catch {
        return undefined;
      }
    };
    // Processes started by a scan of this test: this process's grandchildren.
    const grandchildren = () =>
      readdirSync("/proc").filter((pid) => {
        const parent = /^\d+$/.test(pid) ? parentOf(pid) : undefined;
        return (
          parent !== undefined &&
          parentOf(parent) === String(process.pid) &&
          readFileSync(`/proc/${pid}/cmdline`, "utf8").includes("src/scanner/parser.ts")
        );
      });
    const hanging = gzipSync(archive(file("hang.ts", "async(".repeat(24))));
    const scanning = scan({ source: chunks(hanging) });
    scanning.catch(() => undefined);
    await expect.poll(grandchildren, { timeout: 5_000, interval: 20 }).toHaveLength(1);
    const [parser = ""] = grandchildren();
    expect(readFileSync(`/proc/${parser}/cmdline`, "utf8")).toContain("--max-old-space-size=192\0");
    // Until the parser is inside the file, where it can notice nothing.
    await new Promise((resolve) => setTimeout(resolve, 900));
    process.kill(Number(parentOf(parser)), "SIGKILL");
    await expect(scanning).rejects.toEqual(code("SCANNER_FAILED"));
    // Before the file's own limit of 2 s, which nobody would enforce any more.
    await expect.poll(() => parentOf(parser), { timeout: 600, interval: 20 }).toBe(undefined);
  });

  it("names skipped in bulk never make the worker refuse the run", async () => {
    await startScanner();
    const source = "a[0]=".repeat(990) + `class{${"5(){}".repeat(990)}}`;
    // Counted per target, one file would exceed what this scan may report.
    const { files, parse } = await scan({
      source: chunks(gzipSync(archive(file("a.js", source), file("b.ts", "class B {}\n")))),
      limits: { ...SCAN_LIMITS, maxParsedBytes: 20_000 },
    });
    expect(files.map((entry) => entry.parse)).toEqual(["parsed", "parsed"]);
    expect(parse).toMatchObject({ symbols: 1, skippedNames: 991 });
  });

  it("a new scan waits for one whose worker left while a file was being parsed", async () => {
    await startScanner();
    const controller = new AbortController();
    const scanning = scan({
      source: chunks(gzipSync(archive(file("hang.ts", "async(".repeat(24)), file("b.ts")))),
      signal: controller.signal,
    });
    scanning.catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    controller.abort(new Error("cancelled"));
    await expect(scanning).rejects.toThrow("cancelled");
    expect((await scan()).files).toHaveLength(2);
  });

  it("kills a child that hangs, and one that dies gives no result", async () => {
    const hang = join(folder, "hang.mjs");
    writeFileSync(hang, "process.stdin.resume(); setInterval(() => {}, 1000);");
    await startScanner({ childPath: hang, deadlineMs: 700, execArgv: [] });
    await expect(scan()).rejects.toEqual(code("SCANNER_FAILED"));
  });

  it("gives the child no environment", async () => {
    const show = join(folder, "env.mjs");
    writeFileSync(
      show,
      `const keys = Object.keys(process.env).filter((k) => k !== "NODE_ENV");
       process.stdin.resume().on("end", () => {
         console.log(JSON.stringify({ t: "error", code: keys.length ? "SCANNER_BAD_REQUEST" : "SCANNER_BUSY" }));
       });`,
    );
    process.env.DEVMIRROR_TEST_CANARY = "canary";
    cleanups.push(() => void delete process.env.DEVMIRROR_TEST_CANARY);
    await startScanner({ childPath: show, execArgv: [] });
    await expect(scan()).rejects.toEqual(code("SCANNER_BUSY"));
  });

  it("frees the slot when the worker leaves without reading a finished scan's answer", async () => {
    await startScanner();
    const files = Array.from({ length: 1_500 }, (_, index) => file(`${index}.ts`, "x\n"));
    const socket = connect(socketPath);
    socket.on("error", () => undefined);
    // Never reads: the answer (over 200 KB) stays in the scanner's pipes.
    socket.pause();
    socket.write(encodeRequest({ commitSha: SHA, limits: SCAN_LIMITS }));
    socket.end(gzipSync(archive(...files)));
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    socket.destroy();
    expect((await scan()).files).toHaveLength(2);
  });

  it("refuses limits above its own ceiling", async () => {
    await startScanner();
    await expect(scan({ limits: { ...SCAN_LIMITS, maxFiles: 5_001 } })).rejects.toEqual(
      code("SCANNER_BAD_REQUEST"),
    );
  });

  it("closes a connection that never sends anything", async () => {
    await startScanner({ idleMs: 100 });
    await new Promise<void>((resolve) => {
      connect(socketPath)
        .on("close", () => resolve())
        .resume();
    });
  });
});

describe("the worker never trusts the scanner", { timeout: 20_000 }, () => {
  const summary = (files: number) => ({
    entries: 10,
    directories: 1,
    files,
    caseCollisions: 0,
    extractedBytes: 10,
    commitVerified: true,
    skipped: {
      symlink: 0,
      excluded_directory: 0,
      unprintable_path: 0,
      path_too_long: 0,
      path_too_deep: 0,
      file_too_large: 0,
      binary: 0,
      lfs_pointer: 0,
    },
  });
  const entry = {
    t: "file",
    path: "a.ts",
    language: "typescript",
    sha256: "0".repeat(64),
    size: 3,
    lines: 1,
    generated: false,
    parse: "parsed",
    symbols: 0,
  };
  const parse = ({ symbols = 0, skippedNames = 0, ...files }: Record<string, number> = {}) => ({
    files: {
      parsed: 0,
      partial: 0,
      skipped: 0,
      timed_out: 0,
      too_complex: 0,
      limit_reached: 0,
      not_parsed: 0,
      ...files,
    },
    symbols,
    skippedNames,
  });
  const symbol = (...row: unknown[]) => ({
    t: "symbol",
    symbol: row.length > 0 ? row : ["variable", "a", "a", 1, 1, null, false],
  });
  const NO_LINKS = { packages: 0, routes: 0, relations: 0 };
  /** What became of the references of the files at these positions. */
  const resolved = (...files: number[]) => ({
    t: "links",
    kind: "outcomes",
    rows: files.map((index) => [index, 0, {}]),
  });
  const FACTS = [...encodeFacts(unfinishedFacts())].join("");
  /** Answers with these lines after reading the whole upload. */
  const answer = (...lines: unknown[]) =>
    startHostile((socket) => {
      socket.resume().on("end", () => {
        for (const line of lines) {
          // Every complete answer has facts; "without facts" below leaves them out.
          const text = typeof line === "string" ? line : JSON.stringify(line);
          if (text.startsWith('{"t":"done"')) socket.write(FACTS);
          socket.write((typeof line === "string" ? line : JSON.stringify(line)) + "\n");
        }
      });
    });

  it("accepts an exact answer and does not wait for the scanner to close", async () => {
    await answer({ ...entry, symbols: 1 }, symbol(), resolved(0), {
      t: "done",
      summary: summary(1),
      parse: parse({ parsed: 1, symbols: 1 }),
      links: NO_LINKS,
    });
    const { files, links } = await scan();
    expect(links.outcomes).toEqual([{ status: "resolved", counts: {} }]);
    expect(files.map((file) => [file.path, file.parse, file.symbols.length])).toEqual([
      ["a.ts", "parsed", 1],
    ]);
  });

  const withSymbol = { ...entry, symbols: 1 };
  const done = (files: number, totals: Record<string, number>) => ({
    t: "done",
    summary: summary(files),
    parse: parse(totals),
    links: NO_LINKS,
  });
  /** A call in line 1 of the file to its first symbol. */
  const call = [2, 0, null, 1, 0, 0, 7, 0, null, 0, 1, 1, 1];
  const calls = (...rows: unknown[][]) => ({ t: "links", kind: "relations", rows });

  it("accepts links between what it has accepted before", async () => {
    const totals = done(1, { parsed: 1, symbols: 1 });
    await answer(withSymbol, symbol(), calls(call), resolved(0), {
      ...totals,
      links: { ...NO_LINKS, relations: 1 },
    });
    expect((await scan()).links.relations).toMatchObject([
      { type: "CALLS", target: { kind: "symbol", index: 0, symbol: 0 }, method: "local" },
    ]);
  });

  it.each<[string, unknown[], object?]>([
    ["a relation to a symbol that does not exist", [entry, calls(call)]],
    ["links before the symbols", [withSymbol, resolved(0)]],
    ["a file after the links", [entry, resolved(0), { ...entry, path: "b.ts" }]],
    ["links with an extra field", [entry, { ...resolved(0), text: "secret" }]],
    ["no outcome for a parsed file", [entry, done(1, { parsed: 1 })]],
    [
      "wrong link totals",
      [entry, resolved(0), { ...done(1, { parsed: 1 }), links: { ...NO_LINKS, routes: 1 } }],
    ],
    [
      "an extra link total",
      [entry, resolved(0), { ...done(1, { parsed: 1 }), links: { ...NO_LINKS, secrets: 0 } }],
    ],
    [
      "no link totals",
      [entry, resolved(0), { t: "done", summary: summary(1), parse: parse({ parsed: 1 }) }],
    ],
    ["a symbol before any file", [symbol()]],
    ["more symbols than announced", [withSymbol, symbol(), symbol()]],
    ["fewer symbols than announced", [withSymbol, done(1, { parsed: 1 })]],
    ["another file before the symbols", [withSymbol, { ...entry, path: "b.ts" }]],
    ["a line outside the file", [withSymbol, symbol("variable", "a", "a", 1, 2, null, false)]],
    [
      "source text as a name",
      [withSymbol, symbol("variable", "a = 1", "a = 1", 1, 1, null, false)],
    ],
    ["a missing parent", [withSymbol, symbol("method", "a", "B.a", 1, 1, 0, false)]],
    ["an extra field on a symbol", [withSymbol, { ...symbol(), text: "secret" }]],
    ["an unknown status", [{ ...entry, parse: "fine" }]],
    ["no status for a parsed language", [{ ...entry, parse: null }]],
    ["a status for another language", [{ ...entry, path: "a.md" }]],
    ["a parsed generated file", [{ ...entry, generated: true }]],
    ["a skipped file that is not generated", [{ ...entry, parse: "skipped" }]],
    ["symbols of a file that timed out", [{ ...withSymbol, parse: "timed_out" }]],
    ["more symbols than one file may have", [{ ...entry, symbols: 2_001 }]],
    [
      "wrong symbol totals",
      [withSymbol, symbol(), resolved(0), done(1, { parsed: 1, symbols: 2 })],
    ],
    ["wrong status totals", [entry, resolved(0), done(1, { partial: 1 })]],
    ["an impossible skip count", [entry, resolved(0), done(1, { parsed: 1, skippedNames: 1e9 })]],
    ["no parse totals", [entry, resolved(0), { t: "done", summary: summary(1), links: NO_LINKS }]],
    [
      "more symbols than a run may have",
      [withSymbol, symbol(), { ...withSymbol, path: "b.ts" }, symbol()],
      { maxSymbols: 1 },
    ],
    ["more source than may be parsed", [entry, { ...entry, path: "b.ts" }], { maxParsedBytes: 5 }],
    [
      "more killed files than allowed",
      ["a", "b"].map((name) => ({ ...entry, path: `${name}.ts`, parse: "timed_out" })),
      { maxKilledFiles: 1 },
    ],
  ])("refuses %s", async (_name, lines, limits = {}) => {
    await answer(...lines);
    await expect(scan({ limits: { ...SCAN_LIMITS, ...limits } })).rejects.toEqual(
      code("SCANNER_FAILED"),
    );
  });

  it("accepts exactly what those limits allow", async () => {
    const second = { ...entry, path: "b.ts", parse: "timed_out" };
    await answer(
      withSymbol,
      symbol(),
      second,
      resolved(0),
      done(2, { parsed: 1, timed_out: 1, symbols: 1 }),
    );
    const limits = { ...SCAN_LIMITS, maxSymbols: 1, maxParsedBytes: 6, maxKilledFiles: 1 };
    expect((await scan({ limits })).parse.symbols).toBe(1);
  });

  it("refuses an answer above the total size", async () => {
    await startHostile((socket) => {
      socket.resume().on("end", () => {
        // Valid lines only: the size alone must end it.
        const files = Array.from({ length: 40 }, (_, index) =>
          Buffer.from(
            JSON.stringify({
              ...entry,
              size: 1_000_000,
              lines: 1,
              symbols: 2_000,
              path: `${index}.ts`,
            }) +
              "\n" +
              (
                JSON.stringify(
                  symbol(
                    "variable",
                    "a".repeat(256),
                    ("a".repeat(255) + ".").repeat(2) + "a".repeat(256),
                    1,
                    1,
                    null,
                    false,
                  ),
                ) + "\n"
              ).repeat(2_000),
          ),
        );
        for (const bytes of files) socket.write(bytes);
      });
    });
    await expect(scan()).rejects.toThrow("answer too large");
  });

  it.each<[string, unknown[]]>([
    ["not JSON", ["hello"]],
    ["an unknown message", [{ t: "exec", command: "id" }]],
    ["an extra field", [{ ...entry, contents: "secret" }]],
    ["a traversal path", [{ ...entry, path: "../a" }]],
    ["an absolute path", [{ ...entry, path: "/a" }]],
    ["a control character", [{ ...entry, path: "a\nb" }]],
    ["a lone surrogate", [{ ...entry, path: "a\ud800" }]],
    ["a long path", [{ ...entry, path: "a".repeat(1_025) }]],
    ["an unknown language", [{ ...entry, language: "<script>" }]],
    ["a bad hash", [{ ...entry, sha256: "x" }]],
    ["a size above the limit", [{ ...entry, size: 1_000_001 }]],
    ["more lines than bytes", [{ ...entry, lines: 4 }]],
    ["a fractional size", [{ ...entry, size: 1.5 }]],
    ["a repeated path", [entry, entry]],
    [
      "a wrong file count",
      [
        entry,
        resolved(0),
        { t: "done", summary: summary(2), parse: parse({ parsed: 1 }), links: NO_LINKS },
      ],
    ],
    [
      "an impossible summary",
      [
        {
          t: "done",
          summary: { ...summary(0), entries: 1e9 },
          parse: parse(),
          links: NO_LINKS,
        },
      ],
    ],
    ["an unknown error code", [{ t: "error", code: "<b>" }]],
    ["an endless line", ["x".repeat(20_000)]],
  ])("refuses %s", async (_name, lines) => {
    await answer(...lines);
    await expect(scan()).rejects.toEqual(code("SCANNER_FAILED"));
  });

  it.each([
    ["without facts", []],
    ["with facts that do not end", ['{"t":"facts","kind":"project","rows":[{}]}']],
    [
      "with links after the facts",
      [...encodeFacts(unfinishedFacts()), '{"t":"links","kind":"packages","rows":["a"]}'],
    ],
    ["with a file after the facts", [...encodeFacts(unfinishedFacts()), entry]],
    ["with a line of 210,000 bytes", [`{"t":"facts","kind":"${"x".repeat(210_000)}","rows":[]}`]],
  ])("refuses an answer %s", async (_name, lines) => {
    const done = { t: "done", summary: summary(0), parse: parse(), links: NO_LINKS };
    // The blank keeps `answer` from adding facts.
    await answer(
      ...lines.map((line) => (typeof line === "string" ? line.trimEnd() : line)),
      ` ${JSON.stringify(done)}`,
    );
    await expect(scan()).rejects.toEqual(code("SCANNER_FAILED"));
  });

  it("refuses more files than the limit", async () => {
    await answer(entry, { ...entry, path: "b" });
    await expect(scan({ limits: { ...SCAN_LIMITS, maxFiles: 1 } })).rejects.toEqual(
      code("SCANNER_FAILED"),
    );
  });

  it("refuses a result sent before the archive was complete", async () => {
    await startHostile((socket) => {
      socket.once("data", () =>
        socket.write(
          JSON.stringify({ t: "done", summary: summary(0), parse: parse(), links: NO_LINKS }) +
            "\n",
        ),
      );
    });
    await expect(scan({ source: endless() })).rejects.toEqual(code("SCANNER_FAILED"));
  });

  it("ends the scan itself when the scanner stays silent", async () => {
    await startHostile((socket) => socket.resume());
    const started = performance.now();
    await expect(scan({ timeoutMs: 300 })).rejects.toEqual(code("SCANNER_FAILED"));
    expect(performance.now() - started).toBeLessThan(3_000);
  });

  it("stops at once on an abort, with the abort's reason", async () => {
    await startHostile((socket) => socket.resume());
    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error("stop")), 100);
    await expect(scan({ signal: controller.signal })).rejects.toThrow("stop");
  });

  it("reads the source only as fast as the scanner takes it", async () => {
    await startHostile((socket) => socket.pause());
    let pulled = 0;
    async function* large(): AsyncGenerator<Uint8Array> {
      for (;;) {
        pulled += 65_536;
        yield new Uint8Array(65_536);
      }
    }
    await expect(scan({ source: large(), timeoutMs: 500 })).rejects.toEqual(code("SCANNER_FAILED"));
    expect(pulled).toBeLessThan(5_000_000);
  });

  it("applies the compressed cap itself", async () => {
    await startHostile((socket) => socket.resume());
    await expect(
      scan({ limits: { ...SCAN_LIMITS, maxArchiveBytes: good.length - 1 } }),
    ).rejects.toEqual(code("ARCHIVE_TOO_LARGE"));
  });

  it("passes on the source's own error, and reports a missing scanner", async () => {
    await startHostile((socket) => socket.resume());
    async function* broken(): AsyncGenerator<Uint8Array> {
      yield good.subarray(0, 10);
      throw new Error("download failed");
    }
    await expect(scan({ source: broken() })).rejects.toThrow("download failed");
    await expect(scan({ socketPath: join(folder, "none.sock") })).rejects.toEqual(
      code("SCANNER_FAILED"),
    );
  });
});

describe("limits and requests", () => {
  it("reads settings that lower a limit and refuses anything else", () => {
    expect(loadScanLimits({})).toEqual(SCAN_LIMITS);
    expect(loadScanLimits({ DEVMIRROR_SCAN_MAX_FILES: "10" }).maxFiles).toBe(10);

    for (const name of Object.values(SCAN_LIMIT_SETTINGS)) {
      for (const value of ["0", "-1", "1e3", "abc", "999999999999"]) {
        expect(() => loadScanLimits({ [name]: value })).toThrow(name);
      }
    }
  });

  it("accepts only exact requests", () => {
    const request = { commitSha: SHA, limits: { ...SCAN_LIMITS } };
    expect(parseRequest(encodeRequest(request).trim())).toEqual(request);
    expect(parseRequest(encodeRequest({ ...request, commitSha: "main" }).trim())).toBeUndefined();
    expect(parseScanLimits({ ...SCAN_LIMITS, extra: 1 })).toBeUndefined();
    expect(parseScanLimits({ ...SCAN_LIMITS, maxEntries: 100_001 })).toBeUndefined();
    expect(parseScanLimits({ ...SCAN_LIMITS, maxEntries: "5" })).toBeUndefined();
  });
});
