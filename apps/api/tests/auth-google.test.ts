import { describe, expect, it } from "vitest";
import { createGoogleProvider } from "../src/auth/google.js";
import { ProviderError } from "../src/auth/http.js";
import {
  FAKE_CODE,
  FAKE_GOOGLE_CLIENT_ID,
  FAKE_GOOGLE_CLIENT_SECRET,
  FAKE_KID,
  SECRET_CANARIES,
  createFakeProviders,
  newSigningKey,
  signIdToken,
} from "./auth-provider-fakes.js";
import { createFakeClock } from "./auth-test-helpers.js";

const REDIRECT_URI = "http://localhost:5173/api/v1/auth/google/callback";
const NONCE = "fake-nonce-value-0123456789abcdefghijklmnopq";
const VERIFIER = "fake-verifier-0123456789abcdefghijklmnopqrstuvw";

function setup() {
  const clock = createFakeClock();
  const fakes = createFakeProviders(clock.now);
  fakes.state.googleClaims = { nonce: NONCE };
  const google = createGoogleProvider({
    credentials: { clientId: FAKE_GOOGLE_CLIENT_ID, clientSecret: FAKE_GOOGLE_CLIENT_SECRET },
    http: fakes.http,
    clock: clock.now,
  });

  return {
    clock,
    fakes,
    google,
    signIn: () => google.signIn(FAKE_CODE, VERIFIER, REDIRECT_URI, NONCE),
  };
}

async function reason(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ProviderError);
    return (error as ProviderError).reason;
  }

  throw new Error("expected the sign-in to fail");
}

describe("Google sign-in: authorize URL", () => {
  it("asks for openid email only, with S256 PKCE, state and nonce, and no offline access", () => {
    const { google } = setup();
    const url = new URL(
      google.authorizeUrl({
        redirectUri: REDIRECT_URI,
        state: "s".repeat(43),
        nonce: NONCE,
        codeChallenge: "c".repeat(43),
      }),
    );

    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: FAKE_GOOGLE_CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      response_type: "code",
      scope: "openid email",
      state: "s".repeat(43),
      nonce: NONCE,
      code_challenge: "c".repeat(43),
      code_challenge_method: "S256",
    });
    expect(url.searchParams.has("access_type")).toBe(false);
    expect(url.href).not.toContain(FAKE_GOOGLE_CLIENT_SECRET);
  });
});

