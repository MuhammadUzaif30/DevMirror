/**
 * How the API asks the worker for the source of one file (PROJECT_CONTEXT.md, Section 6A). The API has
 * no GitHub key; the worker has no idea who is signed in. The API sends three IDs
 * on one line. The answer is one line too, followed by the file's bytes if there
 * are any. Neither side trusts the shape of what the other one sends.
 */
export const SOURCE_SOCKET_PATH = "/run/devmirror-source/source.sock";

/** A file of an analysis is never larger (ADR 0004). */
export const MAX_SOURCE_BYTES = 1_000_000;
/** A longer one is left out: nobody would wait for it. */
const MAX_RETRY_AFTER_MS = 24 * 3_600_000;
export const MAX_REQUEST_BYTES = 256;
export const MAX_ANSWER_LINE_BYTES = 256;

export interface SourceRequest {
  userId: string;
  runId: string;
  fileId: string;
}

export const SOURCE_ERROR_CODES = [
  /** No such file in a result of this user. */
  "NOT_FOUND",
  /** The repository is gone, renamed, replaced or no longer public, or the commit is gone. */
  "SOURCE_UNAVAILABLE",
  "SOURCE_NOT_TEXT",
  "SOURCE_TOO_LARGE",
  /** This user asked too often. */
  "SOURCE_LIMIT_REACHED",
  "SOURCE_BUSY",
  "GITHUB_NOT_CONFIGURED",
  "GITHUB_AUTH_FAILED",
  "GITHUB_RATE_LIMITED",
  "GITHUB_UNAVAILABLE",
  /** No usable answer: the worker is not running, or has no database. */
  "SOURCE_OFFLINE",
] as const;
export type SourceErrorCode = (typeof SOURCE_ERROR_CODES)[number];

export type SourceResult =
  | {
      kind: "ok";
      bytes: Buffer;
      /** False: not the content that was analyzed, so its lines may be elsewhere. */
      matches: boolean;
    }
  | { kind: "error"; code: SourceErrorCode; retryAfterMs?: number };

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const isId = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

/** An object with exactly these keys, or undefined. */
function exactly(value: unknown, keys: readonly string[]): Record<string, unknown> | undefined {
  return typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).sort().join() === [...keys].sort().join()
    ? (value as Record<string, unknown>)
    : undefined;
}

function parseLine(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

export function encodeSourceRequest({ userId, runId, fileId }: SourceRequest): string {
  return JSON.stringify({ userId, runId, fileId }) + "\n";
}

/** Undefined unless the line is exactly a request. */
export function parseSourceRequest(line: string): SourceRequest | undefined {
  const request = exactly(parseLine(line), ["userId", "runId", "fileId"]);

  return request && isId(request.userId) && isId(request.runId) && isId(request.fileId)
    ? { userId: request.userId, runId: request.runId, fileId: request.fileId }
    : undefined;
}

export function encodeSourceAnswer(result: SourceResult): Buffer {
  return result.kind === "ok"
    ? Buffer.concat([
        Buffer.from(JSON.stringify({ size: result.bytes.length, matches: result.matches }) + "\n"),
        result.bytes,
      ])
    : Buffer.from(
        JSON.stringify({ code: result.code, retryAfterMs: result.retryAfterMs ?? null }) + "\n",
      );
}

/** The first line of an answer: how many bytes follow, or an error. */
export function parseSourceAnswer(
  line: string,
): { size: number; matches: boolean } | Extract<SourceResult, { kind: "error" }> | undefined {
  const value = parseLine(line);
  const found = exactly(value, ["size", "matches"]);

  if (found) {
    const { size, matches } = found;
    return Number.isInteger(size) &&
      (size as number) >= 0 &&
      (size as number) <= MAX_SOURCE_BYTES &&
      typeof matches === "boolean"
      ? { size: size as number, matches }
      : undefined;
  }

  const { code, retryAfterMs } = exactly(value, ["code", "retryAfterMs"]) ?? {};

  if (!SOURCE_ERROR_CODES.includes(code as SourceErrorCode)) {
    return undefined;
  }

  return {
    kind: "error",
    code: code as SourceErrorCode,
    ...(Number.isSafeInteger(retryAfterMs) &&
    (retryAfterMs as number) >= 0 &&
    (retryAfterMs as number) <= MAX_RETRY_AFTER_MS
      ? { retryAfterMs: retryAfterMs as number }
      : {}),
  };
}
