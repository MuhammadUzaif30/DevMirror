/**
 * The HTTP client for sign-in providers (ADR 0002). Separate from the GitHub
 * App client: it talks only to the exact hosts below, over HTTPS on the
 * default port, never follows a redirect, enforces a timeout and a response
 * size cap, and never puts a request or response body, header value, token,
 * code or secret into an error or a log line. Fakes enter only through the
 * injected fetch; there is no test-mode host bypass.
 *
 * Every call logs one line: the call's fixed label and the HTTP status (or a
 * fixed failure word). That is the only logging here.
 */

/** The only hosts a provider call may reach (exact match). */
export const AUTH_PROVIDER_HOSTS: readonly string[] = [
  "github.com",
  "api.github.com",
  "oauth2.googleapis.com",
  "www.googleapis.com",
];
/** Each call ends after this long, headers and body together. */
export const AUTH_HTTP_TIMEOUT_MS = 10_000;
/** Larger answers are refused (token, user, emails and JWKS answers are small). */
export const AUTH_HTTP_MAX_RESPONSE_BYTES = 65_536;

export type AuthFetch = (url: string, init: RequestInit) => Promise<Response>;

/** The fixed names of every provider call, used in the log line. */
export type AuthCallLabel =
  | "google-token"
  | "google-jwks"
  | "github-token"
  | "github-user"
  | "github-emails"
  | "github-revoke";

/**
 * unavailable: the provider could not be reached or answered unusably
 * (network, timeout, 5xx, redirect, oversized). rejected: the provider or
 * our checks refused the sign-in (4xx, an error answer, a failed check).
 */
export type ProviderFailureKind = "unavailable" | "rejected";

/** A failure with a fixed reason code; never carries provider text. */
export class ProviderError extends Error {
  readonly kind: ProviderFailureKind;
  readonly reason: string;

  constructor(kind: ProviderFailureKind, reason: string) {
    super(`Sign-in provider ${kind}: ${reason}.`);
    this.name = "ProviderError";
    this.kind = kind;
    this.reason = reason;
  }
}

export interface AuthHttpResponse {
  status: number;
  text: string;
  contentType: string;
  cacheControl: string;
}

export interface AuthHttpRequest {
  label: AuthCallLabel;
  method: "GET" | "POST" | "DELETE";
  url: string;
  headers?: Readonly<Record<string, string>>;
  body?: string;
}

export interface AuthHttpOptions {
  fetch?: AuthFetch;
  timeoutMs?: number;
  maxResponseBytes?: number;
  log?: (line: string) => void;
}

export type AuthHttp = (request: AuthHttpRequest) => Promise<AuthHttpResponse>;

/** Refuses any URL that is not https://<allowlisted host>/... on the default port. */
export function assertAllowedProviderUrl(url: string): URL {
  let parsed: URL;

  try {
    parsed = new URL(url);
  } catch {
    throw new ProviderError("unavailable", "invalid_url");
  }

  if (
    parsed.protocol !== "https:" ||
    parsed.port !== "" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    !AUTH_PROVIDER_HOSTS.includes(parsed.hostname)
  ) {
    throw new ProviderError("unavailable", "host_not_allowed");
  }

  return parsed;
}

async function readCapped(response: Response, maxBytes: number): Promise<string> {
  const declared = response.headers.get("content-length");

  if (declared !== null && /^[0-9]+$/.test(declared) && Number(declared) > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new ProviderError("unavailable", "response_too_large");
  }

  if (!response.body) {
    return "";
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  for (;;) {
    const { done, value } = await reader.read();

    if (done) {
      break;
    }

    total += value.byteLength;

    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new ProviderError("unavailable", "response_too_large");
    }

    chunks.push(value);
  }

  return Buffer.concat(chunks).toString("utf8");
}

export function createAuthHttp({
  fetch: fetchImpl = (url, init) => fetch(url, init),
  timeoutMs = AUTH_HTTP_TIMEOUT_MS,
  maxResponseBytes = AUTH_HTTP_MAX_RESPONSE_BYTES,
  log = (line) => console.info(line),
}: AuthHttpOptions = {}): AuthHttp {
  return async ({ label, method, url, headers = {}, body }) => {
    const parsed = assertAllowedProviderUrl(url);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      let response: Response;

      try {
        response = await fetchImpl(parsed.href, {
          method,
          headers: { "User-Agent": "DevMirror-API", ...headers },
          ...(body === undefined ? {} : { body }),
          redirect: "manual",
          signal: controller.signal,
        });
      } catch {
        log(`DevMirror API: auth provider call ${label} failed (network or timeout).`);
        throw new ProviderError("unavailable", "network");
      }

      log(`DevMirror API: auth provider call ${label} answered ${response.status}.`);

      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel().catch(() => undefined);
        throw new ProviderError("unavailable", "redirect_refused");
      }

      let text: string;

      try {
        text = await readCapped(response, maxResponseBytes);
      } catch (error) {
        if (error instanceof ProviderError) {
          throw error;
        }

        throw new ProviderError("unavailable", "network");
      }

      return {
        status: response.status,
        text,
        contentType: response.headers.get("content-type") ?? "",
        cacheControl: response.headers.get("cache-control") ?? "",
      };
    } finally {
      clearTimeout(timer);
    }
  };
}

/** Parses a JSON object answer, or throws a fixed-reason ProviderError. */
export function parseJsonObject(
  text: string,
  reviver?: (this: unknown, key: string, value: unknown, context?: { source?: string }) => unknown,
): Record<string, unknown> {
  let parsed: unknown;

  try {
    parsed = JSON.parse(text, reviver as Parameters<typeof JSON.parse>[1]);
  } catch {
    throw new ProviderError("unavailable", "invalid_json");
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new ProviderError("unavailable", "invalid_json");
  }

  return parsed as Record<string, unknown>;
}

/** Maps a non-2xx status: 5xx (and 429) unavailable, other 4xx rejected. */
export function failForStatus(status: number, reason: string): ProviderError {
  return new ProviderError(status >= 500 || status === 429 ? "unavailable" : "rejected", reason);
}
