import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { classifyFailure } from "../analysis/errors.js";
import type { GitHubAppClient } from "../github/client.js";
import { untilAborted } from "../net/until-aborted.js";
import type { SourceCache } from "./cache.js";
import {
  MAX_SOURCE_BYTES,
  type SourceErrorCode,
  type SourceRequest,
  type SourceResult,
} from "./protocol.js";
import type { SourceFile, SourceStore } from "./store.js";

export const SOURCE_TIMEOUT_MS = 10_000;
export const SOURCE_REQUESTS_PER_MINUTE = 60;
/** At the same time, of all users: an analysis always has connections and time left. */
export const SOURCE_CONCURRENCY = 4;
/** Requests to GitHub in the current hour that are left to the analyses. */
export const GITHUB_REQUESTS_RESERVED = 500;

const MINUTE_MS = 60_000;

export interface SourceServiceOptions {
  store: Pick<SourceStore, "file">;
  cache: SourceCache;
  /** Undefined: no GitHub App is configured. */
  gitHub: Pick<GitHubAppClient, "getRepository" | "getFile"> | undefined;
  /** Records requests to GitHub for the user; never waited for. */
  record?: (request: SourceRequest, gitHubRequests: number) => Promise<void>;
  timeoutMs?: number;
  now?: () => number;
  log?: Pick<Console, "error">;
}

class SourceError extends Error {
  readonly code: SourceErrorCode;
  readonly retryAfterMs: number | undefined;

