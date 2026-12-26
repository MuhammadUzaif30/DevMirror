import {
  GITHUB_ARCHIVE_TOTAL_TIMEOUT_MS,
  GITHUB_HEADERS_TIMEOUT_MS,
  GITHUB_RATE_LIMIT_MAX_WAIT_MS,
  GITHUB_TOTAL_TIMEOUT_MS,
} from "../config/timeouts.js";
import { GitHubError, type GitHubErrorCode } from "./errors.js";
import { type RateLimitInfo, parseRateLimit, rateLimitWaitMs } from "./rate-limit.js";
import { redactSecrets } from "./redact.js";

/** The only origin the client ever contacts. */
export const GITHUB_API_ORIGIN = "https://api.github.com";
export const GITHUB_API_VERSION = "2022-11-28";
export const GITHUB_ACCEPT = "application/vnd.github+json";
/** Asks for a file's own bytes, and is the media type of such an answer. */
export const GITHUB_RAW_ACCEPT = "application/vnd.github.raw+json";
export const GITHUB_USER_AGENT = "DevMirror-API";
/** The longest GitHub error message kept (after redaction). */
export const GITHUB_MESSAGE_MAX_CHARS = 200;
/** Default response-size cap; a request may set its own. */
export const GITHUB_MAX_RESPONSE_BYTES = 1_048_576;
/**
 * The archive download cap: PROJECT_CONTEXT.md Section 13, "Archive download
 * size | 50 MB" (read as 50,000,000 bytes, the stricter reading).
 */
export const ARCHIVE_MAX_BYTES = 50_000_000;
/**
 * The only hosts an archive redirect may lead to (exact match, HTTPS, default
 * port, no credentials in the URL). The Authorization header is never sent
 * there.
 */
export const ARCHIVE_REDIRECT_HOSTS: readonly string[] = ["codeload.github.com"];

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface GitHubLogger {
  warn(message: string): void;
}

export interface GitHubHttpOptions {
  fetch?: FetchLike;
  headersTimeoutMs?: number;
  totalTimeoutMs?: number;
  archiveTotalTimeoutMs?: number;
  maxResponseBytes?: number;
  rateLimitMaxWaitMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: GitHubLogger;
}

export interface GitHubRequest {
  method: "GET" | "POST";
  /** An API path built by this module's callers, for example from repositoryPath(). */
  path: string;
  /** The full Authorization header value, for example "Bearer <token>". */
  authorization: string;
  body?: unknown;
  /** Query parameters: names of lowercase letters and "_", short plain values. */
  query?: Readonly<Record<string, string>>;
  maxResponseBytes?: number;
  /** Aborts the request; the promise then rejects with the signal's reason. */
  signal?: AbortSignal;
}

export interface ArchiveRequest {
  /** The API path of the archive, for example /repos/{owner}/{repo}/tarball/{sha}. */
  path: string;
  authorization: string;
  /** Defaults to ARCHIVE_MAX_BYTES. */
  maxBytes?: number;
  /** Aborts the download; the promise then rejects with the signal's reason. */
  signal?: AbortSignal;
}

/** What is known about an archive answer before its body is read. */
interface ArchiveAnswer {
  apiStatus: number;
  apiRateLimit: RateLimitInfo;
  redirect: ArchiveMeasurement["redirect"];
  status: number;
  contentType: string | undefined;
}

/**
 * What the archive spike records. Never the redirect URL's path or query
 * (they are signed), never a header value other than content-type and the
 * rate-limit headers.
 */
export interface ArchiveMeasurement {
  /** The API's answer to the archive request (a redirect, or 200 with the body). */
  apiStatus: number;
  apiRateLimit: RateLimitInfo;
  /** Present when the API redirected: the target host and its answer's rate-limit headers. */
  redirect: { host: string; rateLimit: RateLimitInfo } | undefined;
  /** The status of the response whose body was counted. */
  status: number;
  contentType: string | undefined;
  bytes: number;
  maxBytes: number;
  elapsedMs: number;
}

export interface GitHubResponse {
  status: number;
  data: unknown;
  rateLimit: RateLimitInfo;
  /** The Content-Type header (for diagnostics), or undefined when absent. */
  contentType: string | undefined;
  /** The number of body bytes read (before UTF-8 decoding). */
  byteLength: number;
}

