import { LANGUAGE_NAMES } from "./classify.js";
import { FactCollector, MAX_ALL_FACT_BYTES, MAX_FACT_BYTES, rowsOf } from "./factcheck.js";
import type { FlowFacts } from "./facts.js";
import { SCAN_ERROR_CODES, ScanError, type ScanErrorCode } from "./errors.js";
import { type ScanLimits, parseScanLimits } from "./limits.js";
import { CONTROL_CHARACTERS, SKIP_REASONS } from "./paths.js";
import {
  LinkCollector,
  type LinkKind,
  type LinkTotals,
  type Links,
  REFERENCE_STATUSES,
  encodeRelation,
  encodeRoute,
} from "./relations.js";
import type { ScanRequest, ScannedFile, ScanSummary } from "./scan.js";
import {
  PARSE_STATUSES,
  type ParseStatus,
  type ParseSummary,
  type SymbolFact,
  decodeSymbol,
  emptyParseSummary,
  encodeSymbol,
  mayHaveSymbols,
  parsableExtension,
} from "./symbols.js";

/**
 * The worker-scanner protocol, over one Unix-socket connection per scan:
 *
 *   worker  -> one JSON line {"v":4,"commitSha":...,"limits":{...}}, then the
 *              raw gzip bytes, then end of stream;
 *   scanner -> per kept file one JSON line {"t":"file",...,"symbols":n} and
 *              then its n symbols, {"t":"symbol","symbol":[...]}; after all
 *              files how they belong together, many rows to a line,
 *              {"t":"links","kind":"packages","rows":[...]}, then "routes",
 *              "relations" and "outcomes"; then pages, requests and routes,
 *              {"t":"facts","kind":"project","rows":[...]} and the other kinds
 *              of factcheck.ts; at the end exactly one final line,
 *              {"t":"done","summary":{...},"parse":{...},"links":{...}} or
 *              {"t":"error","code":...}.
 *
 * The worker treats every byte from the scanner as untrusted: the parsers
 * below accept only exact shapes with bounded values.
 */
export const PROTOCOL_VERSION = 4;
export const SCANNER_SOCKET_PATH = "/run/devmirror-scanner/scanner.sock";
export const MAX_REQUEST_LINE_BYTES = 4_096;
export const MAX_RESULT_LINE_BYTES = 16_384;
/** A line with facts: one fact can be longer than all other lines. */
export const MAX_FACT_LINE_BYTES = MAX_FACT_BYTES + 1_000;
export const MAX_RESULT_BYTES = 48_000_000 + 2 * MAX_ALL_FACT_BYTES;
/**
 * The part of the answer the scanner may use for symbols. MAX_LINK_BYTES are for
 * the links, and the rest holds the largest possible list of files: 5,000 lines
 * with paths of 1,024 bytes, twice that when every character needs a backslash,
 * and what became of the references of each.
 */
export const MAX_SYMBOL_BYTES = 20_000_000;

type JsonRecord = Record<string, unknown>;

function parseObject(line: string): JsonRecord | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as JsonRecord)
      : undefined;
  } catch {
    return undefined;
  }
}

function hasExactly(record: JsonRecord, keys: readonly string[]): boolean {
  return (
    Object.keys(record).length === keys.length && keys.every((key) => Object.hasOwn(record, key))
  );
}

function isCount(value: unknown, maximum: number): value is number {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= maximum;
}

export function encodeRequest({ commitSha, limits }: ScanRequest): string {
  return JSON.stringify({ v: PROTOCOL_VERSION, commitSha, limits }) + "\n";
}

/** The scanner's side: undefined for anything but an exact, in-bounds request. */
export function parseRequest(line: string): ScanRequest | undefined {
  const record = parseObject(line);

  if (
    !record ||
    !hasExactly(record, ["v", "commitSha", "limits"]) ||
    record.v !== PROTOCOL_VERSION ||
    typeof record.commitSha !== "string" ||
    !/^[0-9a-f]{40}$/.test(record.commitSha)
  ) {
    return undefined;
  }

  const limits = parseScanLimits(record.limits);

  return limits && { commitSha: record.commitSha, limits };
}

export type ScannerMessage =
  | { t: "file"; file: ScannedFile }
  | { t: "symbol"; symbol: SymbolFact }
  | { t: "done"; summary: ScanSummary; parse: ParseSummary; links: LinkTotals }
  | { t: "error"; code: ScanErrorCode };

