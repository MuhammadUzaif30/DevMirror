import { describe, expect, it } from "vitest";
import { createGitHubProvider, parseGitHubUser, primaryVerifiedEmail } from "../src/auth/github.js";
import {
  FAKE_CODE,
  FAKE_GITHUB_CLIENT_ID,
  FAKE_GITHUB_CLIENT_SECRET,
  FAKE_GITHUB_REFRESH_TOKEN,
  FAKE_GITHUB_USER_TOKEN,
  SECRET_CANARIES,
  createFakeProviders,
} from "./auth-provider-fakes.js";
import { createFakeClock } from "./auth-test-helpers.js";

const REDIRECT_URI = "http://localhost:5173/api/v1/auth/github/callback";
const VERIFIER = "fake-verifier-0123456789abcdefghijklmnopqrstuvw";
const REVOKE_URL = `https://api.github.com/applications/${FAKE_GITHUB_CLIENT_ID}/token`;
const BASIC = `Basic ${Buffer.from(`${FAKE_GITHUB_CLIENT_ID}:${FAKE_GITHUB_CLIENT_SECRET}`).toString("base64")}`;

function setup() {
  const fakes = createFakeProviders(createFakeClock().now);
  const github = createGitHubProvider({
    credentials: { clientId: FAKE_GITHUB_CLIENT_ID, clientSecret: FAKE_GITHUB_CLIENT_SECRET },
    http: fakes.http,
  });

  return { fakes, github, signIn: () => github.signIn(FAKE_CODE, VERIFIER, REDIRECT_URI) };
}

/**
 * A fake opaque token of exactly `length` characters, built at run time (no
 * literal of a real token shape in the source or the image).
 */
function opaqueToken(length: number): string {
  const unit = "FakeOpaque.Token-0123456789~";

  return unit.repeat(Math.ceil(length / unit.length)).slice(0, length);
}

function revokeCalls(fakes: ReturnType<typeof createFakeProviders>) {
  return fakes.calls.filter((call) => call.url === REVOKE_URL);
}

describe("GitHub sign-in: authorize URL", () => {
  it("uses S256 PKCE and state, no scope, and no secret", () => {
    const { github } = setup();
    const url = new URL(
      github.authorizeUrl({
        redirectUri: REDIRECT_URI,
        state: "s".repeat(43),
        codeChallenge: "c".repeat(43),
      }),
    );

    expect(url.origin + url.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: FAKE_GITHUB_CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      state: "s".repeat(43),
      code_challenge: "c".repeat(43),
      code_challenge_method: "S256",
      allow_signup: "false",
    });
    expect(url.searchParams.has("scope")).toBe(false);
  });
});

