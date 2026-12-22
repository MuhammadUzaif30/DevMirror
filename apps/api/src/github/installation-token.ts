import type { KeyObject } from "node:crypto";
import { GitHubError } from "./errors.js";
import type { GitHubHttp } from "./http.js";
import { createAppJwt } from "./jwt.js";

/** A cached token is replaced this long before GitHub's stated expiry. */
export const INSTALLATION_TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;
/** The only permissions requested for, and accepted on, an installation token. */
export const INSTALLATION_TOKEN_PERMISSIONS = { contents: "read", metadata: "read" } as const;

export interface InstallationTokenOptions {
  http: GitHubHttp;
  appId: number;
  installationId: number;
  privateKey: KeyObject;
  now?: () => number;
}

function grantsExactlyRequestedPermissions(permissions: unknown): boolean {
  if (typeof permissions !== "object" || permissions === null || Array.isArray(permissions)) {
    return false;
  }

  const granted = Object.entries(permissions as Record<string, unknown>);
  const requested = Object.entries(INSTALLATION_TOKEN_PERMISSIONS);

  return (
    granted.length === requested.length &&
    requested.every(([name, level]) => (permissions as Record<string, unknown>)[name] === level)
  );
}

/** The checks a mint can fail, named in every mint failure message. */
export type MintCheck = "status" | "token-shape" | "expiry" | "granted-permissions";

/** Fixed hint for HTTP 401 from the mint request. */
export const MINT_401_HINT =
  "Hint: check the App ID, that the private key belongs to this App, and that the system clock is correct.";

const MAX_LISTED_PERMISSIONS = 20;

/**
 * The granted permissions as "name:level" pairs (names and levels only,
 * each checked against a plain pattern), sorted, at most 20.
 */
function describeGrantedPermissions(permissions: unknown): string {
  if (typeof permissions !== "object" || permissions === null || Array.isArray(permissions)) {
    return "no permissions object";
  }

  const entries = Object.entries(permissions as Record<string, unknown>);

  if (entries.length === 0) {
    return "no permissions";
  }

  const pairs = entries
    .map(([name, level]) => {
      const printableName = /^[a-z_]{1,64}$/.test(name) ? name : "(unprintable name)";
      const printableLevel =
        typeof level === "string" && /^(read|write|admin)$/.test(level)
          ? level
          : "(unprintable level)";
      return `${printableName}:${printableLevel}`;
    })
    .sort();
  const listed = pairs.slice(0, MAX_LISTED_PERMISSIONS).join(", ");

  return pairs.length > MAX_LISTED_PERMISSIONS
    ? `${listed} and ${pairs.length - MAX_LISTED_PERMISSIONS} more`
    : listed;
}

const MAX_LISTED_KEYS = 12;

/**
 * Safe metadata about a 2xx mint answer, for the token-shape failure: the
 * HTTP status, the content type, the body's byte length, the top-level JSON
 * key NAMES (each reduced to [A-Za-z0-9_], at most 12), and the type and
 * length of the "token" value. Never any character of the value itself.
 * Worded so the redactor leaves it intact ("token" is never followed by a
 * space and a word).
 */
function describeAnswerShape(
  response: { status: number; contentType: string | undefined; byteLength: number },
  data: unknown,
  token: unknown,
): string {
  const contentType =
    response.contentType === undefined
      ? "none"
      : response.contentType.replace(/[^A-Za-z0-9/+.;=_ -]/g, "").slice(0, 100) || "unprintable";
  let keys: string;

  if (typeof data !== "object" || data === null) {
    keys = data === null ? "none (empty body or null)" : `none (a JSON ${typeof data})`;
  } else if (Array.isArray(data)) {
    keys = "none (a JSON array)";
  } else {
    const names = Object.keys(data).map(
      (name) => name.replace(/[^A-Za-z0-9_]/g, "").slice(0, 64) || "_",
    );
    keys =
      names.length === 0
        ? "none"
        : `[${names.slice(0, MAX_LISTED_KEYS).join(", ")}]` +
          (names.length > MAX_LISTED_KEYS ? ` and ${names.length - MAX_LISTED_KEYS} more` : "");
  }

  const valueType = token === null ? "null" : Array.isArray(token) ? "array" : typeof token;
  const length = typeof token === "string" ? `, length ${token.length}` : "";

  return (
    `Answer: HTTP ${response.status}, content-type ${contentType}, ${response.byteLength} bytes, ` +
    `top-level keys ${keys}; the "token" value: type ${valueType}${length}.`
  );
}

/**
 * A mint failure. Every message starts the same way, names the failed check,
 * and is worded so that the redactor leaves it intact: the word "token" is
 * never followed by a space and another word.
 */
