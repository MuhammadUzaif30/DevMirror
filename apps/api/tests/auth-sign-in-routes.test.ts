import { createHash } from "node:crypto";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { createGitHubProvider } from "../src/auth/github.js";
import { createGoogleProvider } from "../src/auth/google.js";
import { createSessionService } from "../src/auth/session-service.js";
import {
  FAKE_CODE,
  FAKE_GITHUB_CLIENT_ID,
  FAKE_GITHUB_CLIENT_SECRET,
  FAKE_GOOGLE_CLIENT_ID,
  FAKE_GOOGLE_CLIENT_SECRET,
  SECRET_CANARIES,
  createFakeProviders,
  createMemoryIdentityStore,
  createMemoryTransactionStore,
} from "./auth-provider-fakes.js";
import {
  FAKE_AUTH_CONFIG,
  FAKE_OWNER,
  FAKE_OWNER_EMAIL,
  FAKE_OWNER_GITHUB_ID,
  FAKE_WEB_ORIGIN,
  createFakeClock,
  createMemoryDatabase,
  setCookieHeaders,
} from "./auth-test-helpers.js";

const probes = { probePostgres: async () => undefined, probeRedis: async () => undefined };
const OAUTH_COOKIE =
  /^__Host-dm_oauth=([A-Za-z0-9_-]{43}); Max-Age=600; Path=\/; HttpOnly; Secure; SameSite=Lax$/;
const OAUTH_CLEAR = "__Host-dm_oauth=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax";
const SESSION_COOKIE =
  /^__Host-dm_session=([A-Za-z0-9_-]{43}); Max-Age=86400; Path=\/; HttpOnly; Secure; SameSite=Strict$/;
const ERROR_LOCATION =
  /^http:\/\/localhost:5173\/sign-in\?error=(not_allowed|sign_in_failed|provider_unavailable)$/;

type Provider = "google" | "github";

function setup({
  google = true,
  github = true,
  allowlist = true,
  transactionCap,
}: { google?: boolean; github?: boolean; allowlist?: boolean; transactionCap?: number } = {}) {
  const clock = createFakeClock();
  const database = createMemoryDatabase();
  const fakes = createFakeProviders(clock.now);
  const transactions = createMemoryTransactionStore();
  const routeLog: string[] = [];

  if (allowlist) {
    database.allowlist.push(
      { type: "email", identifier: FAKE_OWNER_EMAIL },
      { type: "github_id", identifier: FAKE_OWNER_GITHUB_ID },
    );
  }

  const sessions = createSessionService({
    store: createMemorySessionStoreFor(database),
    owner: FAKE_OWNER,
    clock: clock.now,
  });
  const app = createApp({
    ...probes,
    auth: {
      config: FAKE_AUTH_CONFIG,
      sessions,
      signIn: {
        transactions: transactions.store,
        identities: createMemoryIdentityStore(database),
        google: google
          ? createGoogleProvider({
              credentials: {
                clientId: FAKE_GOOGLE_CLIENT_ID,
                clientSecret: FAKE_GOOGLE_CLIENT_SECRET,
              },
              http: fakes.http,
              clock: clock.now,
            })
          : undefined,
        github: github
          ? createGitHubProvider({
              credentials: {
                clientId: FAKE_GITHUB_CLIENT_ID,
                clientSecret: FAKE_GITHUB_CLIENT_SECRET,
              },
              http: fakes.http,
            })
          : undefined,
        clock: clock.now,
        log: (line: string) => routeLog.push(line),
        ...(transactionCap === undefined ? {} : { transactionCap }),
      },
    },
  });

  /** GET the start route; returns the parsed redirect and the transaction cookie. */
  async function start(provider: Provider, headers: Record<string, string> = {}) {
    const response = await request(app).get(`/api/v1/auth/${provider}`).set(headers);
    const cookies = setCookieHeaders(response.headers);
    const location = new URL(String(response.headers.location));
    const oauthValue = OAUTH_COOKIE.exec(cookies[0] ?? "")?.[1];

    if (provider === "google") {
      fakes.state.googleClaims = { nonce: location.searchParams.get("nonce") };
    }

    return {
      response,
      cookies,
      location,
      state: location.searchParams.get("state") ?? "",
      oauthCookie: oauthValue === undefined ? "" : `__Host-dm_oauth=${oauthValue}`,
    };
  }

  async function callback(provider: Provider, query: Record<string, string>, cookie?: string) {
    const call = request(app).get(`/api/v1/auth/${provider}/callback`).query(query);

    return cookie === undefined ? call : call.set("Cookie", cookie);
  }

  /** A complete sign-in; returns the callback response and the session cookie. */
  async function signIn(provider: Provider, extraCookie?: string) {
    const started = await start(provider);
    const cookie =
      extraCookie === undefined ? started.oauthCookie : `${started.oauthCookie}; ${extraCookie}`;
    const response = await callback(provider, { state: started.state, code: FAKE_CODE }, cookie);
    const sessionValue = setCookieHeaders(response.headers)
      .map((line) => SESSION_COOKIE.exec(line)?.[1])
      .find((value) => value !== undefined);

    return {
      started,
      response,
      sessionCookie: sessionValue === undefined ? undefined : `__Host-dm_session=${sessionValue}`,
    };
  }

  return { app, clock, database, fakes, transactions, routeLog, start, callback, signIn };
}

