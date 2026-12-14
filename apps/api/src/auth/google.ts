import { type KeyObject, createPublicKey, verify as verifySignature } from "node:crypto";
import { type AuthHttp, ProviderError, failForStatus, parseJsonObject } from "./http.js";
import type { ProviderCredentials } from "./provider-config.js";
import type { VerifiedIdentity } from "./identity.js";

/**
 * Google sign-in (ADR 0002): authorization code flow with PKCE (S256) and a
 * nonce, scope "openid email" only, no offline access. The ID token from the
 * token endpoint is verified here: RS256 only, a key from Google's JWKS,
 * exact audience, issuer, azp, time claims with at most 60 s skew, nonce and
 * email_verified. The access token in the same answer is dropped unused.
 */

export const GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
export const GOOGLE_SCOPE = "openid email";
export const GOOGLE_ISSUERS: readonly string[] = [
  "accounts.google.com",
  "https://accounts.google.com",
];
/** Clock skew allowed on exp and iat. */
export const ID_TOKEN_SKEW_SECONDS = 60;
/** JWKS cache lifetime bounds (Cache-Control max-age is clamped into them). */
export const JWKS_MIN_TTL_MS = 60_000;
export const JWKS_MAX_TTL_MS = 6 * 60 * 60 * 1000;
export const JWKS_DEFAULT_TTL_MS = 60 * 60 * 1000;
/** An unknown kid refetches the JWKS at most this often. */
export const JWKS_REFETCH_MIN_INTERVAL_MS = 30_000;
const ID_TOKEN_MAX_LENGTH = 8192;
const MIN_RSA_BITS = 2048;

export interface GoogleAuthorizeParameters {
  redirectUri: string;
  state: string;
  nonce: string;
  codeChallenge: string;
}

export interface GoogleProvider {
  authorizeUrl(parameters: GoogleAuthorizeParameters): string;
  /** Exchanges the code and verifies the ID token; returns the identity. */
  signIn(
    code: string,
    codeVerifier: string,
    redirectUri: string,
    nonce: string,
  ): Promise<VerifiedIdentity>;
}

export interface GoogleProviderOptions {
  credentials: ProviderCredentials;
  http: AuthHttp;
  clock?: () => Date;
}

function decodeSegment(segment: string): Record<string, unknown> {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) {
    throw new ProviderError("rejected", "id_token_malformed");
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
  } catch {
    throw new ProviderError("rejected", "id_token_malformed");
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new ProviderError("rejected", "id_token_malformed");
  }

  return parsed as Record<string, unknown>;
}

function maxAgeMs(cacheControl: string): number {
  const match = /(?:^|[,\s])max-age=(\d{1,9})(?:$|[,\s])/i.exec(cacheControl);
  const requested = match?.[1] === undefined ? JWKS_DEFAULT_TTL_MS : Number(match[1]) * 1000;

  return Math.min(Math.max(requested, JWKS_MIN_TTL_MS), JWKS_MAX_TTL_MS);
}

/** Imports the RSA signing keys of a JWKS answer, keyed by kid. */
function importJwks(text: string): Map<string, KeyObject> {
  const body = parseJsonObject(text);
  const keys = Array.isArray(body.keys) ? body.keys : [];
  const imported = new Map<string, KeyObject>();

  for (const entry of keys) {
    if (typeof entry !== "object" || entry === null) {
      continue;
    }

    const jwk = entry as Record<string, unknown>;

    if (
      jwk.kty !== "RSA" ||
      typeof jwk.kid !== "string" ||
      typeof jwk.n !== "string" ||
      typeof jwk.e !== "string" ||
      (jwk.use !== undefined && jwk.use !== "sig") ||
      (jwk.alg !== undefined && jwk.alg !== "RS256")
    ) {
      continue;
    }

    try {
      const key = createPublicKey({
        key: { kty: "RSA", n: jwk.n, e: jwk.e },
        format: "jwk",
      });

      if ((key.asymmetricKeyDetails?.modulusLength ?? 0) >= MIN_RSA_BITS) {
        imported.set(jwk.kid, key);
      }
    } catch {
      // An unusable key is skipped; a token signed with it fails as unknown kid.
    }
  }

  return imported;
}

