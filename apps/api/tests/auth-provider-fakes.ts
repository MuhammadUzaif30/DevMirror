// Test-only fakes for the sign-in provider tests. Nothing here ships and
// nothing reaches a network: a fake fetch answers for the four provider
// hosts and records every call, behind the REAL auth HTTP client (so the host
// allowlist, redirect refusal and size caps stay in the path). Google ID
// tokens are signed with a throwaway RSA key generated per test run. All
// client IDs, secrets, codes and tokens are obviously fake values, kept
// shorter than the image secret scan's shapes (GOCSPX- 24+, ya29. 20+, gh*_
// exactly 36), because the dev image (COPY . .) contains the tests.
import {
  createHash,
  createSign,
  generateKeyPairSync,
  createHmac,
  type KeyObject,
} from "node:crypto";
import { type AuthFetch, type AuthHttp, createAuthHttp } from "../src/auth/http.js";
import type { IdentityStore, VerifiedIdentity } from "../src/auth/identity.js";
import type {
  ConsumedOAuthTransaction,
  NewOAuthTransaction,
  OAuthTransactionStore,
} from "../src/auth/oauth-transactions.js";
import { OAUTH_TRANSACTION_TTL_MS } from "../src/auth/oauth-transactions.js";
import type { MemoryAuthDatabase } from "./auth-test-helpers.js";

export const FAKE_GOOGLE_CLIENT_ID = "123456789012-fakeclientidfortests.apps.googleusercontent.com";
export const FAKE_GOOGLE_CLIENT_SECRET = "GOCSPX-FakeTestSecret0123";
export const FAKE_GITHUB_CLIENT_ID = "Iv23liFakeClientId0000";
export const FAKE_GITHUB_CLIENT_SECRET = "fakegithubclientsecret0123456789abcdef0123";
export const FAKE_CODE = "fake-authorization-code-4d1c";
export const FAKE_GOOGLE_ACCESS_TOKEN = "ya29.FakeAccessToken0123";
export const FAKE_GITHUB_USER_TOKEN = "ghu_FakeUserToken0123456789";
export const FAKE_GITHUB_REFRESH_TOKEN = "ghr_FakeRefreshToken0123456";
export const FAKE_KID = "fake-kid-1";

/** Every value that must never appear in a log line, error or redirect. */
export const SECRET_CANARIES = [
  FAKE_GOOGLE_CLIENT_SECRET,
  FAKE_GITHUB_CLIENT_SECRET,
  FAKE_CODE,
  FAKE_GOOGLE_ACCESS_TOKEN,
  FAKE_GITHUB_USER_TOKEN,
  FAKE_GITHUB_REFRESH_TOKEN,
];

export interface RecordedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

export interface FakeAnswer {
  status: number;
  body: string;
  headers?: Record<string, string>;
}

function json(status: number, value: unknown, headers: Record<string, string> = {}): FakeAnswer {
  return {
    status,
    body: JSON.stringify(value),
    headers: { "content-type": "application/json", ...headers },
  };
}

export function newSigningKey(): { privateKey: KeyObject; publicJwk: Record<string, unknown> } {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

  return { privateKey, publicJwk: publicKey.export({ format: "jwk" }) as Record<string, unknown> };
}

function b64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

/** Signs a JWT with RS256 (or builds alg none / HS256 forgeries). */
export function signIdToken(
  claims: Record<string, unknown>,
  options: { key: KeyObject; kid?: string | undefined; alg?: string; hmacSecret?: Buffer },
): string {
  const { key, alg = "RS256", hmacSecret } = options;
  // An explicit kid: undefined means "no kid header".
  const kid = "kid" in options ? options.kid : FAKE_KID;
  const header: Record<string, unknown> = { alg, typ: "JWT" };

  if (kid !== undefined) {
    header.kid = kid;
  }

  const input = `${b64url(header)}.${b64url(claims)}`;

  if (alg === "none") {
    return `${input}.`;
  }

  if (alg === "HS256") {
    return `${input}.${createHmac("sha256", hmacSecret ?? Buffer.from("x"))
      .update(input)
      .digest("base64url")}`;
  }

  return `${input}.${createSign("RSA-SHA256").update(input).sign(key).toString("base64url")}`;
}

/**
 * A fake of the four provider hosts. Handlers can be replaced per test; every
 * call is recorded. Nothing here opens a socket.
 */