export function encodeMessage(message: ScannerMessage): string {
  const record =
    message.t === "file"
      ? { t: "file", ...message.file, symbols: message.file.symbols.length }
      : message.t === "symbol"
        ? { t: "symbol", symbol: encodeSymbol(message.symbol) }
        : message;

  return JSON.stringify(record) + "\n";
}

/** Rows of one line; the longest possible ones still fit. */
const LINK_LINE_BYTES = 12_000;

export function* encodeLinks(links: Links): Generator<string> {
  const lines = function* (kind: LinkKind, rows: Iterable<unknown>): Generator<string> {
    let waiting: string[] = [];
    let bytes = 0;
    const line = () => `{"t":"links","kind":"${kind}","rows":[${waiting.join(",")}]}\n`;

    for (const row of rows) {
      const text = JSON.stringify(row);
      const size = Buffer.byteLength(text) + 1;

      if (waiting.length > 0 && bytes + size > LINK_LINE_BYTES) {
        yield line();
        waiting = [];
        bytes = 0;
      }

      waiting.push(text);
      bytes += size;
    }

    if (waiting.length > 0) {
      yield line();
    }
  };

  yield* lines("packages", links.packages);
  yield* lines("routes", links.routes.map(encodeRoute));
  yield* lines("relations", links.relations.map(encodeRelation));
  yield* lines(
    "outcomes",
    links.outcomes.flatMap((outcome, index) =>
      outcome ? [[index, REFERENCE_STATUSES.indexOf(outcome.status), outcome.counts]] : [],
    ),
  );
}

/** Facts from the tracer, many rows of one kind to a line. */
export function* encodeFacts(facts: FlowFacts): Generator<string> {
  let waiting: string[] = [];
  let bytes = 0;
  let last: string | undefined;
  const line = () => `{"t":"facts","kind":"${last}","rows":[${waiting.join(",")}]}\n`;

  for (const { kind, row } of rowsOf(facts)) {
    const text = JSON.stringify(row);
    const size = Buffer.byteLength(text) + 1;

    if (waiting.length > 0 && (kind !== last || bytes + size > LINK_LINE_BYTES)) {
      yield line();
      waiting = [];
      bytes = 0;
    }

    last = kind;
    waiting.push(text);
    bytes += size;
  }

  yield line();
}

function isSafeRelativePath(path: string, limits: ScanLimits): boolean {
  const components = path.split("/");

  return (
    Buffer.byteLength(path) <= limits.maxPathBytes &&
    components.length - 1 <= limits.maxPathDepth &&
    // No lone surrogates: the text must survive UTF-8 unchanged.
    Buffer.from(path, "utf8").toString("utf8") === path &&
    !CONTROL_CHARACTERS.test(path) &&
    components.every(
      (part) => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git",
    )
  );
}

/** A parse status exactly where there must be one, and symbols only where there may be. */
function isParse(path: string, generated: boolean, parse: unknown, symbols: number): boolean {
  if (parsableExtension(path) === undefined) {
    return parse === null && symbols === 0;
  }

  return (
    PARSE_STATUSES.includes(parse as ParseStatus) &&
    (parse === "skipped") === generated &&
    (symbols === 0 || mayHaveSymbols(parse as ParseStatus))
  );
}

/** The file without its symbols, and how many of them must follow. */
function parseFile(
  record: JsonRecord,
  limits: ScanLimits,
): { file: ScannedFile; symbols: number } | undefined {
  const { path, language, sha256, size, lines, generated, parse, symbols } = record;

  if (
    !hasExactly(record, [
      "t",
      "path",
      "language",
      "sha256",
      "size",
      "lines",
      "generated",
      "parse",
      "symbols",
    ]) ||
    typeof path !== "string" ||
    !isSafeRelativePath(path, limits) ||
    !(language === null || (typeof language === "string" && LANGUAGE_NAMES.has(language))) ||
    typeof sha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(sha256) ||
    !isCount(size, limits.maxFileBytes) ||
    !isCount(lines, size) ||
    typeof generated !== "boolean" ||
    !isCount(symbols, limits.maxSymbolsPerFile) ||
    !isParse(path, generated, parse, symbols)
  ) {
    return undefined;
  }

  return {
    file: {
      path,
      language,
      sha256,
      size,
      lines,
      generated,
      parse: parse as ParseStatus | null,
      symbols: [],
    },
    symbols,
  };
}

