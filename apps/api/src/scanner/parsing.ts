import { type ChildProcess, spawn } from "node:child_process";
import { extname } from "node:path";
import { fileURLToPath } from "node:url";
import type { ScanLimits } from "./limits.js";
import { MAX_SYMBOL_BYTES, encodeMessage } from "./protocol.js";
import { type FileParse, type ParseStatus, decodeFileParse, parsableExtension } from "./symbols.js";

/**
 * V8 heap of the parser process; above it V8 aborts the process. The whole
 * process was measured at up to about 280 MB, and the whole scanner container
 * at up to 372 MB of its 512 MB (ADR 0005).
 */
export const PARSER_HEAP_MB = 192;
/** Starting Node and loading TypeScript; it also counts as parsing time. */
const START_TIMEOUT_MS = 15_000;
/** More than the largest valid answer: 2,000 symbols with the longest names. */
const MAX_ANSWER_BYTES = 4_000_000;

const parserPath = fileURLToPath(
  new URL("./parser" + extname(fileURLToPath(import.meta.url)), import.meta.url),
);

export interface FileParser {
  /** Never rejects: whatever happens to a file ends up in its status. */
  parse(path: string, contents: Buffer, lines: number): Promise<FileParse>;
  close(): void;
}

export interface FileParserOptions {
  heapMb?: number;
  /** Tests only: another parser program, and the flags that load TypeScript. */
  path?: string;
  execArgv?: readonly string[];
}

/** Why a process gave no usable line. */
type Silence = "timeout" | "died" | "invalid";

/** One parser process. `read` waits for its next line; there is never more than one. */
class ParserProcess {
  readonly #child: ChildProcess;
  #chunks: Buffer[] = [];
  #bytes = 0;
  #settle: ((result: { line: string } | Silence) => void) | undefined;
  /** Set once the process cannot be used any more. */
  over: Silence | undefined;