  constructor(code: SourceErrorCode, retryAfterMs?: number) {
    super(code);
    this.name = "SourceError";
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}

/** Lets each user through `limit` times in any minute. */
export function createRateLimiter(limit: number, now: () => number) {
  const recent = new Map<string, number[]>();

  /** 0 if the request may go on, else how long to wait. */
  return (userId: string): number => {
    const time = now();

    for (const [user, times] of recent) {
      if ((times.at(-1) as number) <= time - MINUTE_MS) recent.delete(user);
    }

    const times = (recent.get(userId) ?? []).filter((past) => past > time - MINUTE_MS);
    recent.set(userId, times);

    if (times.length >= limit) {
      return (times[0] as number) + MINUTE_MS - time;
    }

    times.push(time);
    return 0;
  };
}

/** What a failure means for the reader. Undefined: not GitHub's. */
function errorOf(error: unknown): SourceError | undefined {
  if (error instanceof SourceError) {
    return error;
  }

  if (error instanceof DOMException && error.name === "TimeoutError") {
    return new SourceError("GITHUB_UNAVAILABLE");
  }

  const failure = classifyFailure(error);

  if (failure?.kind === "rate-limited") {
    return new SourceError("GITHUB_RATE_LIMITED", failure.waitMs);
  }

  switch (failure?.code) {
    case undefined:
      return undefined;
    case "ARCHIVE_TOO_LARGE":
      return new SourceError("SOURCE_TOO_LARGE");
    case "GITHUB_AUTH_FAILED":
      return new SourceError("GITHUB_AUTH_FAILED");
    case "GITHUB_UNAVAILABLE":
    case "GITHUB_BAD_ANSWER":
      return new SourceError("GITHUB_UNAVAILABLE");
    default:
      // Not found, moved, blocked or refused.
      return new SourceError("SOURCE_UNAVAILABLE");
  }
}

/**
 * Reads one file of a finished analysis from GitHub, at the analyzed commit. In
 * this order, for every request: how often the user asked, whether the file is
 * theirs (the database decides), whether the repository is still the same one and
 * public (GitHub decides), and only then the cache or the file itself. Nothing of
 * the source is stored or logged.
 */
export function createSourceService({
  store,
  cache,
  gitHub,
  record = async () => undefined,
  timeoutMs = SOURCE_TIMEOUT_MS,
  now = Date.now,
  log = console,
}: SourceServiceOptions) {
  const waitFor = createRateLimiter(SOURCE_REQUESTS_PER_MINUTE, now);
  let open = 0;
  /** Too few requests are left until then: not even one to ask about a repository. */
  let reservedUntil = 0;

  async function fetchFile(
    request: SourceRequest,
    file: SourceFile,
    signal: AbortSignal,
  ): Promise<Buffer> {
    if (!gitHub) {
      throw new SourceError("GITHUB_NOT_CONFIGURED");
    }

    if (now() < reservedUntil) {
      throw new SourceError("GITHUB_RATE_LIMITED", reservedUntil - now());
    }

    const [owner = "", name = ""] = file.fullName.split("/");
    let requests = 1;

    try {
      const { repository, rateLimit } = await untilAborted(
        signal,
        gitHub.getRepository(owner, name, signal),
      );

      if (rateLimit.remaining !== undefined && rateLimit.remaining < GITHUB_REQUESTS_RESERVED) {
        reservedUntil = Math.max(now() + MINUTE_MS, (rateLimit.resetEpochSeconds ?? 0) * 1_000);
      }

      if (
        String(repository.id) !== file.gitHubId ||
        repository.private ||
        repository.visibility !== "public" ||
        repository.fullName.toLowerCase() !== file.fullName.toLowerCase()
      ) {
        throw new SourceError("SOURCE_UNAVAILABLE");
      }

      const cached = cache.get(file);

      if (cached) {
        return cached;
      }

      if (now() < reservedUntil) {
        throw new SourceError("GITHUB_RATE_LIMITED", reservedUntil - now());
      }

      requests += 1;
      const bytes = await untilAborted(
        signal,
        gitHub.getFile(owner, name, file.commitSha, file.path, {
          maxBytes: MAX_SOURCE_BYTES,
          signal,
        }),
      );
      cache.set(file, bytes);
      return bytes;
    } catch (error) {
      if (errorOf(error)?.code === "SOURCE_UNAVAILABLE") {
        cache.forget(file.repositoryId);
      }

      throw error;
    } finally {
      void record(request, requests).catch(() => undefined);
    }
  }

  async function read(request: SourceRequest, signal: AbortSignal): Promise<SourceResult> {
    const file = await untilAborted(signal, store.file(request)).catch(() => {
      throw new SourceError("SOURCE_OFFLINE");
    });

    if (!file) {
      throw new SourceError("NOT_FOUND");
    }

    const bytes = await fetchFile(request, file, signal);

    if (!isUtf8(bytes)) {
      throw new SourceError("SOURCE_NOT_TEXT");
    }

    return {
      kind: "ok",
      bytes,
      matches: createHash("sha256").update(bytes).digest("hex") === file.contentHash,
    };
  }

  /** Never rejects. `signal`: nobody waits for the answer any more. */
  return async (request: SourceRequest, signal: AbortSignal): Promise<SourceResult> => {
    const waitMs = waitFor(request.userId);

    if (waitMs > 0) {
      return { kind: "error", code: "SOURCE_LIMIT_REACHED", retryAfterMs: waitMs };
    }

    if (open >= SOURCE_CONCURRENCY) {
      return { kind: "error", code: "SOURCE_BUSY" };
    }

    open += 1;

    try {
      return await read(request, AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]));
    } catch (error) {
      const known = errorOf(error);

      if (!signal.aborted && known?.code !== "NOT_FOUND") {
        // Fixed words only: no path, name or text of the repository or of GitHub.
        log.error(
          `DevMirror worker: source of analysis ${request.runId}: ${
            known?.code ?? `failed (${error instanceof Error ? error.name : "unknown error"})`
          }.`,
        );
      }

      return {
        kind: "error",
        code: known?.code ?? "SOURCE_OFFLINE",
        ...(known?.retryAfterMs === undefined ? {} : { retryAfterMs: known.retryAfterMs }),
      };
    } finally {
      open -= 1;
    }
  };
}

export type SourceReader = ReturnType<typeof createSourceService>;