function parseSummary(value: unknown, limits: ScanLimits): ScanSummary | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }

  const record = value as JsonRecord;
  const skipped = record.skipped as JsonRecord | null | undefined;

  if (
    !hasExactly(record, [
      "entries",
      "directories",
      "files",
      "caseCollisions",
      "extractedBytes",
      "commitVerified",
      "skipped",
    ]) ||
    !isCount(record.entries, limits.maxEntries) ||
    !isCount(record.directories, record.entries) ||
    !isCount(record.files, limits.maxFiles) ||
    !isCount(record.caseCollisions, record.files) ||
    !isCount(record.extractedBytes, limits.maxExtractedBytes) ||
    typeof record.commitVerified !== "boolean" ||
    typeof skipped !== "object" ||
    skipped === null ||
    !hasExactly(skipped, SKIP_REASONS) ||
    !SKIP_REASONS.every((reason) => isCount(skipped[reason], record.entries as number))
  ) {
    return undefined;
  }

  return record as unknown as ScanSummary;
}

function parseParseSummary(value: unknown, limits: ScanLimits): ParseSummary | undefined {
  const record = value as JsonRecord | null;
  const files = record?.files as JsonRecord | null | undefined;

  if (
    typeof record !== "object" ||
    record === null ||
    !hasExactly(record, ["files", "symbols", "skippedNames"]) ||
    typeof files !== "object" ||
    files === null ||
    !hasExactly(files, PARSE_STATUSES) ||
    !PARSE_STATUSES.every((status) => isCount(files[status], limits.maxFiles)) ||
    !isCount(record.symbols, limits.maxSymbols) ||
    // A name takes at least one byte of the source.
    !isCount(record.skippedNames, limits.maxParsedBytes)
  ) {
    return undefined;
  }

  return record as unknown as ParseSummary;
}

function parseLinkTotals(value: unknown, limits: ScanLimits): LinkTotals | undefined {
  const names = ["packages", "routes", "relations"];
  return typeof value === "object" &&
    value !== null &&
    hasExactly(value as JsonRecord, names) &&
    Object.values(value).every((total) => isCount(total, limits.maxRelations))
    ? (value as LinkTotals)
    : undefined;
}

/** What one line from the scanner says, before it is compared with the lines before it. */
type ReceivedMessage =
  | { t: "file"; file: ScannedFile; symbols: number }
  | { t: "symbol"; symbol: unknown }
  | { t: "links"; kind: unknown; rows: unknown }
  | { t: "facts"; kind: unknown; rows: unknown }
  | Exclude<ScannerMessage, { t: "file" | "symbol" }>;

/** The worker's side: one line from the scanner, or undefined if it is not acceptable. */
export function parseMessage(line: string, limits: ScanLimits): ReceivedMessage | undefined {
  const record = parseObject(line);

  switch (record?.t) {
    case "file": {
      const parsed = parseFile(record, limits);
      return parsed && { t: "file", ...parsed };
    }
    case "symbol":
      // Checked by the collector, which knows the file it belongs to.
      return hasExactly(record, ["t", "symbol"])
        ? { t: "symbol", symbol: record.symbol }
        : undefined;
    case "links":
      // Checked by the collector as well: rows name files and symbols.
      return hasExactly(record, ["t", "kind", "rows"])
        ? { t: "links", kind: record.kind, rows: record.rows }
        : undefined;
    case "facts":
      return hasExactly(record, ["t", "kind", "rows"])
        ? { t: "facts", kind: record.kind, rows: record.rows }
        : undefined;
    case "done": {
      if (!hasExactly(record, ["t", "summary", "parse", "links"])) {
        return undefined;
      }

      const summary = parseSummary(record.summary, limits);
      const parse = parseParseSummary(record.parse, limits);
      const links = parseLinkTotals(record.links, limits);
      return summary && parse && links && { t: "done", summary, parse, links };
    }
    case "error":
      return hasExactly(record, ["t", "code"]) &&
        SCAN_ERROR_CODES.includes(record.code as ScanErrorCode)
        ? { t: "error", code: record.code as ScanErrorCode }
        : undefined;
    default:
      return undefined;
  }
}

/**
 * Collects the scanner's answer from raw bytes. Throws SCANNER_FAILED as soon
 * as a line is too long, malformed, repeated or out of place, or the answer
 * is too large. `result` is set only by a valid final "done" line whose totals
 * match the files and symbols received.
 */
export class ResultCollector {
  readonly #limits: ScanLimits;
  readonly #files: ScannedFile[] = [];
  readonly #paths = new Set<string>();
  /** Counted here again, to compare with the scanner's own totals and the caps. */
  readonly #parse = emptyParseSummary();
  #parsedBytes = 0;
  /** Symbols of the last file that have not arrived yet. */
  #awaited = 0;
  /** Set by the first line with links: no file can follow it. */
  #links: LinkCollector | undefined;
  /** Set by the first line with facts: no link can follow it. */
  #facts: FactCollector | undefined;
  #pending = Buffer.alloc(0);
  #bytes = 0;
  result:
    | {
        files: ScannedFile[];
        summary: ScanSummary;
        parse: ParseSummary;
        links: Links;
        facts: FlowFacts;
      }
    | undefined;