describe("GitHub sign-in: exchange, user, emails and revoke", () => {
  it("signs in by numeric ID with the primary verified email, then revokes (positive control)", async () => {
    const { signIn, fakes } = setup();

    await expect(signIn()).resolves.toEqual({
      provider: "github",
      providerUserId: "12345678",
      email: "owner@example.test",
      emailVerified: true,
      displayName: "Fake Owner",
    });

    expect(fakes.calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "POST https://github.com/login/oauth/access_token",
      "GET https://api.github.com/user",
      "GET https://api.github.com/user/emails",
      `DELETE ${REVOKE_URL}`,
    ]);

    const exchange = fakes.calls[0]!;
    expect(exchange.headers.accept).toBe("application/json");
    expect(exchange.url).not.toContain(FAKE_GITHUB_CLIENT_SECRET);
    expect(Object.fromEntries(new URLSearchParams(exchange.body))).toEqual({
      client_id: FAKE_GITHUB_CLIENT_ID,
      client_secret: FAKE_GITHUB_CLIENT_SECRET,
      code: FAKE_CODE,
      redirect_uri: REDIRECT_URI,
      code_verifier: VERIFIER,
    });

    for (const call of fakes.calls.slice(1, 3)) {
      expect(call.headers.authorization).toBe(`Bearer ${FAKE_GITHUB_USER_TOKEN}`);
    }

    const [revoke] = revokeCalls(fakes);
    expect(revoke?.headers.authorization).toBe(BASIC);
    expect(JSON.parse(revoke?.body ?? "{}")).toEqual({ access_token: FAKE_GITHUB_USER_TOKEN });
    // The refresh token is never sent anywhere.
    expect(
      fakes.calls.some((call) => JSON.stringify(call).includes(FAKE_GITHUB_REFRESH_TOKEN)),
    ).toBe(false);
  });

  it("refuses a token exchange error answer (HTTP 200 with error) and calls nothing else", async () => {
    const { signIn, fakes } = setup();
    fakes.state.githubToken = {
      status: 200,
      body: '{"error":"bad_verification_code","error_description":"The code passed is incorrect or expired."}',
    };

    await expect(signIn()).rejects.toMatchObject({ kind: "rejected", reason: "token_exchange" });
    expect(fakes.calls).toHaveLength(1);
    expect(revokeCalls(fakes)).toHaveLength(0);
  });

  it("accepts an opaque 600-character token and revokes it", async () => {
    const { signIn, fakes } = setup();
    const token = opaqueToken(600);
    fakes.state.githubToken = { status: 200, body: JSON.stringify({ access_token: token }) };

    await expect(signIn()).resolves.toMatchObject({ providerUserId: "12345678" });
    expect(fakes.calls[1]?.headers.authorization).toBe(`Bearer ${token}`);
    expect(revokeCalls(fakes).map((call) => JSON.parse(call.body ?? "{}"))).toEqual([
      { access_token: token },
    ]);
  });

  it.each([
    ["4097 characters", () => opaqueToken(4097)],
    ["a space", () => `${opaqueToken(20)} ${opaqueToken(20)}`],
    ["19 characters", () => opaqueToken(19)],
    ["8192 characters", () => opaqueToken(8192)],
  ])("refuses a token of %s but revokes it first, calling nothing else", async (_name, make) => {
    const { signIn, fakes } = setup();
    const token = make();
    fakes.state.githubToken = { status: 200, body: JSON.stringify({ access_token: token }) };

    await expect(signIn()).rejects.toMatchObject({ kind: "rejected", reason: "token_exchange" });
    expect(fakes.calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "POST https://github.com/login/oauth/access_token",
      `DELETE ${REVOKE_URL}`,
    ]);
    expect(JSON.parse(revokeCalls(fakes)[0]?.body ?? "{}")).toEqual({ access_token: token });
  });

  it.each([
    ["an empty token", ""],
    ["a token over 8192 characters", "x".repeat(8193)],
    ["a non-string token", 12345],
  ])("refuses %s without a revoke call", async (_name, value) => {
    const { signIn, fakes } = setup();
    fakes.state.githubToken = { status: 200, body: JSON.stringify({ access_token: value }) };

    await expect(signIn()).rejects.toMatchObject({ kind: "rejected", reason: "token_exchange" });
    expect(fakes.calls).toHaveLength(1);
  });

  it("logs only the status when revoking a refused token", async () => {
    const { signIn, fakes } = setup();
    const token = opaqueToken(4097);
    fakes.state.githubToken = { status: 200, body: JSON.stringify({ access_token: token }) };

    await expect(signIn()).rejects.toMatchObject({ reason: "token_exchange" });
    expect(fakes.logLines).toContain(
      "DevMirror API: auth provider call github-revoke answered 204.",
    );

    for (const line of fakes.logLines) {
      expect(line).toMatch(/^DevMirror API: auth provider call github-[a-z]+ answered \d{3}\.$/);
      expect(line).not.toContain(token.slice(0, 20));
    }
  });

  it("still refuses the token when its revoke fails", async () => {
    const { signIn, fakes } = setup();
    fakes.state.githubToken = {
      status: 200,
      body: JSON.stringify({ access_token: opaqueToken(4097) }),
    };
    fakes.state.revokeStatus = 500;

    await expect(signIn()).rejects.toMatchObject({ kind: "rejected", reason: "token_exchange" });
    expect(revokeCalls(fakes)).toHaveLength(1);
  });

  it("maps a 5xx exchange to unavailable", async () => {
    const { signIn, fakes } = setup();
    fakes.state.githubToken = { status: 502, body: "" };

    await expect(signIn()).rejects.toMatchObject({ kind: "unavailable" });
  });

  it.each([
    ["GET /user 401", { githubUserStatus: 401 }, "github_user"],
    ["GET /user 500", { githubUserStatus: 500 }, "github_user"],
    ["a non-numeric id", { githubUserBody: '{"id":"12345678","login":"x"}' }, "github_user_id"],
    ["an invalid login", { githubUserBody: '{"id":1,"login":"bad login"}' }, "github_user_login"],
    ["invalid JSON", { githubUserBody: "{" }, "invalid_json"],
  ])("still revokes the token after %s", async (_name, overrides, expected) => {
    const { signIn, fakes } = setup();
    Object.assign(fakes.state, overrides);

    await expect(signIn()).rejects.toMatchObject({ reason: expected });
    expect(revokeCalls(fakes)).toHaveLength(1);
  });

  it("still succeeds without email when /user/emails is refused, and revokes", async () => {
    const { signIn, fakes } = setup();
    fakes.state.githubEmailsStatus = 403;

    await expect(signIn()).resolves.toMatchObject({ email: undefined, emailVerified: false });
    expect(revokeCalls(fakes)).toHaveLength(1);
  });

  it("does not fail the sign-in when the revoke itself fails, and logs its status", async () => {
    const { signIn, fakes } = setup();
    fakes.state.revokeStatus = 422;

    await expect(signIn()).resolves.toMatchObject({ providerUserId: "12345678" });
    expect(fakes.logLines).toContain(
      "DevMirror API: auth provider call github-revoke answered 422.",
    );
  });

  it("logs the revoke status 204 and never a code, token or secret", async () => {
    const { signIn, fakes } = setup();
    await signIn();
    fakes.state.githubUserStatus = 401;
    await signIn().catch(() => undefined);

    expect(fakes.logLines).toContain(
      "DevMirror API: auth provider call github-revoke answered 204.",
    );

    for (const line of fakes.logLines) {
      expect(line).toMatch(/^DevMirror API: auth provider call github-[a-z]+ answered \d{3}\.$/);

      for (const canary of SECRET_CANARIES) {
        expect(line).not.toContain(canary);
      }
    }
  });
});

describe("GitHub user parsing", () => {
  it("keeps an ID above 2^53 exactly (no Number precision loss)", () => {
    expect(parseGitHubUser('{"id": 9007199254740993, "login": "big"}').id).toBe("9007199254740993");
    expect(parseGitHubUser('{"id": 9007199254740992, "login": "big"}').id).toBe("9007199254740992");
  });

  it("refuses non-canonical or out-of-form IDs", () => {
    for (const id of ["0", "-1", "1.5", "1e3", "012", "123456789012345678901"]) {
      expect(() => parseGitHubUser(`{"id": ${id}, "login": "x"}`)).toThrow();
    }
  });

  it("takes only the primary AND verified email, lowercased", () => {
    expect(
      primaryVerifiedEmail(
        JSON.stringify([
          { email: "second@example.test", primary: false, verified: true },
          { email: "Main@Example.test", primary: true, verified: true },
        ]),
      ),
    ).toBe("main@example.test");
    expect(
      primaryVerifiedEmail(
        JSON.stringify([{ email: "main@example.test", primary: true, verified: false }]),
      ),
    ).toBeUndefined();
    expect(primaryVerifiedEmail("not json")).toBeUndefined();
  });
});
