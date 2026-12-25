// The parser process under hostile input: real processes, real kills. A good
// file next to every bad one must still parse.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SCAN_LIMITS, type ScanLimits } from "../src/scanner/limits.js";
import { encodeReferences, noReferences } from "../src/scanner/references.js";
import { type FileParserOptions, createFileParser } from "../src/scanner/parsing.js";
import { MAX_SYMBOL_BYTES, encodeMessage } from "../src/scanner/protocol.js";
import { file, archive, scan } from "./archive-fixtures.js";

const TSX = ["--import", "tsx"];
/** What a parser program answers for a file without symbols, as text of a JavaScript literal. */
const NONE = JSON.stringify(encodeReferences(noReferences()));
const GOOD = "export function good() {}\n";
/** 144 characters that keep TypeScript's parser busy for ever. */
const HANG = "async(".repeat(24);

let folder: string;
let cleanups: (() => void)[];

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "devmirror-parsing-"));
  cleanups = [];
});

afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  rmSync(folder, { recursive: true, force: true });
});

function start(limits: Partial<ScanLimits> = {}, options: FileParserOptions = {}) {
  const parser = createFileParser({ ...SCAN_LIMITS, ...limits }, { execArgv: TSX, ...options });
  cleanups.push(() => parser.close());
  return async (source: string, path = "a.ts") => {
    const lines = source.split("\n").length - (source.endsWith("\n") ? 1 : 0);
    const { status, symbols } = await parser.parse(path, Buffer.from(source), lines);
    return [status, symbols.length];
  };
}

/** A parser program written for one test. */
function program(source: string): FileParserOptions {
  const path = join(folder, `${Math.random()}.mjs`);
  writeFileSync(path, `process.stdout.write("ready\\n");\n${source}`);
  return { path, execArgv: [] };
}

describe("hostile files", { timeout: 30_000 }, () => {
  it("a file that hangs the parser is killed after its 2 s; the next one parses", async () => {
    const parse = start();
    expect(await parse(GOOD)).toEqual(["parsed", 1]);
    const started = performance.now();
    expect(HANG).toHaveLength(144);
    expect(await parse(HANG)).toEqual(["timed_out", 0]);
    const elapsed = performance.now() - started;
    expect(elapsed).toBeGreaterThan(1_900);
    expect(elapsed).toBeLessThan(4_000);
    expect(await parse(GOOD)).toEqual(["parsed", 1]);
  });

  it("5,000 levels of nesting: marked, and the next file parses", async () => {
    const parse = start();
    for (const deep of [
      "(".repeat(5_000) + "1" + ")".repeat(5_000),
      "[".repeat(5_000),
      "{".repeat(5_000),
      "if (a) {} else ".repeat(5_000) + "{}",
      `namespace ${Array(5_000).fill("a").join(".")} {}`,
    ]) {
      const [status] = await parse(deep);
      expect(["too_complex", "partial", "parsed"]).toContain(status);
      expect(await parse(GOOD)).toEqual(["parsed", 1]);
    }
    expect(await parse("(".repeat(5_000) + "1" + ")".repeat(5_000))).toEqual(["too_complex", 0]);
  });

  it("a file that needs too much memory is killed; the next one parses", async () => {
    // So much time that only the memory limit can end it, on any machine.
    const parse = start({ maxFileParseMs: 25_000 }, { heapMb: 64 });
    expect(await parse("[],".repeat(330_000))).toEqual(["too_complex", 0]);
    expect(await parse(GOOD)).toEqual(["parsed", 1]);
  });

  it("1 MB on one line, and too many symbols", async () => {
    const parse = start();
    const line = "var a;".repeat(1_900) + `x("${"y".repeat(990)}");`.repeat(980);
    expect(line.length).toBeGreaterThan(980_000);
    expect(await parse(line)).toEqual(["parsed", 1_900]);
    expect(await parse("var a;\n".repeat(2_001))).toEqual(["limit_reached", 2_000]);
    expect(await parse(GOOD)).toEqual(["parsed", 1]);
  });
});