describe("Google sign-in: code exchange and ID token", () => {
  it("accepts a valid token and returns the lowercased verified email (positive control)", async () => {
    const { signIn, fakes } = setup();

    await expect(signIn()).resolves.toEqual({
      provider: "google",
      providerUserId: "google-sub-owner-0001",
      email: "owner@example.test",
      emailVerified: true,
      displayName: "owner@example.test",
    });

    const exchange = fakes.calls[0]!;
    expect(exchange.url).toBe("https://oauth2.googleapis.com/token");
    expect(Object.fromEntries(new URLSearchParams(exchange.body))).toEqual({
      code: FAKE_CODE,
      client_id: FAKE_GOOGLE_CLIENT_ID,
      client_secret: FAKE_GOOGLE_CLIENT_SECRET,
      redirect_uri: REDIRECT_URI,
      grant_type: "authorization_code",
      code_verifier: VERIFIER,
    });
    // The access token is never used: no call after the exchange and JWKS.
    expect(fakes.calls.map((call) => call.url)).toEqual([
      "https://oauth2.googleapis.com/token",
      "https://www.googleapis.com/oauth2/v3/certs",
    ]);
  });

  it.each([
    ["wrong aud", { aud: "999-other.apps.googleusercontent.com" }, "id_token_aud"],
    ["aud as an array", { aud: [FAKE_GOOGLE_CLIENT_ID] }, "id_token_aud"],
    ["wrong iss", { iss: "https://evil.example" }, "id_token_iss"],
    ["wrong azp", { azp: "999-other.apps.googleusercontent.com" }, "id_token_azp"],
    ["nonce mismatch", { nonce: "another-nonce-value" }, "id_token_nonce"],
    ["email_verified false", { email_verified: false }, "email_not_verified"],
    ['email_verified "false"', { email_verified: "false" }, "email_not_verified"],
    ["email_verified missing", { email_verified: undefined }, "email_not_verified"],
    ["no email", { email: undefined }, "id_token_email"],
    ["no sub", { sub: undefined }, "id_token_sub"],
  ])("refuses %s", async (_name, claims, expected) => {
    const { signIn, fakes } = setup();
    fakes.state.googleClaims = { nonce: NONCE, ...claims };

    expect(await reason(signIn())).toBe(expected);
  });

  it('accepts both issuer spellings and email_verified as the string "true"', async () => {
    for (const claims of [{ iss: "accounts.google.com" }, { email_verified: "true" }]) {
      const { signIn, fakes } = setup();
      fakes.state.googleClaims = { nonce: NONCE, ...claims };

      await expect(signIn()).resolves.toMatchObject({ email: "owner@example.test" });
    }
  });

  it("refuses an expired token beyond 60 s skew and accepts one within it", async () => {
    const { signIn, fakes, clock } = setup();
    const now = Math.floor(clock.now().getTime() / 1000);

    fakes.state.googleClaims = { nonce: NONCE, exp: now - 61 };
    expect(await reason(signIn())).toBe("id_token_expired");

    fakes.state.googleClaims = { nonce: NONCE, exp: now - 59 };
    await expect(signIn()).resolves.toMatchObject({ provider: "google" });
  });

  it("refuses an iat more than 60 s in the future and a missing exp", async () => {
    const { signIn, fakes, clock } = setup();
    const now = Math.floor(clock.now().getTime() / 1000);

    fakes.state.googleClaims = { nonce: NONCE, iat: now + 61 };
    expect(await reason(signIn())).toBe("id_token_iat");

    fakes.state.googleClaims = { nonce: NONCE, exp: undefined };
    expect(await reason(signIn())).toBe("id_token_expired");
  });

  it("refuses alg none and HS256 (also when HMAC-keyed with the public key)", async () => {
    const { signIn, fakes, clock } = setup();
    const now = Math.floor(clock.now().getTime() / 1000);
    const claims = {
      iss: "https://accounts.google.com",
      aud: FAKE_GOOGLE_CLIENT_ID,
      sub: "google-sub-owner-0001",
      email: "owner@example.test",
      email_verified: true,
      iat: now,
      exp: now + 3600,
      nonce: NONCE,
    };

    fakes.state.googleIdToken = signIdToken(claims, { key: fakes.signing.privateKey, alg: "none" });
    expect(await reason(signIn())).toBe("id_token_alg");

    fakes.state.googleIdToken = signIdToken(claims, {
      key: fakes.signing.privateKey,
      alg: "HS256",
      hmacSecret: Buffer.from(JSON.stringify(fakes.signing.publicJwk)),
    });
    expect(await reason(signIn())).toBe("id_token_alg");
  });

  it("refuses a bad signature (another key, same kid) and a tampered payload", async () => {
    const { signIn, fakes, clock } = setup();
    const now = Math.floor(clock.now().getTime() / 1000);
    const claims = {
      iss: "https://accounts.google.com",
      aud: FAKE_GOOGLE_CLIENT_ID,
      sub: "google-sub-owner-0001",
      email: "owner@example.test",
      email_verified: true,
      iat: now,
      exp: now + 3600,
      nonce: NONCE,
    };

    fakes.state.googleIdToken = signIdToken(claims, { key: newSigningKey().privateKey });
    expect(await reason(signIn())).toBe("id_token_signature");

    const [header, , signature] = signIdToken(claims, { key: fakes.signing.privateKey }).split(".");
    const tampered = Buffer.from(
      JSON.stringify({ ...claims, email: "other@example.test" }),
    ).toString("base64url");
    fakes.state.googleIdToken = `${header}.${tampered}.${signature}`;
    expect(await reason(signIn())).toBe("id_token_signature");
  });

  it("refetches the JWKS once on an unknown kid, then refuses", async () => {
    const { signIn, fakes, clock } = setup();

    await signIn(); // caches the JWKS
    clock.advance(31_000);
    const now = Math.floor(clock.now().getTime() / 1000);
    fakes.state.googleIdToken = signIdToken(
      {
        iss: "accounts.google.com",
        aud: FAKE_GOOGLE_CLIENT_ID,
        sub: "x",
        email: "a@b.test",
        email_verified: true,
        iat: now,
        exp: now + 60,
        nonce: NONCE,
      },
      { key: fakes.signing.privateKey, kid: "unknown-kid" },
    );

    expect(await reason(signIn())).toBe("id_token_unknown_kid");
    expect(fakes.calls.filter((call) => call.url.endsWith("/certs"))).toHaveLength(2);
  });

  it("picks up a rotated key on that one refetch", async () => {
    const { signIn, fakes, clock } = setup();

    await signIn();
    clock.advance(31_000);
    const rotated = newSigningKey();
    fakes.state.jwks = {
      keys: [{ ...rotated.publicJwk, kid: "rotated-kid", use: "sig", alg: "RS256" }],
    };
    const now = Math.floor(clock.now().getTime() / 1000);
    fakes.state.googleIdToken = signIdToken(
      {
        iss: "accounts.google.com",
        aud: FAKE_GOOGLE_CLIENT_ID,
        sub: "x",
        email: "a@b.test",
        email_verified: true,
        iat: now,
        exp: now + 60,
        nonce: NONCE,
      },
      { key: rotated.privateKey, kid: "rotated-kid" },
    );

    await expect(signIn()).resolves.toMatchObject({ providerUserId: "x" });
  });

  it("caches the JWKS within its TTL and refetches after it", async () => {
    const { signIn, fakes, clock } = setup();
    const jwksCalls = () => fakes.calls.filter((call) => call.url.endsWith("/certs")).length;

    await signIn();
    await signIn();
    expect(jwksCalls()).toBe(1);

    clock.advance(60 * 60 * 1000);
    fakes.state.googleClaims = { nonce: NONCE };
    await signIn();
    expect(jwksCalls()).toBe(2);
  });

  it("refuses a token without kid, and skips weak or non-RSA JWKS keys", async () => {
    const { signIn, fakes } = setup();

    fakes.state.googleIdToken = signIdToken(
      { nonce: NONCE },
      { key: fakes.signing.privateKey, kid: undefined },
    );
    expect(await reason(signIn())).toBe("id_token_unknown_kid");

    const weak = setup();
    weak.fakes.state.jwks = {
      keys: [{ kty: "EC", kid: FAKE_KID, crv: "P-256", x: "AA", y: "AA" }],
    };
    expect(await reason(weak.signIn())).toBe("id_token_unknown_kid");
  });

  it("maps exchange errors: 400 rejected, 5xx unavailable, no id_token rejected", async () => {
    const cases: [number, string, string][] = [
      [400, '{"error":"invalid_grant"}', "rejected"],
      [503, "", "unavailable"],
      [200, `{"access_token":"${"ya29.x"}"}`, "rejected"],
    ];

    for (const [status, body, kind] of cases) {
      const { signIn, fakes } = setup();
      fakes.state.googleToken = { status, body };

      await expect(signIn()).rejects.toMatchObject({ kind });
    }
  });

  it("never logs a code, token or secret; logs only labels and statuses", async () => {
    const { signIn, fakes } = setup();
    fakes.state.googleClaims = { nonce: NONCE };
    await signIn();
    fakes.state.googleClaims = { nonce: "wrong" };
    await signIn().catch(() => undefined);

    expect(fakes.logLines).toEqual([
      "DevMirror API: auth provider call google-token answered 200.",
      "DevMirror API: auth provider call google-jwks answered 200.",
      "DevMirror API: auth provider call google-token answered 200.",
    ]);

    for (const line of fakes.logLines) {
      for (const canary of SECRET_CANARIES) {
        expect(line).not.toContain(canary);
      }
    }
  });
});