  constructor(path: string, heapMb: number, execArgv: readonly string[]) {
    this.#child = spawn(
      process.execPath,
      // One CPU: a second garbage-collector thread would only cost time.
      [
        `--max-old-space-size=${heapMb}`,
        "--max-semi-space-size=8",
        "--single-threaded-gc",
        ...execArgv,
        path,
      ],
      {
        env: { NODE_ENV: process.env.NODE_ENV ?? "production" },
        // Standard error is dropped: V8's last words could quote the file.
        stdio: ["pipe", "pipe", "ignore"],
      },
    );
    this.#child.on("error", () => this.end("died"));
    this.#child.on("exit", () => this.end("died"));
    this.#child.stdin?.on("error", () => undefined);
    this.#child.stdout?.on("error", () => undefined);
    this.#child.stdout?.on("data", (chunk: Buffer) => this.#receive(chunk));
  }

  /** Kills the process at once; it cannot delay or refuse this. */
  end(reason: Silence): void {
    if (this.over === undefined) {
      this.over = reason;
      this.#child.kill("SIGKILL");
      this.#child.stdin?.destroy();
      this.#child.stdout?.destroy();
      this.#settle?.(reason);
    }
  }

  send(header: unknown[], contents: Buffer): void {
    this.#child.stdin?.write(JSON.stringify(header) + "\n");
    this.#child.stdin?.write(contents);
  }

  async read(timeoutMs: number): Promise<{ line: string } | Silence> {
    if (this.over !== undefined) {
      return this.over;
    }

    const timer = setTimeout(() => this.end("timeout"), timeoutMs);

    try {
      return await new Promise((resolve) => (this.#settle = resolve));
    } finally {
      clearTimeout(timer);
      this.#settle = undefined;
    }
  }

  #receive(chunk: Buffer): void {
    if (this.over !== undefined) {
      return;
    }

    this.#bytes += chunk.length;
    const newline = chunk.indexOf(10);

    // Unasked output, too much of it, or anything after the one line.
    if (
      !this.#settle ||
      this.#bytes > MAX_ANSWER_BYTES ||
      (newline !== -1 && newline !== chunk.length - 1)
    ) {
      this.end("invalid");
      return;
    }

    this.#chunks.push(chunk);

    if (newline !== -1) {
      const line = Buffer.concat(this.#chunks).toString("utf8").trimEnd();
      this.#chunks = [];
      this.#bytes = 0;
      this.#settle({ line });
    }
  }
}

/** Node flags of this process that the parser needs too (the loader, not the heap size). */
const inheritedFlags = () =>
  process.execArgv.filter((flag) => !flag.startsWith("--max-old-space-size"));

/**
 * Parses the files of one scan, one at a time, in a separate process that is
 * replaced whenever a file had to be stopped. A limit of the whole scan ends
 * parsing, never the scan: every later file is "not_parsed".
 */
export function createFileParser(
  limits: ScanLimits,
  {
    heapMb = PARSER_HEAP_MB,
    path = parserPath,
    execArgv = inheritedFlags(),
  }: FileParserOptions = {},
): FileParser {
  let running: ParserProcess | undefined;
  let stopped = false;
  let killedFiles = 0;
  let parsedBytes = 0;
  let spentMs = 0;
  let symbols = 0;
  let symbolBytes = 0;

  const without = (status: ParseStatus): FileParse => ({ status, symbols: [], skippedNames: 0 });

  async function ask(extension: string, contents: Buffer, lines: number): Promise<FileParse> {
    const started = performance.now();
    const leftMs = () => limits.maxParseMs - spentMs - (performance.now() - started);

    if (!running || running.over !== undefined) {
      try {
        running = new ParserProcess(path, heapMb, execArgv);
      } catch {
        // For example no memory for another process.
        stopped = true;
        return without("not_parsed");
      }

      const ready = await running.read(Math.min(START_TIMEOUT_MS, leftMs()));

      if (typeof ready === "string" || ready.line !== "ready") {
        // No parser, or no time left to start one: not this file's fault.
        running.end("invalid");
        stopped = true;
        return without("not_parsed");
      }
    }

    const runEndsFirst = leftMs() < limits.maxFileParseMs;
    const maxSymbols = Math.min(limits.maxSymbolsPerFile, limits.maxSymbols - symbols);
    running.send([extension, contents.length, lines, maxSymbols], contents);
    const answer = await running.read(Math.max(1, Math.min(limits.maxFileParseMs, leftMs())));
    const parsed =
      typeof answer === "string"
        ? undefined
        : decodeFileParse(answer.line, lines, contents.length, maxSymbols);

    if (parsed) {
      if (parsed.status === "too_complex" || parsed.status === "not_parsed") {
        // The parser failed inside this file: the next one gets a clean process.
        running.end("invalid");
      }

      return parsed;
    }

    running.end("invalid");
    killedFiles += 1;

    if (answer === "timeout" && runEndsFirst) {
      stopped = true;
      return without("not_parsed");
    }

    return without(
      answer === "timeout" ? "timed_out" : answer === "died" ? "too_complex" : "not_parsed",
    );
  }

  /** Keeps the scanner's whole answer within what the worker accepts. */
  function withinBudget(parsed: FileParse): FileParse {
    for (const [index, symbol] of parsed.symbols.entries()) {
      symbolBytes += Buffer.byteLength(encodeMessage({ t: "symbol", symbol }));

      if (symbolBytes > MAX_SYMBOL_BYTES) {
        stopped = true;
        return { ...parsed, status: "limit_reached", symbols: parsed.symbols.slice(0, index) };
      }
    }

    return parsed;
  }

  return {
    async parse(filePath, contents, lines) {
      const extension = parsableExtension(filePath);

      if (
        stopped ||
        extension === undefined ||
        killedFiles >= limits.maxKilledFiles ||
        parsedBytes + contents.length > limits.maxParsedBytes ||
        spentMs >= limits.maxParseMs ||
        symbols >= limits.maxSymbols
      ) {
        stopped = true;
        return without("not_parsed");
      }

      const started = performance.now();
      parsedBytes += contents.length;

      const parsed = withinBudget(await ask(extension, contents, lines));

      spentMs += performance.now() - started;
      symbols += parsed.symbols.length;
      return parsed;
    },
    close() {
      stopped = true;
      running?.end("invalid");
    },
  };
}
