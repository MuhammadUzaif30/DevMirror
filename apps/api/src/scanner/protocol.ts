import { LANGUAGE_NAMES } from "./classify.js";
import { SCAN_ERROR_CODES, ScanError, type ScanErrorCode } from "./errors.js";
import { type ScanLimits, parseScanLimits } from "./limits.js";
import { CONTROL_CHARACTERS, SKIP_REASONS } from "./paths.js";
import type { ScanRequest, ScannedFile, ScanSummary } from "./scan.js";

/**
 * The worker-scanner protocol, over one Unix-socket connection per scan:
 *
 *   worker  -> one JSON line {"v":1,"commitSha":...,"limits":{...}}, then the
 *              raw gzip bytes, then end of stream;
 *   scanner -> one JSON line per kept file {"t":"file",...}, then exactly one
 *              final line, {"t":"done","summary":{...}} or {"t":"error","code":...}.
 *
 * The worker treats every byte from the scanner as untrusted: the parsers
 * below accept only exact shapes with bounded values.
 */
export const PROTOCOL_VERSION = 1;
export const SCANNER_SOCKET_PATH = "/run/devmirror-scanner/scanner.sock";
export const MAX_REQUEST_LINE_BYTES = 4_096;
export const MAX_RESULT_LINE_BYTES = 16_384;
export const MAX_RESULT_BYTES = 16_000_000;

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
  | { t: "done"; summary: ScanSummary }
  | { t: "error"; code: ScanErrorCode };

export function encodeMessage(message: ScannerMessage): string {
  return JSON.stringify(message.t === "file" ? { t: "file", ...message.file } : message) + "\n";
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

function parseFile(record: JsonRecord, limits: ScanLimits): ScannedFile | undefined {
  const { path, language, sha256, size, lines, generated } = record;

  if (
    !hasExactly(record, ["t", "path", "language", "sha256", "size", "lines", "generated"]) ||
    typeof path !== "string" ||
    !isSafeRelativePath(path, limits) ||
    !(language === null || (typeof language === "string" && LANGUAGE_NAMES.has(language))) ||
    typeof sha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(sha256) ||
    !isCount(size, limits.maxFileBytes) ||
    !isCount(lines, size) ||
    typeof generated !== "boolean"
  ) {
    return undefined;
  }

  return { path, language, sha256, size, lines, generated };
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

/** The worker's side: one line from the scanner, or undefined if it is not acceptable. */
export function parseMessage(line: string, limits: ScanLimits): ScannerMessage | undefined {
  const record = parseObject(line);

  switch (record?.t) {
    case "file": {
      const file = parseFile(record, limits);
      return file && { t: "file", file };
    }
    case "done": {
      const summary = hasExactly(record, ["t", "summary"])
        ? parseSummary(record.summary, limits)
        : undefined;
      return summary && { t: "done", summary };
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
 * is too large. `result` is set only by a valid final "done" line whose file
 * count matches the files received.
 */
export class ResultCollector {
  readonly #limits: ScanLimits;
  readonly #files: ScannedFile[] = [];
  readonly #paths = new Set<string>();
  #pending = Buffer.alloc(0);
  #bytes = 0;
  result: { files: ScannedFile[]; summary: ScanSummary } | undefined;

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

    if (this.#pending.length > MAX_RESULT_LINE_BYTES) {
      throw new ScanError("SCANNER_FAILED", "line too long");
    }
  }

  #line(line: Buffer): void {
    const message =
      this.result === undefined && line.length <= MAX_RESULT_LINE_BYTES
        ? parseMessage(line.toString("utf8"), this.#limits)
        : undefined;

    if (message === undefined) {
      throw new ScanError("SCANNER_FAILED", "unacceptable answer");
    }

    if (message.t === "error") {
      throw new ScanError(message.code);
    }

    if (message.t === "done") {
      if (message.summary.files !== this.#files.length) {
        throw new ScanError("SCANNER_FAILED", "file count mismatch");
      }

      this.result = { files: this.#files, summary: message.summary };
      return;
    }

    if (this.#files.length >= this.#limits.maxFiles || this.#paths.has(message.file.path)) {
      throw new ScanError("SCANNER_FAILED", "too many or repeated files");
    }

    this.#paths.add(message.file.path);
    this.#files.push(message.file);
  }
}