/** The answer to requestRaw(): a file's bytes as they are, not looked at. */
export interface GitHubRawResponse {
  bytes: Buffer;
  rateLimit: RateLimitInfo;
}

// Characters allowed in a request path; dot segments and empty segments are
// refused separately.
const SAFE_PATH = /^\/[A-Za-z0-9._~%/-]*$/;
const QUERY_NAME = /^[a-z_]{1,32}$/;
const QUERY_VALUE = /^[A-Za-z0-9._-]{1,64}$/;
const PRINTABLE_HOST = /^[a-z0-9.-]{1,253}$/;
const PRINTABLE_CONTENT_TYPE = /^[A-Za-z0-9!#$&^_.+\-/;= ]{1,100}$/;

type Fail = (
  code: GitHubErrorCode,
  message: string,
  details?: ConstructorParameters<typeof GitHubError>[2],
) => GitHubError;

/** The request URL on the fixed origin, or a refusal; nothing else can be reached. */
function apiUrl(path: string, query: GitHubRequest["query"], fail: Fail): URL {
  if (
    !SAFE_PATH.test(path) ||
    path.includes("//") ||
    path.split("/").some((segment) => segment === "." || segment === "..")
  ) {
    throw fail("INVALID_REQUEST", "The GitHub API path was refused.");
  }

  const url = new URL(path, GITHUB_API_ORIGIN);

  for (const [name, value] of Object.entries(query ?? {})) {
    if (!QUERY_NAME.test(name) || !QUERY_VALUE.test(value)) {
      throw fail("INVALID_REQUEST", "The GitHub API query was refused.");
    }

    url.searchParams.set(name, value);
  }

  if (url.origin !== GITHUB_API_ORIGIN || url.pathname !== path) {
    throw fail("INVALID_REQUEST", "The GitHub API path was refused.");
  }

  return url;
}

/**
 * The top-level "message" string of a non-2xx JSON body, or undefined.
 * Control characters are removed, then the request's credentials and any
 * credential-shaped text are redacted, then it is cut to
 * GITHUB_MESSAGE_MAX_CHARS (redaction first, so a cut can never leave part
 * of a credential behind). Never used on a 2xx body.
 */
function errorBodyMessage(text: string, secrets: readonly string[]): string | undefined {
  let body: unknown;

  try {
    body = JSON.parse(text);
  } catch {
    return undefined;
  }

  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return undefined;
  }

  const message = (body as Record<string, unknown>).message;

  if (typeof message !== "string") {
    return undefined;
  }

  // eslint-disable-next-line no-control-regex
  const cleaned = redactSecrets(message.replace(/[\u0000-\u001f\u007f-\u009f]/g, ""), secrets)
    .trim()
    .slice(0, GITHUB_MESSAGE_MAX_CHARS);

  return cleaned === "" ? undefined : cleaned;
}

