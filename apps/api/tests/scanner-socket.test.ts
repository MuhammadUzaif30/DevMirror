import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
import { encodeRequest, parseRequest } from "../src/scanner/protocol.js";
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
    await startScanner();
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
  };
  /** Answers with these lines after reading the whole upload. */
  const answer = (...lines: unknown[]) =>
    startHostile((socket) => {
      socket.resume().on("end", () => {
        for (const line of lines) {
          socket.write((typeof line === "string" ? line : JSON.stringify(line)) + "\n");
        }
      });
    });

  it("accepts an exact answer and does not wait for the scanner to close", async () => {
    await answer(entry, { t: "done", summary: summary(1) });
    expect((await scan()).files).toHaveLength(1);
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
    ["a wrong file count", [entry, { t: "done", summary: summary(2) }]],
    ["an impossible summary", [{ t: "done", summary: { ...summary(0), entries: 1e9 } }]],
    ["an unknown error code", [{ t: "error", code: "<b>" }]],
    ["an endless line", ["x".repeat(20_000)]],
  ])("refuses %s", async (_name, lines) => {
    await answer(...lines);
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
        socket.write(JSON.stringify({ t: "done", summary: summary(0) }) + "\n"),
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
