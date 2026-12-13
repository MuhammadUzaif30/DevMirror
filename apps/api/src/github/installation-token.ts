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
    const response = await http.request({
      method: "POST",
      path: `/app/installations/${installationId}/access_tokens`,
      authorization: `Bearer ${jwt}`,
      body: { permissions: INSTALLATION_TOKEN_PERMISSIONS },
    });
    const data = response.data as Record<string, unknown> | null;
    const token = data?.token;
    const expiresAtMs = typeof data?.expires_at === "string" ? Date.parse(data.expires_at) : NaN;

    if (
      response.status !== 201 ||
      typeof token !== "string" ||
      !/^[\x21-\x7e]{20,255}$/.test(token) ||
      !Number.isFinite(expiresAtMs) ||
      expiresAtMs <= now()
    ) {
      throw new GitHubError(
        "INVALID_RESPONSE",
        "GitHub's installation token response was not usable (status, token or expiry).",
        { status: response.status, rateLimit: response.rateLimit },
      );
    }

    if (!grantsExactlyRequestedPermissions(data?.permissions)) {
      throw new GitHubError(
        "INVALID_RESPONSE",
        "GitHub granted permissions other than exactly contents:read and metadata:read; the token is not used.",
        { status: response.status, rateLimit: response.rateLimit },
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
  };
}

export type InstallationTokenProvider = ReturnType<typeof createInstallationTokenProvider>;