export function createFakeProviders(clock: () => Date) {
  const signing = newSigningKey();
  const calls: RecordedCall[] = [];
  const logLines: string[] = [];
  const state = {
    jwks: { keys: [{ ...signing.publicJwk, kid: FAKE_KID, use: "sig", alg: "RS256" }] } as {
      keys: Record<string, unknown>[];
    },
    /** Claims of the ID token the next Google token exchange returns. */
    googleClaims: {} as Record<string, unknown>,
    /** Overrides the whole ID token (forgeries). */
    googleIdToken: undefined as string | undefined,
    googleToken: undefined as FakeAnswer | undefined,
    jwksAnswer: undefined as FakeAnswer | undefined,
    githubToken: undefined as FakeAnswer | undefined,
    githubUserBody: '{"id": 12345678, "login": "fake-owner", "name": "Fake Owner"}',
    githubUserStatus: 200,
    githubEmails: [{ email: "Owner@Example.test", primary: true, verified: true }] as unknown[],
    githubEmailsStatus: 200,
    revokeStatus: 204,
  };

  function googleIdToken(): string {
    if (state.googleIdToken !== undefined) {
      return state.googleIdToken;
    }

    const now = Math.floor(clock().getTime() / 1000);

    return signIdToken(
      {
        iss: "https://accounts.google.com",
        aud: FAKE_GOOGLE_CLIENT_ID,
        azp: FAKE_GOOGLE_CLIENT_ID,
        sub: "google-sub-owner-0001",
        email: "Owner@Example.test",
        email_verified: true,
        iat: now,
        exp: now + 3600,
        ...state.googleClaims,
      },
      { key: signing.privateKey },
    );
  }

  function answer(call: RecordedCall): FakeAnswer {
    const { url, method } = call;

    if (url === "https://oauth2.googleapis.com/token" && method === "POST") {
      return (
        state.googleToken ??
        json(200, {
          access_token: FAKE_GOOGLE_ACCESS_TOKEN,
          id_token: googleIdToken(),
          expires_in: 3599,
          scope: "openid https://www.googleapis.com/auth/userinfo.email",
          token_type: "Bearer",
        })
      );
    }

    if (url === "https://www.googleapis.com/oauth2/v3/certs" && method === "GET") {
      return state.jwksAnswer ?? json(200, state.jwks, { "cache-control": "public, max-age=3600" });
    }

    if (url === "https://github.com/login/oauth/access_token" && method === "POST") {
      return (
        state.githubToken ??
        json(200, {
          access_token: FAKE_GITHUB_USER_TOKEN,
          expires_in: 28800,
          refresh_token: FAKE_GITHUB_REFRESH_TOKEN,
          refresh_token_expires_in: 15897600,
          scope: "",
          token_type: "bearer",
        })
      );
    }

    if (url === "https://api.github.com/user" && method === "GET") {
      return {
        status: state.githubUserStatus,
        body: state.githubUserBody,
        headers: { "content-type": "application/json" },
      };
    }

    if (url === "https://api.github.com/user/emails" && method === "GET") {
      return json(state.githubEmailsStatus, state.githubEmails);
    }

    if (
      url === `https://api.github.com/applications/${FAKE_GITHUB_CLIENT_ID}/token` &&
      method === "DELETE"
    ) {
      return { status: state.revokeStatus, body: "" };
    }

    return json(404, { message: "Not Found" });
  }

  const fetch: AuthFetch = async (url, init) => {
    const headers: Record<string, string> = {};

    for (const [name, value] of Object.entries((init.headers ?? {}) as Record<string, string>)) {
      headers[name.toLowerCase()] = value;
    }

    const call: RecordedCall = {
      url,
      method: init.method ?? "GET",
      headers,
      body: typeof init.body === "string" ? init.body : undefined,
    };
    calls.push(call);
    const result = answer(call);

    return new Response(result.status === 204 ? null : result.body, {
      status: result.status,
      headers: result.headers ?? {},
    });
  };

  const http: AuthHttp = createAuthHttp({ fetch, log: (line) => logLines.push(line) });

  return { calls, logLines, state, http, signing, googleIdToken };
}

/** The same rules as the oauth_transactions SQL in oauth-transactions.ts. */
export function createMemoryTransactionStore() {
  const rows = new Map<string, ConsumedOAuthTransaction & { createdAt: Date }>();

  const store: OAuthTransactionStore = {
    async create(transaction: NewOAuthTransaction, cap: number) {
      for (const [key, row] of rows) {
        if (row.expiresAt <= transaction.now) {
          rows.delete(key);
        }
      }

      if ([...rows.values()].filter((row) => row.expiresAt > transaction.now).length >= cap) {
        return false;
      }

      rows.set(transaction.idHash.toString("hex"), {
        stateHash: transaction.stateHash,
        codeVerifier: transaction.codeVerifier,
        nonce: transaction.nonce,
        provider: transaction.provider,
        intent: "sign-in",
        createdAt: transaction.now,
        expiresAt: new Date(transaction.now.getTime() + OAUTH_TRANSACTION_TTL_MS),
      });

      return true;
    },

    async consume(idHash: Buffer) {
      const key = idHash.toString("hex");
      const row = rows.get(key);
      rows.delete(key);

      return row;
    },
  };

  return { store, rows };
}

let nextUserNumber = 100;

/** The same rules as createPostgresIdentityStore in identity.ts. */
export function createMemoryIdentityStore(database: MemoryAuthDatabase): IdentityStore {
  return {
    async allowlistHas(type, identifier) {
      return database.allowlist.some((row) => row.type === type && row.identifier === identifier);
    },

    async upsertIdentity(identity: VerifiedIdentity) {
      const existing = database.identities.find(
        (row) =>
          row.provider === identity.provider && row.providerUserId === identity.providerUserId,
      );

      if (existing !== undefined) {
        existing.emailVerified = identity.emailVerified;

        if (identity.email === undefined) {
          delete existing.email;
        } else {
          existing.email = identity.email;
        }

        return existing.userId;
      }

      let userId: string | undefined;

      if (identity.emailVerified && identity.email !== undefined) {
        const candidates = new Set(
          database.identities
            .filter(
              (row) =>
                row.email === identity.email &&
                row.emailVerified &&
                database.users.some(
                  (user) => user.id === row.userId && user.deletedAt === undefined,
                ),
            )
            .map((row) => row.userId),
        );

        if (candidates.size === 1) {
          userId = [...candidates][0];
        }
      }

      if (userId === undefined) {
        nextUserNumber += 1;
        userId = `00000000-0000-4000-8000-${String(nextUserNumber).padStart(12, "0")}`;
        database.users.push({ id: userId, displayName: identity.displayName });
      }

      database.identities.push({
        userId,
        provider: identity.provider,
        providerUserId: identity.providerUserId,
        ...(identity.email === undefined ? {} : { email: identity.email }),
        emailVerified: identity.emailVerified,
      });

      return userId;
    },
  };
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