  constructor(limits: ScanLimits) {
    this.#limits = limits;
  }

  write(chunk: Buffer): void {
    this.#bytes += chunk.length;

    if (this.#bytes > MAX_RESULT_BYTES) {
      throw new ScanError("SCANNER_FAILED", "answer too large");
    }

    this.#pending = Buffer.concat([this.#pending, chunk]);
    let start = 0;

    for (let end = this.#pending.indexOf(10); end !== -1; end = this.#pending.indexOf(10, start)) {
      this.#line(this.#pending.subarray(start, end));
      start = end + 1;
    }

    this.#pending = this.#pending.subarray(start);

    if (this.#pending.length > MAX_FACT_LINE_BYTES) {
      throw new ScanError("SCANNER_FAILED", "line too long");
    }
  }

  #line(line: Buffer): void {
    const message =
      this.result === undefined && line.length <= MAX_FACT_LINE_BYTES
        ? parseMessage(line.toString("utf8"), this.#limits)
        : undefined;

    if (message === undefined || (message.t !== "facts" && line.length > MAX_RESULT_LINE_BYTES)) {
      throw new ScanError("SCANNER_FAILED", "unacceptable answer");
    }

    if (message.t === "error") {
      throw new ScanError(message.code);
    }

    if (message.t === "symbol") {
      this.#symbol(message.symbol);
      return;
    }

    if (this.#awaited > 0) {
      throw new ScanError("SCANNER_FAILED", "missing symbols");
    }

    if (message.t === "facts") {
      this.#facts ??= new FactCollector(
        new Map(this.#files.map(({ path, lines }) => [path, lines])),
      );

      if (!this.#facts.add(message.kind, message.rows)) {
        throw new ScanError("SCANNER_FAILED", "unacceptable facts");
      }

      return;
    }

    if (message.t === "links") {
      if (this.#facts) {
        throw new ScanError("SCANNER_FAILED", "links after the facts");
      }

      this.#links ??= new LinkCollector(this.#files, this.#limits);

      if (!this.#links.add(message.kind, message.rows)) {
        throw new ScanError("SCANNER_FAILED", "unacceptable links");
      }

      return;
    }

    if (message.t === "done") {
      this.#done(message.summary, message.parse, message.links);
      return;
    }

    if (this.#links || this.#facts) {
      throw new ScanError("SCANNER_FAILED", "file after the links");
    }

    if (this.#files.length >= this.#limits.maxFiles || this.#paths.has(message.file.path)) {
      throw new ScanError("SCANNER_FAILED", "too many or repeated files");
    }

    this.#paths.add(message.file.path);
    this.#files.push(message.file);
    this.#awaited = message.symbols;

    if (message.file.parse !== null) {
      this.#parse.files[message.file.parse] += 1;

      if (message.file.parse !== "skipped" && message.file.parse !== "not_parsed") {
        this.#parsedBytes += message.file.size;
      }
    }

    if (
      this.#parsedBytes > this.#limits.maxParsedBytes ||
      this.#parse.files.timed_out > this.#limits.maxKilledFiles
    ) {
      throw new ScanError("SCANNER_FAILED", "parsing limits exceeded");
    }
  }

  #symbol(value: unknown): void {
    const file = this.#files.at(-1);
    const symbol =
      file && this.#awaited > 0 ? decodeSymbol(value, file.symbols, file.lines) : undefined;

    if (!file || !symbol || this.#parse.symbols >= this.#limits.maxSymbols) {
      throw new ScanError("SCANNER_FAILED", "unacceptable symbol");
    }

    file.symbols.push(symbol);
    this.#awaited -= 1;
    this.#parse.symbols += 1;
  }

  #done(summary: ScanSummary, parse: ParseSummary, totals: LinkTotals): void {
    const links = (this.#links ?? new LinkCollector(this.#files, this.#limits)).finish(totals);

    const facts = this.#facts?.finish();

    if (
      !links ||
      !facts ||
      summary.files !== this.#files.length ||
      parse.symbols !== this.#parse.symbols ||
      PARSE_STATUSES.some((status) => parse.files[status] !== this.#parse.files[status])
    ) {
      throw new ScanError("SCANNER_FAILED", "totals do not match");
    }

    this.result = { files: this.#files, summary, parse, links, facts };
  }
}