export function createGoogleProvider({
  credentials,
  http,
  clock = () => new Date(),
}: GoogleProviderOptions): GoogleProvider {
  let jwks: { keys: Map<string, KeyObject>; expiresAt: number; fetchedAt: number } | undefined;

  async function fetchJwks(now: number): Promise<void> {
    const response = await http({ label: "google-jwks", method: "GET", url: GOOGLE_JWKS_URL });

    if (response.status !== 200) {
      throw failForStatus(response.status, "jwks_status");
    }

    jwks = {
      keys: importJwks(response.text),
      expiresAt: now + maxAgeMs(response.cacheControl),
      fetchedAt: now,
    };
  }

  /** The key for kid: cached, else one refetch (rate-limited). */
  async function keyFor(kid: string): Promise<KeyObject> {
    const now = clock().getTime();

    if (jwks === undefined || now >= jwks.expiresAt) {
      await fetchJwks(now);
    }

    let key = jwks?.keys.get(kid);

    if (
      key === undefined &&
      jwks !== undefined &&
      now - jwks.fetchedAt >= JWKS_REFETCH_MIN_INTERVAL_MS
    ) {
      await fetchJwks(now);
      key = jwks?.keys.get(kid);
    }

    if (key === undefined) {
      throw new ProviderError("rejected", "id_token_unknown_kid");
    }

    return key;
  }

  async function verifyIdToken(idToken: string, nonce: string): Promise<VerifiedIdentity> {
    if (idToken.length > ID_TOKEN_MAX_LENGTH) {
      throw new ProviderError("rejected", "id_token_malformed");
    }

    const parts = idToken.split(".");

    if (parts.length !== 3) {
      throw new ProviderError("rejected", "id_token_malformed");
    }

    const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
    const header = decodeSegment(headerPart);

    // RS256 only: "none", HS256 and every other algorithm are refused before
    // any key is looked at.
    if (header.alg !== "RS256") {
      throw new ProviderError("rejected", "id_token_alg");
    }

    if (typeof header.kid !== "string" || header.kid === "" || header.kid.length > 200) {
      throw new ProviderError("rejected", "id_token_unknown_kid");
    }

    if (!/^[A-Za-z0-9_-]+$/.test(signaturePart)) {
      throw new ProviderError("rejected", "id_token_signature");
    }

    const key = await keyFor(header.kid);
    const signatureValid = verifySignature(
      "sha256",
      Buffer.from(`${headerPart}.${payloadPart}`, "ascii"),
      key,
      Buffer.from(signaturePart, "base64url"),
    );

    if (!signatureValid) {
      throw new ProviderError("rejected", "id_token_signature");
    }

    const claims = decodeSegment(payloadPart);
    const now = Math.floor(clock().getTime() / 1000);

    if (typeof claims.iss !== "string" || !GOOGLE_ISSUERS.includes(claims.iss)) {
      throw new ProviderError("rejected", "id_token_iss");
    }

    if (claims.aud !== credentials.clientId) {
      throw new ProviderError("rejected", "id_token_aud");
    }

    if (claims.azp !== undefined && claims.azp !== credentials.clientId) {
      throw new ProviderError("rejected", "id_token_azp");
    }

    if (typeof claims.exp !== "number" || now > claims.exp + ID_TOKEN_SKEW_SECONDS) {
      throw new ProviderError("rejected", "id_token_expired");
    }

    if (typeof claims.iat !== "number" || claims.iat > now + ID_TOKEN_SKEW_SECONDS) {
      throw new ProviderError("rejected", "id_token_iat");
    }

    if (typeof claims.nonce !== "string" || claims.nonce !== nonce) {
      throw new ProviderError("rejected", "id_token_nonce");
    }

    if (typeof claims.sub !== "string" || !/^[\x21-\x7e]{1,255}$/.test(claims.sub)) {
      throw new ProviderError("rejected", "id_token_sub");
    }

    if (claims.email_verified !== true && claims.email_verified !== "true") {
      throw new ProviderError("rejected", "email_not_verified");
    }

    if (
      typeof claims.email !== "string" ||
      claims.email.length > 254 ||
      !claims.email.includes("@")
    ) {
      throw new ProviderError("rejected", "id_token_email");
    }

    const email = claims.email.toLowerCase();

    return {
      provider: "google",
      providerUserId: claims.sub,
      email,
      emailVerified: true,
      displayName: email,
    };
  }

  return {
    authorizeUrl({ redirectUri, state, nonce, codeChallenge }) {
      const url = new URL(GOOGLE_AUTHORIZE_URL);
      url.search = new URLSearchParams({
        client_id: credentials.clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: GOOGLE_SCOPE,
        state,
        nonce,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
      }).toString();

      return url.href;
    },

    async signIn(code, codeVerifier, redirectUri, nonce) {
      const response = await http({
        label: "google-token",
        method: "POST",
        url: GOOGLE_TOKEN_URL,
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body: new URLSearchParams({
          code,
          client_id: credentials.clientId,
          client_secret: credentials.clientSecret,
          redirect_uri: redirectUri,
          grant_type: "authorization_code",
          code_verifier: codeVerifier,
        }).toString(),
      });

      if (response.status !== 200) {
        throw failForStatus(response.status, "token_exchange");
      }

      // Only the ID token is read; the access token is never touched.
      const idToken = parseJsonObject(response.text).id_token;

      if (typeof idToken !== "string") {
        throw new ProviderError("rejected", "token_exchange_no_id_token");
      }

      return verifyIdToken(idToken, nonce);
    },
  };
}