function mintFailure(
  check: MintCheck,
  detail: string,
  details: ConstructorParameters<typeof GitHubError>[2],
): GitHubError {
  return new GitHubError(
    check === "status" && details?.status !== undefined && details.status >= 300
      ? "HTTP_ERROR"
      : "INVALID_RESPONSE",
    `Could not mint the installation access token. Failed check: ${check}. ${detail}`,
    { ...details, duringMint: true },
  );
}

/**
 * Mints GitHub App installation tokens limited to contents:read and
 * metadata:read, and keeps the current one in this process's memory only
 * (never in PostgreSQL, Redis, logs or errors) until 5 minutes before its
 * stated expiry. Concurrent callers share one in-flight mint; a failed mint
 * is not cached, so the next call tries again.
 */
export function createInstallationTokenProvider({
  http,
  appId,
  installationId,
  privateKey,
  now = Date.now,
}: InstallationTokenOptions) {
  let cached: { token: string; expiresAtMs: number } | undefined;
  let inFlight: Promise<string> | undefined;

  async function mint(): Promise<string> {
    const jwt = createAppJwt(appId, privateKey, now());
    let response: Awaited<ReturnType<GitHubHttp["request"]>>;

    try {
      response = await http.request({
        method: "POST",
        path: `/app/installations/${installationId}/access_tokens`,
        authorization: `Bearer ${jwt}`,
        body: { permissions: INSTALLATION_TOKEN_PERMISSIONS },
      });
    } catch (error) {
      // A non-2xx answer: its status and GitHub's own message (already
      // cleaned and redacted by the transport). Other failures (timeout,
      // network, rate limit, redirect) keep their own messages.
      if (error instanceof GitHubError && error.code === "HTTP_ERROR" && error.status) {
        const message =
          error.githubMessage === undefined
            ? "without a message"
            : `with the message "${error.githubMessage}"`;
        throw mintFailure(
          "status",
          `GitHub answered HTTP ${error.status} ${message}.` +
            (error.status === 401 ? ` ${MINT_401_HINT}` : ""),
          {
            status: error.status,
            ...(error.rateLimit ? { rateLimit: error.rateLimit } : {}),
            ...(error.githubMessage === undefined ? {} : { githubMessage: error.githubMessage }),
          },
        );
      }

      throw error;
    }

    // From here on the body is a 2xx answer that may hold the token: no part
    // of it is ever put into a message, except permission names and levels.
    const data = response.data as Record<string, unknown> | null;
    const token = data?.token;
    const expiresAtMs = typeof data?.expires_at === "string" ? Date.parse(data.expires_at) : NaN;
    const details = { status: response.status, rateLimit: response.rateLimit };

    if (response.status !== 201) {
      throw mintFailure(
        "status",
        `GitHub answered HTTP ${response.status}, expected 201.`,
        details,
      );
    }

    // Installation tokens are opaque (the stateless format is about 520
    // characters and its length varies): only printable ASCII and a length
    // of 20-4096 are checked, never a prefix or pattern.
    if (typeof token !== "string" || !/^[\x21-\x7e]{20,4096}$/.test(token)) {
      throw mintFailure(
        "token-shape",
        'The answer has no usable "token" value (missing, or not 20-4096 printable ASCII characters). ' +
          describeAnswerShape(response, data, token),
        details,
      );
    }

    if (!Number.isFinite(expiresAtMs)) {
      throw mintFailure(
        "expiry",
        "The answer's expires_at is missing or not a valid date.",
        details,
      );
    }

    if (expiresAtMs <= now()) {
      throw mintFailure(
        "expiry",
        "The answer's expires_at is not in the future; check the system clock.",
        details,
      );
    }

    if (!grantsExactlyRequestedPermissions(data?.permissions)) {
      throw mintFailure(
        "granted-permissions",
        `GitHub granted ${describeGrantedPermissions(data?.permissions)} instead of exactly contents:read and metadata:read; the minted value was discarded.`,
        details,
      );
    }

    cached = { token, expiresAtMs };

    return token;
  }

  return {
    /** The current installation token, minting a new one when needed. */
    getToken(): Promise<string> {
      if (cached && now() < cached.expiresAtMs - INSTALLATION_TOKEN_REFRESH_MARGIN_MS) {
        return Promise.resolve(cached.token);
      }

      inFlight ??= mint().finally(() => {
        inFlight = undefined;
      });

      return inFlight;
    },
    /**
     * Forgets the cached token if it is the one GitHub just refused (401). A
     * newer token, minted meanwhile by another caller, is kept.
     */
    invalidate(token: string): void {
      if (cached?.token === token) {
        cached = undefined;
      }
    },
  };
}

export type InstallationTokenProvider = ReturnType<typeof createInstallationTokenProvider>;