function printableHost(host: string): string {
  return PRINTABLE_HOST.test(host) ? host : "(unprintable host)";
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * The GitHub REST client's transport. It sends requests only to
 * https://api.github.com, refuses every redirect, enforces a headers timeout
 * and a total timeout, caps the response size while reading the body, parses
 * the rate-limit headers, and retries a rate-limited request once only if
 * GitHub asks for a wait of at most rateLimitMaxWaitMs. Every error message
 * and log line is redacted: the request's credential and any credential-shaped
 * text are removed.
 */
export function createGitHubHttp(options: GitHubHttpOptions = {}) {
  const fetchImpl: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));
  const headersTimeoutMs = options.headersTimeoutMs ?? GITHUB_HEADERS_TIMEOUT_MS;
  const totalTimeoutMs = options.totalTimeoutMs ?? GITHUB_TOTAL_TIMEOUT_MS;
  const archiveTotalTimeoutMs = options.archiveTotalTimeoutMs ?? GITHUB_ARCHIVE_TOTAL_TIMEOUT_MS;
  const defaultMaxBytes = options.maxResponseBytes ?? GITHUB_MAX_RESPONSE_BYTES;
  const rateLimitMaxWaitMs = options.rateLimitMaxWaitMs ?? GITHUB_RATE_LIMIT_MAX_WAIT_MS;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const log = options.log ?? console;

  /** Runs a request; after an abort, whatever failed is the abort's reason. */
  async function abortable<T>(signal: AbortSignal | undefined, run: () => Promise<T>): Promise<T> {
    signal?.throwIfAborted();

    try {
      return await run();
    } catch (error) {
      signal?.throwIfAborted();
      throw error;
    }
  }

  /** A request whose answer is JSON. */
  function request(input: GitHubRequest): Promise<GitHubResponse> {
    return abortable(input.signal, () =>
      send(input, GITHUB_ACCEPT, ({ status, body, rateLimit, contentType, fail, label }) => {
        const text = body.toString("utf8");
        let data: unknown = null;

        if (text !== "") {
          try {
            data = JSON.parse(text);
          } catch {
            throw fail("INVALID_RESPONSE", `GitHub answered ${label} with invalid JSON.`, {
              status,
              rateLimit,
            });
          }
        }

        return { status, data, rateLimit, contentType, byteLength: body.byteLength };
      }),
    );
  }

  /**
   * A request for the bytes of one file. Anything else that GitHub may send for a
   * path (the list of a folder, a submodule) has another media type and is refused.
   */
  function requestRaw(input: Omit<GitHubRequest, "body" | "method">): Promise<GitHubRawResponse> {
    return abortable(input.signal, () =>
      send(
        { ...input, method: "GET" },
        GITHUB_RAW_ACCEPT,
        ({ status, body, rateLimit, contentType, fail, label }) => {
          if (contentType?.split(";")[0]?.trim() !== GITHUB_RAW_ACCEPT) {
            throw fail("INVALID_RESPONSE", `GitHub answered ${label} with something else.`, {
              status,
              rateLimit,
            });
          }

          return { bytes: body, rateLimit };
        },
      ),
    );
  }

  /** Sends one request and hands its successful answer to `read`. */
  async function send<T>(
    input: GitHubRequest,
    accept: string,
    read: (answer: {
      status: number;
      body: Buffer;
      rateLimit: RateLimitInfo;
      contentType: string | undefined;
      fail: Fail;
      label: string;
    }) => T,
  ): Promise<T> {
    const credential = input.authorization.replace(/^(Bearer|token)\s+/i, "");
    const secrets = [credential, input.authorization];
    const fail: Fail = (code, message, details) =>
      new GitHubError(code, redactSecrets(message, secrets), details);
    const label = `${input.method} ${input.path}`;
    const url = apiUrl(input.path, input.query, fail);

    const headers: Record<string, string> = {
      Accept: accept,
      "X-GitHub-Api-Version": GITHUB_API_VERSION,
      "User-Agent": GITHUB_USER_AGENT,
      Authorization: input.authorization,
    };
    let body: string | undefined;

    if (input.body !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(input.body);
    }

    const maxBytes = input.maxResponseBytes ?? defaultMaxBytes;

    for (let attempt = 1; ; attempt += 1) {
      const controller = new AbortController();
      const onAbort = () => controller.abort();
      input.signal?.addEventListener("abort", onAbort, { once: true });
      let timedOut: "headers" | "total" | undefined;
      const totalTimer = setTimeout(() => {
        timedOut ??= "total";
        controller.abort();
      }, totalTimeoutMs);
      const headersTimer = setTimeout(() => {
        timedOut ??= "headers";
        controller.abort();
      }, headersTimeoutMs);
      const timeoutError = () =>
        timedOut === "headers"
          ? fail("TIMEOUT", `GitHub did not answer ${label} within ${headersTimeoutMs} ms.`)
          : fail("TIMEOUT", `GitHub did not complete ${label} within ${totalTimeoutMs} ms.`);

      try {
        let response: Response;

        try {
          response = await fetchImpl(url.href, {
            method: input.method,
            headers,
            ...(body === undefined ? {} : { body }),
            redirect: "manual",
            signal: controller.signal,
          });
        } catch (error) {
          if (timedOut) {
            throw timeoutError();
          }

          const reason = error instanceof Error ? error.message : "unknown error";
          throw fail("NETWORK_ERROR", `GitHub request ${label} failed: ${reason}`);
        } finally {
          clearTimeout(headersTimer);
        }

        const rateLimit = parseRateLimit(response.headers);
        const status = response.status;

        if (status >= 300 && status < 400) {
          await response.body?.cancel().catch(() => undefined);
          throw fail(
            "REDIRECT_REFUSED",
            `GitHub answered ${label} with a redirect (HTTP ${status}); redirects are refused.`,
            { status, rateLimit },
          );
        }

        const waitMs = rateLimitWaitMs(status, rateLimit, now());

        if (waitMs !== undefined) {
          await response.body?.cancel().catch(() => undefined);
          const resource = rateLimit.resource ?? "unknown";

          if (attempt === 1 && waitMs <= rateLimitMaxWaitMs) {
            log.warn(
              redactSecrets(
                `DevMirror API: GitHub rate limit (resource ${resource}) on ${label}; waiting ${waitMs} ms before one retry.`,
                secrets,
              ),
            );
            clearTimeout(totalTimer);
            await sleep(waitMs);
            continue;
          }

          throw fail(
            "RATE_LIMITED",
            `GitHub rate limit reached (resource ${resource}) on ${label}; retry after ${Math.ceil(waitMs / 1000)} s.`,
            { status, rateLimit, retryAfterMs: waitMs },
          );
        }

        // The body is parsed exactly as received: redaction applies only to
        // text that is printed, logged or put in an error, never to the body.
        const received = await readCapped(response, maxBytes, label, fail, () =>
          timedOut ? timeoutError() : undefined,
        );

        if (!response.ok) {
          const githubMessage = errorBodyMessage(received.toString("utf8"), secrets);
          throw fail("HTTP_ERROR", `GitHub API request ${label} failed with HTTP ${status}.`, {
            status,
            rateLimit,
            ...(githubMessage === undefined ? {} : { githubMessage }),
          });
        }

        return read({
          status,
          body: received,
          rateLimit,
          contentType: response.headers.get("content-type") ?? undefined,
          fail,
          label,
        });
      } finally {
        clearTimeout(totalTimer);
        clearTimeout(headersTimer);
        input.signal?.removeEventListener("abort", onAbort);
      }
    }
  }

  /**
   * Measures an archive (github:resolve --archive): the body is counted and
   * discarded, never kept, written or extracted.
   */
  async function requestArchive(input: ArchiveRequest): Promise<ArchiveMeasurement> {
    const startedMs = now();

    return withArchive(input, async (answer, body) => {
      let bytes = 0;

      for await (const chunk of body) {
        bytes += chunk.byteLength;
      }

      return {
        ...answer,
        bytes,
        maxBytes: input.maxBytes ?? ARCHIVE_MAX_BYTES,
        elapsedMs: now() - startedMs,
      };
    });
  }

  /**
   * Streams an archive into `consume`, which reads it at its own pace; the
   * body is never collected here. Redirects are handled by hand: one is
   * followed, only to an HTTPS URL on an ARCHIVE_REDIRECT_HOSTS host (default
   * port, no credentials), and without the Authorization header. The download
   * is aborted as soon as it exceeds maxBytes, after its total timeout, or
   * when `consume` settles. No rate-limit retry: the caller decides.
   */
  function withArchive<T>(
    input: ArchiveRequest,
    consume: (answer: ArchiveAnswer, body: AsyncIterable<Uint8Array>) => Promise<T>,
  ): Promise<T> {
    return abortable(input.signal, () => sendArchiveRequest(input, consume));
  }

  async function sendArchiveRequest<T>(
    input: ArchiveRequest,
    consume: (answer: ArchiveAnswer, body: AsyncIterable<Uint8Array>) => Promise<T>,
  ): Promise<T> {
    const credential = input.authorization.replace(/^(Bearer|token)\s+/i, "");
    // The redirect URL is added once known: its path and query are signed.
    const secrets = [credential, input.authorization];
    const fail: Fail = (code, message, details) =>
      new GitHubError(code, redactSecrets(message, secrets), details);
    const label = `GET ${input.path}`;
    const url = apiUrl(input.path, undefined, fail);
    const maxBytes = input.maxBytes ?? ARCHIVE_MAX_BYTES;
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    input.signal?.addEventListener("abort", onAbort, { once: true });
    let timedOut: "headers" | "total" | undefined;
    let waitingFor = "GitHub";
    const timeoutError = () =>
      timedOut === "headers"
        ? fail("TIMEOUT", `${waitingFor} did not answer ${label} within ${headersTimeoutMs} ms.`)
        : fail(
            "TIMEOUT",
            `The archive download did not complete within ${archiveTotalTimeoutMs} ms.`,
          );
    const totalTimer = setTimeout(() => {
      timedOut ??= "total";
      controller.abort();
    }, archiveTotalTimeoutMs);

    // Sends one GET with redirect: "manual". A network error's own message is
    // never used: it could quote the (signed) URL.
    const sendTo = async (target: string, headers: Record<string, string>): Promise<Response> => {
      const headersTimer = setTimeout(() => {
        timedOut ??= "headers";
        controller.abort();
      }, headersTimeoutMs);

      try {
        return await fetchImpl(target, {
          method: "GET",
          headers,
          redirect: "manual",
          signal: controller.signal,
        });
      } catch {
        if (timedOut) {
          throw timeoutError();
        }

        throw fail(
          "NETWORK_ERROR",
          `The request to ${waitingFor} for ${label} failed (network error).`,
        );
      } finally {
        clearTimeout(headersTimer);
      }
    };

    try {
      const first = await sendTo(url.href, {
        Accept: GITHUB_ACCEPT,
        "X-GitHub-Api-Version": GITHUB_API_VERSION,
        "User-Agent": GITHUB_USER_AGENT,
        Authorization: input.authorization,
      });
      const apiStatus = first.status;
      const apiRateLimit = parseRateLimit(first.headers);
      let final = first;
      let redirect: ArchiveMeasurement["redirect"];

      if (apiStatus >= 300 && apiStatus < 400) {
        await first.body?.cancel().catch(() => undefined);
        const location = first.headers.get("location");

        if (location === null || location.trim() === "") {
          throw fail(
            "REDIRECT_REFUSED",
            `GitHub answered ${label} with HTTP ${apiStatus} but no Location header.`,
            { status: apiStatus, rateLimit: apiRateLimit },
          );
        }

        secrets.push(location);
        let target: URL;

        try {
          target = new URL(location);
        } catch {
          throw fail(
            "REDIRECT_REFUSED",
            `GitHub answered ${label} with HTTP ${apiStatus} and a Location that is not an absolute URL; the redirect was not followed.`,
            { status: apiStatus, rateLimit: apiRateLimit },
          );
        }

        secrets.push(target.href, target.pathname + target.search, target.search);
        for (const value of target.searchParams.values()) {
          secrets.push(value);
        }

        const host = printableHost(target.hostname);

        if (target.protocol !== "https:") {
          throw fail(
            "REDIRECT_REFUSED",
            `GitHub redirected ${label} to a non-HTTPS URL (host ${host}); the redirect was not followed.`,
            { status: apiStatus, rateLimit: apiRateLimit },
          );
        }

        if (!ARCHIVE_REDIRECT_HOSTS.includes(target.hostname)) {
          throw fail(
            "REDIRECT_REFUSED",
            `GitHub redirected ${label} to host ${host}, which is not on the archive host allowlist; the redirect was not followed.`,
            { status: apiStatus, rateLimit: apiRateLimit },
          );
        }

        if (target.port !== "" || target.username !== "" || target.password !== "") {
          throw fail(
            "REDIRECT_REFUSED",
            `GitHub redirected ${label} to host ${host} with a port or credentials in the URL; the redirect was not followed.`,
            { status: apiStatus, rateLimit: apiRateLimit },
          );
        }

        waitingFor = `the archive host ${host}`;
        // No Authorization header: the archive host gets only what the
        // signed URL itself carries.
        final = await sendTo(target.href, { "User-Agent": GITHUB_USER_AGENT });
        redirect = { host, rateLimit: parseRateLimit(final.headers) };

        if (final.status >= 300 && final.status < 400) {
          await final.body?.cancel().catch(() => undefined);
          throw fail(
            "REDIRECT_REFUSED",
            `The archive host ${host} answered with another redirect (HTTP ${final.status}); only one redirect is followed.`,
            { status: final.status, rateLimit: apiRateLimit },
          );
        }
      } else {
        const waitMs = rateLimitWaitMs(apiStatus, apiRateLimit, now());

        if (waitMs !== undefined) {
          await first.body?.cancel().catch(() => undefined);
          throw fail(
            "RATE_LIMITED",
            `GitHub rate limit reached (resource ${apiRateLimit.resource ?? "unknown"}) on ${label}; retry after ${Math.ceil(waitMs / 1000)} s.`,
            { status: apiStatus, rateLimit: apiRateLimit, retryAfterMs: waitMs },
          );
        }
      }

      if (!final.ok) {
        await final.body?.cancel().catch(() => undefined);
        throw fail(
          "HTTP_ERROR",
          redirect
            ? `The archive host ${redirect.host} answered ${label} with HTTP ${final.status}.`
            : `GitHub API request ${label} failed with HTTP ${final.status}.`,
          { status: final.status, rateLimit: apiRateLimit },
        );
      }

      const contentType = final.headers.get("content-type")?.trim();
      const answer: ArchiveAnswer = {
        apiStatus,
        apiRateLimit,
        redirect,
        status: final.status,
        contentType:
          contentType === undefined
            ? undefined
            : PRINTABLE_CONTENT_TYPE.test(contentType)
              ? contentType
              : "(unprintable)",
      };
      const body = streamCapped(final, maxBytes, fail, () =>
        timedOut ? timeoutError() : undefined,
      );

      return await consume(
        answer,
        (async function* () {
          yield* body;
          // The timeout is for the download, not for what the consumer does next.
          clearTimeout(totalTimer);
        })(),
      );
    } finally {
      clearTimeout(totalTimer);
      input.signal?.removeEventListener("abort", onAbort);
      // Ends a download the consumer did not read to its end.
      controller.abort();
    }
  }

  return { request, requestRaw, requestArchive, withArchive };
}