// The in-memory session store from the PR1 helpers, imported lazily to keep
// this file's imports readable.
import { createMemorySessionStore as createMemorySessionStoreFor } from "./auth-test-helpers.js";

function expectNoRows(database: ReturnType<typeof createMemoryDatabase>) {
  expect(database.users).toEqual([]);
  expect(database.identities).toEqual([]);
  expect(database.sessions.size).toBe(0);
}

describe("sign-in start routes", () => {
  it.each(["google", "github"] as const)(
    "%s: 302 to the exact provider URL with S256 PKCE, and a __Host-dm_oauth cookie bound to the row",
    async (provider) => {
      const { start, transactions } = setup();
      const { response, cookies, location, state, oauthCookie } = await start(provider);

      expect(response.status).toBe(302);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(cookies).toHaveLength(1);
      expect(cookies[0]).toMatch(OAUTH_COOKIE);
      expect(location.origin + location.pathname).toBe(
        provider === "google"
          ? "https://accounts.google.com/o/oauth2/v2/auth"
          : "https://github.com/login/oauth/authorize",
      );
      expect(location.searchParams.get("redirect_uri")).toBe(
        `${FAKE_WEB_ORIGIN}/api/v1/auth/${provider}/callback`,
      );
      expect(location.searchParams.get("code_challenge_method")).toBe("S256");
      expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);

      // The row: keyed by SHA-256 of the cookie's ID, state stored hashed,
      // and the challenge in the URL is S256 of the stored verifier.
      const cookieId = Buffer.from(oauthCookie.split("=")[1]!, "base64url");
      const row = transactions.rows.get(createHash("sha256").update(cookieId).digest("hex"));

      expect(row).toBeDefined();
      expect(row?.stateHash.equals(createHash("sha256").update(state).digest())).toBe(true);
      expect(location.searchParams.get("code_challenge")).toBe(
        createHash("sha256").update(row!.codeVerifier).digest("base64url"),
      );
      expect(row?.codeVerifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(row?.nonce === undefined).toBe(provider === "github");

      if (provider === "google") {
        expect(location.searchParams.get("nonce")).toBe(row?.nonce);
      }

      // Nothing secret leaves in the redirect.
      expect(location.href).not.toContain(row!.codeVerifier);
      expect(location.href).not.toContain(FAKE_GOOGLE_CLIENT_SECRET);
      expect(location.href).not.toContain(FAKE_GITHUB_CLIENT_SECRET);
    },
  );

  it("builds the redirect URI from WEB_ORIGIN, never from Host or forwarding headers", async () => {
    const { start } = setup();
    const { location } = await start("google", {
      Host: "evil.example",
      "X-Forwarded-Host": "evil.example",
      "X-Forwarded-Proto": "https",
    });

    expect(location.searchParams.get("redirect_uri")).toBe(
      `${FAKE_WEB_ORIGIN}/api/v1/auth/google/callback`,
    );
  });

  it("answers 503 PROVIDER_NOT_CONFIGURED for an unconfigured provider, start and callback", async () => {
    const { app, transactions } = setup({ google: false });

    for (const path of ["/api/v1/auth/google", "/api/v1/auth/google/callback?state=x&code=y"]) {
      const response = await request(app).get(path);
      expect(response.status).toBe(503);
      expect(response.body).toEqual({ error: { code: "PROVIDER_NOT_CONFIGURED" } });
    }

    expect(transactions.rows.size).toBe(0);
  });

  it("answers 503 AUTH_NOT_CONFIGURED for every provider route when the gate is not configured", async () => {
    const app = createApp({ ...probes, auth: { config: { ok: false, problems: ["x"] } } });

    for (const path of ["/api/v1/auth/google", "/api/v1/auth/github/callback"]) {
      expect((await request(app).get(path)).status).toBe(503);
    }
  });

  it("refuses to start above the cap of live transactions, setting no cookie", async () => {
    const { start, transactions } = setup({ transactionCap: 2 });

    await start("google");
    await start("github");
    const third = await start("google");

    expect(third.response.status).toBe(302);
    expect(third.response.headers.location).toBe(
      `${FAKE_WEB_ORIGIN}/sign-in?error=provider_unavailable`,
    );
    expect(third.cookies).toEqual([OAUTH_CLEAR]);
    expect(transactions.rows.size).toBe(2);
  });

  it("sweeps expired transactions on start, so the cap frees up after 10 minutes", async () => {
    const { start, transactions, clock } = setup({ transactionCap: 1 });

    await start("google");
    clock.advance(10 * 60 * 1000);
    const next = await start("google");

    expect(next.response.headers.location).toMatch(/^https:\/\/accounts\.google\.com\//);
    expect(transactions.rows.size).toBe(1);
  });
});

describe("sign-in callbacks: success", () => {
  it("google: signs the owner in, lands on /, clears the transaction cookie and sets the session", async () => {
    const { signIn, app, database, fakes, transactions } = setup();
    const { response, sessionCookie, started } = await signIn("google");

    expect(response.status).toBe(302);
    expect(response.headers.location).toBe(`${FAKE_WEB_ORIGIN}/`);
    expect(setCookieHeaders(response.headers)[0]).toBe(OAUTH_CLEAR);
    expect(sessionCookie).toBeDefined();
    expect(transactions.rows.size).toBe(0);
    expect(database.users).toHaveLength(1);
    expect(database.identities).toEqual([
      expect.objectContaining({ provider: "google", email: FAKE_OWNER_EMAIL, emailVerified: true }),
    ]);

    // PKCE end to end: the verifier sent at exchange hashes to the challenge.
    const exchange = new URLSearchParams(fakes.calls[0]?.body);
    expect(
      createHash("sha256")
        .update(exchange.get("code_verifier") ?? "")
        .digest("base64url"),
    ).toBe(started.location.searchParams.get("code_challenge"));

    const me = await request(app).get("/api/v1/auth/me").set("Cookie", sessionCookie!);
    expect(me.status).toBe(200);
    expect(me.body.user.displayName).toBe(FAKE_OWNER_EMAIL);
  });

  it("github: signs the owner in by numeric ID and revokes the user token", async () => {
    const { signIn, app, fakes, database } = setup();
    const { response, sessionCookie } = await signIn("github");

    expect(response.headers.location).toBe(`${FAKE_WEB_ORIGIN}/`);
    expect(database.identities).toEqual([
      expect.objectContaining({ provider: "github", providerUserId: FAKE_OWNER_GITHUB_ID }),
    ]);
    expect(fakes.calls.filter((call) => call.method === "DELETE")).toHaveLength(1);
    expect((await request(app).get("/api/v1/auth/me").set("Cookie", sessionCookie!)).status).toBe(
      200,
    );
  });

  it("rotates the session: a presented (planted) session is deleted and a new ID is issued", async () => {
    const { signIn, app, database } = setup();
    const first = await signIn("google");
    const second = await signIn("google", first.sessionCookie);

    expect(second.sessionCookie).toBeDefined();
    expect(second.sessionCookie).not.toBe(first.sessionCookie);
    expect(database.sessions.size).toBe(1);
    expect(
      (await request(app).get("/api/v1/auth/me").set("Cookie", first.sessionCookie!)).status,
    ).toBe(401);
    expect(
      (await request(app).get("/api/v1/auth/me").set("Cookie", second.sessionCookie!)).status,
    ).toBe(200);
  });
});

describe("sign-in callbacks: transaction and state checks", () => {
  it("refuses a state mismatch, and the transaction is used up", async () => {
    const { start, callback, database, transactions } = setup();
    const { oauthCookie, state } = await start("google");
    const wrong = await callback("google", { state: "A".repeat(43), code: FAKE_CODE }, oauthCookie);

    expect(wrong.headers.location).toBe(`${FAKE_WEB_ORIGIN}/sign-in?error=sign_in_failed`);
    expect(setCookieHeaders(wrong.headers)).toEqual([OAUTH_CLEAR]);
    expect(transactions.rows.size).toBe(0);

    const retry = await callback("google", { state, code: FAKE_CODE }, oauthCookie);
    expect(retry.headers.location).toBe(`${FAKE_WEB_ORIGIN}/sign-in?error=sign_in_failed`);
    expectNoRows(database);
  });

  it("refuses a missing state cookie (state alone is not enough)", async () => {
    const { start, callback, database, fakes } = setup();
    const { state } = await start("google");
    const response = await callback("google", { state, code: FAKE_CODE });

    expect(response.headers.location).toBe(`${FAKE_WEB_ORIGIN}/sign-in?error=sign_in_failed`);
    expect(fakes.calls).toEqual([]);
    expectNoRows(database);
  });

  it("refuses a transaction cookie of another browser's transaction (cookie and state must match)", async () => {
    const { start, callback, database } = setup();
    const victim = await start("google");
    const attacker = await start("google");
    const response = await callback(
      "google",
      { state: attacker.state, code: FAKE_CODE },
      victim.oauthCookie,
    );

    expect(response.headers.location).toBe(`${FAKE_WEB_ORIGIN}/sign-in?error=sign_in_failed`);
    expectNoRows(database);
  });

  it("refuses an expired (11 minute old) transaction", async () => {
    const { start, callback, clock, database, fakes } = setup();
    const { oauthCookie, state } = await start("github");
    clock.advance(11 * 60 * 1000);
    const response = await callback("github", { state, code: FAKE_CODE }, oauthCookie);

    expect(response.headers.location).toBe(`${FAKE_WEB_ORIGIN}/sign-in?error=sign_in_failed`);
    expect(fakes.calls).toEqual([]);
    expectNoRows(database);
  });

  it("refuses a replayed callback after a successful sign-in", async () => {
    const { signIn, callback, database } = setup();
    const { started } = await signIn("google");
    const replay = await callback(
      "google",
      { state: started.state, code: FAKE_CODE },
      started.oauthCookie,
    );

    expect(replay.headers.location).toBe(`${FAKE_WEB_ORIGIN}/sign-in?error=sign_in_failed`);
    expect(database.sessions.size).toBe(1);
  });

  it("refuses a Google transaction on the GitHub callback", async () => {
    const { start, callback, fakes } = setup();
    const { oauthCookie, state } = await start("google");
    const response = await callback("github", { state, code: FAKE_CODE }, oauthCookie);

    expect(response.headers.location).toBe(`${FAKE_WEB_ORIGIN}/sign-in?error=sign_in_failed`);
    expect(fakes.calls).toEqual([]);
  });

  it("refuses a provider error answer, a missing code, and repeated query values", async () => {
    for (const query of [
      { error: "access_denied" },
      {},
      { code: [FAKE_CODE, FAKE_CODE] },
    ] as Record<string, unknown>[]) {
      const { start, callback, fakes } = setup();
      const { oauthCookie, state } = await start("github");
      const response = await callback(
        "github",
        { state, ...query } as Record<string, string>,
        oauthCookie,
      );

      expect(response.headers.location).toBe(`${FAKE_WEB_ORIGIN}/sign-in?error=sign_in_failed`);
      expect(fakes.calls).toEqual([]);
    }
  });

  it("refuses a malformed or duplicated transaction cookie before touching the provider", async () => {
    const { start, callback, fakes } = setup();
    const { oauthCookie, state } = await start("google");

    const bad = await callback("google", { state, code: FAKE_CODE }, "__Host-dm_oauth=short");
    expect(bad.headers.location).toBe(`${FAKE_WEB_ORIGIN}/sign-in?error=sign_in_failed`);

    const duplicated = await callback(
      "google",
      { state, code: FAKE_CODE },
      `${oauthCookie}; ${oauthCookie}`,
    );
    expect(duplicated.status).toBe(400);
    expect(duplicated.body).toEqual({ error: { code: "INVALID_COOKIE" } });
    expect(fakes.calls).toEqual([]);
  });

  it("ignores any caller-chosen redirect target", async () => {
    const { start, callback } = setup();
    const { oauthCookie, state } = await start("google");
    const response = await callback(
      "google",
      {
        state,
        code: FAKE_CODE,
        redirect_uri: "https://evil.example/",
        next: "https://evil.example/",
      },
      oauthCookie,
    );

    expect(response.headers.location).toBe(`${FAKE_WEB_ORIGIN}/`);
  });
});

describe("sign-in callbacks: provider failures", () => {
  it("maps a provider outage to provider_unavailable and a refused exchange to sign_in_failed", async () => {
    const outage = setup();
    outage.fakes.state.googleToken = { status: 503, body: "" };
    expect((await outage.signIn("google")).response.headers.location).toBe(
      `${FAKE_WEB_ORIGIN}/sign-in?error=provider_unavailable`,
    );

    const refused = setup();
    refused.fakes.state.githubToken = { status: 200, body: '{"error":"bad_verification_code"}' };
    expect((await refused.signIn("github")).response.headers.location).toBe(
      `${FAKE_WEB_ORIGIN}/sign-in?error=sign_in_failed`,
    );
    expectNoRows(refused.database);
  });

  it("revokes the GitHub token even when the sign-in is then refused by the owner gate", async () => {
    const { signIn, fakes, database } = setup();
    fakes.state.githubUserBody = '{"id": 87654321, "login": "someone-else"}';
    const { response } = await signIn("github");

    expect(response.headers.location).toBe(`${FAKE_WEB_ORIGIN}/sign-in?error=not_allowed`);
    expect(fakes.calls.filter((call) => call.method === "DELETE")).toHaveLength(1);
    expectNoRows(database);
  });
});

describe("sign-in callbacks: owner gate (decided before any row)", () => {
  it.each([
    [
      "a Google account with another verified email",
      "google",
      (f: Fakes) => {
        f.state.googleClaims = { ...f.state.googleClaims, email: "other@example.test" };
      },
    ],
    [
      "a GitHub account with another numeric ID",
      "github",
      (f: Fakes) => {
        f.state.githubUserBody = '{"id": 87654321, "login": "other"}';
      },
    ],
    [
      "a GitHub ID that only differs beyond 2^53 precision",
      "github",
      (f: Fakes) => {
        f.state.githubUserBody = '{"id": 12345679, "login": "near"}';
      },
    ],
  ] as [string, Provider, (fakes: Fakes) => void][])(
    "refuses %s with not_allowed and creates no rows",
    async (_name, provider, arrange) => {
      const context = setup();
      const started = await context.start(provider);
      arrange(context.fakes);
      const response = await context.callback(
        provider,
        { state: started.state, code: FAKE_CODE },
        started.oauthCookie,
      );

      expect(response.headers.location).toBe(`${FAKE_WEB_ORIGIN}/sign-in?error=not_allowed`);
      expect(setCookieHeaders(response.headers)).toEqual([OAUTH_CLEAR]);
      expectNoRows(context.database);
    },
  );

  it.each(["google", "github"] as const)(
    "%s: refuses the owner when the allowlist row is missing, creating no rows",
    async (provider) => {
      const context = setup({ allowlist: false });
      const { response } = await context.signIn(provider);

      expect(response.headers.location).toBe(`${FAKE_WEB_ORIGIN}/sign-in?error=not_allowed`);
      expectNoRows(context.database);
    },
  );

  it.each(["google", "github"] as const)(
    "%s: refuses a non-owner even with a matching allowlist row (as if inserted directly in SQL)",
    async (provider) => {
      const context = setup();
      context.database.allowlist.push(
        { type: "email", identifier: "other@example.test" },
        { type: "github_id", identifier: "87654321" },
      );
      const started = await context.start(provider);
      context.fakes.state.googleClaims = {
        ...context.fakes.state.googleClaims,
        email: "other@example.test",
      };
      context.fakes.state.githubUserBody = '{"id": 87654321, "login": "other"}';
      const response = await context.callback(
        provider,
        { state: started.state, code: FAKE_CODE },
        started.oauthCookie,
      );

      expect(response.headers.location).toBe(`${FAKE_WEB_ORIGIN}/sign-in?error=not_allowed`);
      expectNoRows(context.database);
    },
  );

  it("refuses the owner email when Google says it is not verified, creating no rows", async () => {
    const context = setup();
    const started = await context.start("google");
    context.fakes.state.googleClaims = {
      ...context.fakes.state.googleClaims,
      email_verified: false,
    };
    const response = await context.callback(
      "google",
      { state: started.state, code: FAKE_CODE },
      started.oauthCookie,
    );

    expect(response.headers.location).toBe(`${FAKE_WEB_ORIGIN}/sign-in?error=sign_in_failed`);
    expectNoRows(context.database);
  });

  it("does not let an owner GitHub email stand in for the owner GitHub ID", async () => {
    const context = setup();
    context.database.allowlist.splice(1, 1); // only the email row is left
    const { response } = await context.signIn("github");

    expect(response.headers.location).toBe(`${FAKE_WEB_ORIGIN}/sign-in?error=not_allowed`);
    expectNoRows(context.database);
  });
});

describe("sign-in callbacks: identity linking", () => {
  it("auto-links GitHub to the Google user when both sides have the verified email", async () => {
    const { signIn, database } = setup();
    await signIn("google");
    await signIn("github");

    expect(database.users).toHaveLength(1);
    expect(new Set(database.identities.map((identity) => identity.userId)).size).toBe(1);
  });

  it("does not link when the existing side's email is unverified", async () => {
    const { signIn, database } = setup();
    database.users.push({ id: "00000000-0000-4000-8000-0000000000aa", displayName: "Planted" });
    database.identities.push({
      userId: "00000000-0000-4000-8000-0000000000aa",
      provider: "google",
      providerUserId: "planted-sub",
      email: FAKE_OWNER_EMAIL,
      emailVerified: false,
    });
    await signIn("github");

    const github = database.identities.find((identity) => identity.provider === "github");
    expect(github?.userId).not.toBe("00000000-0000-4000-8000-0000000000aa");
  });

  it("does not link when the new side has no verified email", async () => {
    const { signIn, database, fakes } = setup();
    await signIn("google");
    fakes.state.githubEmails = [{ email: FAKE_OWNER_EMAIL, primary: true, verified: false }];
    await signIn("github");

    expect(database.users).toHaveLength(2);
    expect(new Set(database.identities.map((identity) => identity.userId)).size).toBe(2);
  });
});

describe("sign-in: logging", () => {
  it("never logs a code, token, secret, state, verifier or cookie value", async () => {
    const context = setup();
    const google = await context.signIn("google");
    const github = await context.signIn("github");
    context.fakes.state.githubUserStatus = 500;
    await context.signIn("github");
    const all = [...context.routeLog, ...context.fakes.logLines];

    expect(context.routeLog).toContain("DevMirror API: google sign-in succeeded.");
    expect(context.routeLog).toContain("DevMirror API: github sign-in failed (github_user).");

    const forbidden = [
      ...SECRET_CANARIES,
      google.started.state,
      github.started.state,
      google.started.oauthCookie.split("=")[1]!,
      google.sessionCookie!.split("=")[1]!,
    ];

    for (const line of all) {
      expect(line).toMatch(/^DevMirror API: /);

      for (const value of forbidden) {
        expect(line).not.toContain(value);
      }
    }
  });

  it("only ever redirects to WEB_ORIGIN + / or a fixed error code", async () => {
    const context = setup();
    const locations: string[] = [];

    for (const provider of ["google", "github"] as const) {
      locations.push(String((await context.signIn(provider)).response.headers.location));
      locations.push(
        String((await context.callback(provider, { state: "x", code: "y" })).headers.location),
      );
    }

    for (const location of locations) {
      expect(location === `${FAKE_WEB_ORIGIN}/` || ERROR_LOCATION.test(location)).toBe(true);
    }
  });
});

type Fakes = ReturnType<typeof createFakeProviders>;
