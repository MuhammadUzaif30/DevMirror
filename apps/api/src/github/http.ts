import {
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
export const GITHUB_USER_AGENT = "DevMirror-API";
/** Default response-size cap; a request may set its own. */
export const GITHUB_MAX_RESPONSE_BYTES = 1_048_576;

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface GitHubLogger {
  warn(message: string): void;
}

export interface GitHubHttpOptions {
  fetch?: FetchLike;
  headersTimeoutMs?: number;
  totalTimeoutMs?: number;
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
  maxResponseBytes?: number;
}

export interface GitHubResponse {
  status: number;
  data: unknown;
  rateLimit: RateLimitInfo;
}

// Characters allowed in a request path; dot segments and empty segments are
// refused separately.
const SAFE_PATH = /^\/[A-Za-z0-9._~%/-]*$/;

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
  const defaultMaxBytes = options.maxResponseBytes ?? GITHUB_MAX_RESPONSE_BYTES;
  const rateLimitMaxWaitMs = options.rateLimitMaxWaitMs ?? GITHUB_RATE_LIMIT_MAX_WAIT_MS;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const log = options.log ?? console;

  async function request(input: GitHubRequest): Promise<GitHubResponse> {
    const credential = input.authorization.replace(/^(Bearer|token)\s+/i, "");
    const secrets = [credential, input.authorization];
    const fail = (
      code: GitHubErrorCode,
      message: string,
      details?: ConstructorParameters<typeof GitHubError>[2],
    ) => new GitHubError(code, redactSecrets(message, secrets), details);
    const label = `${input.method} ${input.path}`;

    if (
      !SAFE_PATH.test(input.path) ||
      input.path.includes("//") ||
      input.path.split("/").some((segment) => segment === "." || segment === "..")
    ) {
      throw fail("INVALID_REQUEST", "The GitHub API path was refused.");
    }

    const url = new URL(input.path, GITHUB_API_ORIGIN);

    if (url.origin !== GITHUB_API_ORIGIN || url.pathname !== input.path) {
      throw fail("INVALID_REQUEST", "The GitHub API path was refused.");
    }

    const headers: Record<string, string> = {
      Accept: GITHUB_ACCEPT,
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

        const text = await readCapped(response, maxBytes, label, fail, () =>
          timedOut ? timeoutError() : undefined,
        );

        if (!response.ok) {
          throw fail("HTTP_ERROR", `GitHub API request ${label} failed with HTTP ${status}.`, {
            status,
            rateLimit,
          });
        }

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

        return { status, data, rateLimit };
      } finally {
        clearTimeout(totalTimer);
        clearTimeout(headersTimer);
      }
    }
  }

  return { request };
}

export type GitHubHttp = ReturnType<typeof createGitHubHttp>;

/**
 * Reads the body as UTF-8 and stops as soon as it exceeds maxBytes (the
 * Content-Length header, when present, is checked first).
 */
async function readCapped(
  response: Response,
  maxBytes: number,
  label: string,
  fail: (code: GitHubErrorCode, message: string) => GitHubError,
  timeoutError: () => GitHubError | undefined,
): Promise<string> {
  const tooLarge = () =>
    fail("RESPONSE_TOO_LARGE", `GitHub's answer to ${label} exceeded ${maxBytes} bytes.`);
  const declared = response.headers.get("content-length");

  if (declared !== null && /^[0-9]+$/.test(declared) && Number(declared) > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw tooLarge();
  }

  if (!response.body) {
    return "";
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

  return Buffer.concat(chunks).toString("utf8");
}