describe("limits of a whole scan end parsing, never the scan", { timeout: 30_000 }, () => {
  it("time: a run full of hanging files stops parsing and still finishes", async () => {
    const parser = createFileParser(
      { ...SCAN_LIMITS, maxFileParseMs: 300, maxParseMs: 2_500 },
      { execArgv: TSX },
    );
    cleanups.push(() => parser.close());
    const sources = Array.from({ length: 200 }, (_, index) => file(`${index}.ts`, HANG));
    const started = performance.now();
    const { files, parse, summary } = await scan(archive(file("good.ts", GOOD), ...sources), {
      parser,
    });
    expect(performance.now() - started).toBeLessThan(6_000);
    expect(summary.files).toBe(201);
    expect(files[0]).toMatchObject({ parse: "parsed", symbols: [{ name: "good" }] });
    expect(files.at(-1)?.parse).toBe("not_parsed");
    expect(parse.files.timed_out).toBeGreaterThan(0);
    // Not the limit on kills, which is higher than what fits into the time.
    expect(parse.files.timed_out).toBeLessThan(SCAN_LIMITS.maxKilledFiles);
    expect(parse.files.timed_out + parse.files.not_parsed).toBe(200);
  });

  it("killed files: the rest is not parsed", async () => {
    const parse = start({ maxFileParseMs: 300, maxKilledFiles: 2 });
    expect(await parse(HANG)).toEqual(["timed_out", 0]);
    expect(await parse(GOOD)).toEqual(["parsed", 1]);
    expect(await parse(HANG)).toEqual(["timed_out", 0]);
    expect(await parse(GOOD)).toEqual(["not_parsed", 0]);
  });

  it("bytes: up to the limit exactly, then nothing, not even a smaller file", async () => {
    const parse = start({ maxParsedBytes: GOOD.length * 2 });
    expect(await parse(GOOD)).toEqual(["parsed", 1]);
    expect(await parse(GOOD + " ")).toEqual(["not_parsed", 0]);
    expect(await parse("")).toEqual(["not_parsed", 0]);
  });

  it("symbols: the file that reaches the limit is marked, the rest is not parsed", async () => {
    const parse = start({ maxSymbols: 3 });
    expect(await parse("var a, b;")).toEqual(["parsed", 2]);
    expect(await parse("var a, b;")).toEqual(["limit_reached", 1]);
    expect(await parse(GOOD)).toEqual(["not_parsed", 0]);
  });

  it("the size of the answer: long names end parsing before the worker would refuse", async () => {
    const parser = createFileParser(SCAN_LIMITS, { execArgv: TSX });
    cleanups.push(() => parser.close());
    const name = (index: number) => `n${index}`.padEnd(250, "_");
    const spaces = Array.from({ length: 4 }, (_, index) => name(index)).join(".");
    const source = `namespace ${spaces} { ${Array.from({ length: 1_990 }, (_, index) => `var v${index};`).join("")} }`;
    let bytes = 0;
    const seen = new Set<string>();

    for (let count = 0; count < 12; count += 1) {
      const { status, symbols } = await parser.parse("a.ts", Buffer.from(source), 1);
      seen.add(status);
      for (const symbol of symbols) bytes += encodeMessage({ t: "symbol", symbol }).length;
    }

    expect([...seen]).toEqual(["parsed", "limit_reached", "not_parsed"]);
    expect(bytes).toBeLessThanOrEqual(MAX_SYMBOL_BYTES);
    expect(bytes).toBeGreaterThan(MAX_SYMBOL_BYTES * 0.99);
  });
});

