import { type AuthHttp, ProviderError, failForStatus, parseJsonObject } from "./http.js";
import type { VerifiedIdentity } from "./identity.js";
import type { ProviderCredentials } from "./provider-config.js";

/**
 * GitHub sign-in through the existing GitHub App's user authorization (ADR
 * 0002, D1). Web application flow with state and PKCE (S256; GitHub's docs:
 * "the plain code challenge method is not supported"). The user token is
 * used in memory for GET /user and GET /user/emails only, then ALWAYS revoked
 * with DELETE /applications/{client_id}/token (also when a later step
 * fails); the refresh token in the same answer is dropped unused. Only the
 * revoke status is logged (by the HTTP client's call line). The token is
 * opaque (GitHub's guidance): only printable ASCII and a length of 20 to 4096
 * are required. A token of any other shape is revoked before it is refused.
 */

export const GITHUB_AUTHORIZE_URL = "https://github.com/login/oauth/authorize";
export const GITHUB_TOKEN_URL = "https://github.com/login/oauth/access_token";
export const GITHUB_API = "https://api.github.com";
const API_HEADERS = {
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
};
const GITHUB_ID = /^[1-9][0-9]{0,19}$/;
const TOKEN_FORM = /^[\x21-\x7e]{20,4096}$/;
/** The longest refused access_token that is still sent to the revoke call. */
const REVOKE_MAX_LENGTH = 8192;

export interface GitHubAuthorizeParameters {
  redirectUri: string;
  state: string;
  codeChallenge: string;
}

export interface GitHubProvider {
  authorizeUrl(parameters: GitHubAuthorizeParameters): string;
  signIn(code: string, codeVerifier: string, redirectUri: string): Promise<VerifiedIdentity>;
}

export interface GitHubProviderOptions {
  credentials: ProviderCredentials;
  http: AuthHttp;
}

/**
 * Parses GET /user, keeping the numeric "id" as its exact decimal source
 * text (JSON numbers above 2^53 would lose precision as JavaScript numbers).
 */
export function parseGitHubUser(text: string): {
  id: string;
  login: string;
  name: string | undefined;
} {
  const user = parseJsonObject(text, function (this: unknown, key, value, context) {
    if (key === "id") {
      // Only a JSON number counts (a string "id" is refused), read from its
      // source text. Fails closed if the runtime does not pass the source.
      return typeof value === "number" && typeof context?.source === "string"
        ? context.source
        : undefined;
    }

    return value;
  });

  if (typeof user.id !== "string" || !GITHUB_ID.test(user.id)) {
    throw new ProviderError("rejected", "github_user_id");
  }

  if (typeof user.login !== "string" || !/^[A-Za-z0-9-]{1,39}$/.test(user.login)) {
    throw new ProviderError("rejected", "github_user_login");
  }

  const name =
    typeof user.name === "string" && user.name.trim() !== ""
      ? user.name.trim().slice(0, 200)
      : undefined;

  return { id: user.id, login: user.login, name };
}

/** The primary, verified email in lowercase, or undefined. */
export function primaryVerifiedEmail(text: string): string | undefined {
  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }

  if (!Array.isArray(parsed)) {
    return undefined;
  }

  for (const entry of parsed) {
    if (
      typeof entry === "object" &&
      entry !== null &&
      (entry as Record<string, unknown>).primary === true &&
      (entry as Record<string, unknown>).verified === true
    ) {
      const email = (entry as Record<string, unknown>).email;

      return typeof email === "string" && email.length <= 254 && email.includes("@")
        ? email.toLowerCase()
        : undefined;
    }
  }

  return undefined;
}

export function createGitHubProvider({ credentials, http }: GitHubProviderOptions): GitHubProvider {
  const basicAuth = `Basic ${Buffer.from(`${credentials.clientId}:${credentials.clientSecret}`).toString("base64")}`;

  async function revoke(token: string): Promise<void> {
    try {
      // The HTTP client logs "github-revoke answered <status>" (expect 204).
      await http({
        label: "github-revoke",
        method: "DELETE",
        url: `${GITHUB_API}/applications/${encodeURIComponent(credentials.clientId)}/token`,
        headers: { ...API_HEADERS, Authorization: basicAuth, "Content-Type": "application/json" },
        body: JSON.stringify({ access_token: token }),
      });
    } catch {
      // Logged by the client as a failed call; the token is discarded anyway.
    }
  }

  return {
    authorizeUrl({ redirectUri, state, codeChallenge }) {
      const url = new URL(GITHUB_AUTHORIZE_URL);
      url.search = new URLSearchParams({
        client_id: credentials.clientId,
        redirect_uri: redirectUri,
        state,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
        allow_signup: "false",
      }).toString();

      return url.href;
    },

    async signIn(code, codeVerifier, redirectUri) {
      const exchange = await http({
        label: "github-token",
        method: "POST",
        url: GITHUB_TOKEN_URL,
        headers: {
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          client_id: credentials.clientId,
          client_secret: credentials.clientSecret,
          code,
          redirect_uri: redirectUri,
          code_verifier: codeVerifier,
        }).toString(),
      });

      if (exchange.status !== 200) {
        throw failForStatus(exchange.status, "token_exchange");
      }

      // Only access_token is read; refresh_token is never touched.
      const token = parseJsonObject(exchange.text).access_token;

      if (typeof token !== "string" || !TOKEN_FORM.test(token)) {
        // An issued token of an unexpected shape is revoked first, so it never
        // stays alive. An "error" answer (e.g. bad_verification_code) has none.
        if (typeof token === "string" && token !== "" && token.length <= REVOKE_MAX_LENGTH) {
          await revoke(token);
        }

        throw new ProviderError("rejected", "token_exchange");
      }

      try {
        const userResponse = await http({
          label: "github-user",
          method: "GET",
          url: `${GITHUB_API}/user`,
          headers: { ...API_HEADERS, Authorization: `Bearer ${token}` },
        });

        if (userResponse.status !== 200) {
          throw failForStatus(userResponse.status, "github_user");
        }

        const user = parseGitHubUser(userResponse.text);
        const emailsResponse = await http({
          label: "github-emails",
          method: "GET",
          url: `${GITHUB_API}/user/emails`,
          headers: { ...API_HEADERS, Authorization: `Bearer ${token}` },
        });
        // Without the "Email addresses" permission this is 403/404: sign-in
        // still works by numeric ID, with no email recorded.
        const email =
          emailsResponse.status === 200 ? primaryVerifiedEmail(emailsResponse.text) : undefined;

        return {
          provider: "github",
          providerUserId: user.id,
          email,
          emailVerified: email !== undefined,
          displayName: user.name ?? user.login,
        };
      } finally {
        await revoke(token);
      }
    },
  };
}