export type GitHubHttp = ReturnType<typeof createGitHubHttp>;

/**
 * Reads the body and stops as soon as it exceeds maxBytes (the Content-Length
 * header, when present, is checked first).
 */
async function readCapped(
  response: Response,
  maxBytes: number,
  label: string,
  fail: Fail,
  timeoutError: () => GitHubError | undefined,
): Promise<Buffer> {
  const tooLarge = () =>
    fail("RESPONSE_TOO_LARGE", `GitHub's answer to ${label} exceeded ${maxBytes} bytes.`);
  const declared = response.headers.get("content-length");

  if (declared !== null && /^[0-9]+$/.test(declared) && Number(declared) > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw tooLarge();
  }

  if (!response.body) {
    return Buffer.alloc(0);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();

      if (done) {
        break;
      }

      total += value.byteLength;

      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw tooLarge();
      }

      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof GitHubError) {
      throw error;
    }

    throw timeoutError() ?? fail("NETWORK_ERROR", `Reading GitHub's answer to ${label} failed.`);
  }

  return Buffer.concat(chunks);
}

/**
 * The body's chunks as they arrive; fails as soon as they exceed maxBytes (a
 * larger Content-Length is refused before reading).
 */
async function* streamCapped(
  response: Response,
  maxBytes: number,
  fail: Fail,
  timeoutError: () => GitHubError | undefined,
): AsyncGenerator<Uint8Array> {
  const tooLarge = () =>
    fail("RESPONSE_TOO_LARGE", `The archive exceeded ${maxBytes} bytes; the download was aborted.`);
  const declared = response.headers.get("content-length");

  if (declared !== null && /^[0-9]+$/.test(declared) && Number(declared) > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw tooLarge();
  }

  if (!response.body) {
    return;
  }

  const reader = response.body.getReader();
  let total = 0;

  try {
    for (;;) {
      let next: Awaited<ReturnType<typeof reader.read>>;

      try {
        next = await reader.read();
      } catch {
        throw timeoutError() ?? fail("NETWORK_ERROR", "Reading the archive failed.");
      }

      if (next.done) {
        return;
      }

      total += next.value.byteLength;

      if (total > maxBytes) {
        throw tooLarge();
      }

      yield next.value;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