describe("a parser that misbehaves", { timeout: 30_000 }, () => {
  const answering = (line: string) =>
    program(`process.stdin.on("data", () => process.stdout.write(${JSON.stringify(line)}));`);

  it.each([
    ["text", "hello\n"],
    [
      "a symbol that is not one",
      `["parsed",[["variable","a b","a b",1,1,null,false]],0,${NONE}]\n`,
    ],
    ["a line outside the file", `["parsed",[["variable","a","a",1,9,null,false]],0,${NONE}]\n`],
    ["two answers", `["parsed",[],0,${NONE}]\n["parsed",[],0,${NONE}]\n`],
  ])("%s is refused", async (_name, line) => {
    // The same without the mistake is accepted.
    const right = `["parsed",[["variable","a","a",1,1,null,false]],0,${NONE}]\n`;
    expect(await start({}, answering(right))(GOOD)).toEqual(["parsed", 1]);
    expect(await start({}, answering(line))(GOOD)).toEqual(["not_parsed", 0]);
  });

  it("an answer without an end is cut off at its size limit", async () => {
    const flood = program(
      `process.stdin.once("data", () => { const more = () => process.stdout.write("x".repeat(65536), more); more(); });`,
    );
    const started = performance.now();
    expect(await start({}, flood)(GOOD)).toEqual(["not_parsed", 0]);
    expect(performance.now() - started).toBeLessThan(1_900);
  });

  it("an answer nobody asked for is not taken for the next file's", async () => {
    // Answers twice, the second time while no file is being parsed.
    const eager = program(
      `process.stdin.once("data", () => {
         process.stdout.write('["parsed",[],0,${NONE}]\\n');
         setTimeout(() => process.stdout.write('["partial",[],0,${NONE}]\\n'), 50);
       });`,
    );
    const parse = start({}, eager);
    expect(await parse(GOOD)).toEqual(["parsed", 0]);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await parse(GOOD)).toEqual(["parsed", 0]);
  });

  it("a process that dies marks only its own file", async () => {
    const dying = program(
      `process.stdin.on("data", (data) => {
         if (String(data).includes("die")) process.exit(1);
         process.stdout.write('["parsed",[],0,${NONE}]\\n');
       });`,
    );
    const parse = start({}, dying);
    expect(await parse("die")).toEqual(["too_complex", 0]);
    expect(await parse("live")).toEqual(["parsed", 0]);
  });

  it("one that gave up on a file is not used for the next", async () => {
    const once = program(
      `let status = "too_complex";
       process.stdin.on("data", () => {
         process.stdout.write(JSON.stringify([status, [], 0, ${NONE}]) + "\\n");
         status = "partial";
       });`,
    );
    const parse = start({}, once);
    expect(await parse(GOOD)).toEqual(["too_complex", 0]);
    expect(await parse(GOOD)).toEqual(["too_complex", 0]);
  });

  it("one that never starts ends parsing without an error", async () => {
    const parse = start({}, { path: join(folder, "missing.mjs"), execArgv: [] });
    expect(await parse(GOOD)).toEqual(["not_parsed", 0]);
    expect(await parse(GOOD)).toEqual(["not_parsed", 0]);
  });

  it("one that cannot even be started ends parsing without an error", async () => {
    // spawn() itself throws for a path with a NUL, as it does without memory.
    const parse = start({}, { path: "a\0b", execArgv: [] });
    expect(await parse(GOOD)).toEqual(["not_parsed", 0]);
    expect(await parse(GOOD)).toEqual(["not_parsed", 0]);
  });

  it("gets no environment", async () => {
    process.env.DEVMIRROR_TEST_CANARY = "canary";
    cleanups.push(() => void delete process.env.DEVMIRROR_TEST_CANARY);
    const shown = program(
      `const names = Object.keys(process.env).filter((name) => name !== "NODE_ENV");
       process.stdin.on("data", () => process.stdout.write(names.length ? "bad\\n" : '["parsed",[],0,${NONE}]\\n'));`,
    );
    expect(await start({}, shown)(GOOD)).toEqual(["parsed", 0]);
  });
});
