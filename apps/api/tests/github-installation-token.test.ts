import { verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { GitHubError } from "../src/github/errors.js";
import { createGitHubHttp } from "../src/github/http.js";
import {
  INSTALLATION_TOKEN_PERMISSIONS,
  INSTALLATION_TOKEN_REFRESH_MARGIN_MS,
  createInstallationTokenProvider,
} from "../src/github/installation-token.js";
import {
  type RecordedCall,
  jsonResponse,
  recordingFetch,
  rejectionOf,
  throwawayRsaKeyPair,
} from "./github-test-helpers.js";

const { privateKey, publicKey } = throwawayRsaKeyPair();
const T0 = Date.UTC(2026, 11, 13, 12, 0, 0);
const EXPIRES_AT_MS = T0 + 60 * 60 * 1000;

function tokenAnswer(token: string, overrides: Record<string, unknown> = {}) {
  return jsonResponse(201, {
    token,
    expires_at: new Date(EXPIRES_AT_MS).toISOString(),
    permissions: { contents: "read", metadata: "read" },
    repository_selection: "selected",
    ...overrides,
  });
}

function setup(handler: (call: RecordedCall, index: number) => Response | Promise<Response>) {
  let now = T0;
  const { fetch, calls } = recordingFetch(handler);
  const provider = createInstallationTokenProvider({
    http: createGitHubHttp({ fetch, now: () => now }),
    appId: 4242,
    installationId: 98765,
    privateKey,
    now: () => now,
  });

  return {
    provider,
    calls,
    setNow(value: number) {
      now = value;
    },
  };
}

const token = (n: number) => `ghs_testOnlyInstallationToken${n}xxxxxxxx`;

describe("createInstallationTokenProvider", () => {
  it("mints with an app JWT, asking only for contents:read and metadata:read", async () => {
    const { provider, calls } = setup(() => tokenAnswer(token(1)));

    expect(await provider.getToken()).toBe(token(1));
    expect(calls).toHaveLength(1);

    const call = calls[0] as RecordedCall;
    expect(call.url).toBe("https://api.github.com/app/installations/98765/access_tokens");
    expect(call.init.method).toBe("POST");
    expect(call.init.redirect).toBe("manual");
    expect(INSTALLATION_TOKEN_PERMISSIONS).toEqual({ contents: "read", metadata: "read" });
    expect(JSON.parse(call.body ?? "")).toEqual({
      permissions: { contents: "read", metadata: "read" },
    });

    const jwt = /^Bearer (.+)$/.exec(call.headers.Authorization ?? "")?.[1] ?? "";
    const [header, payload, signature] = jwt.split(".") as [string, string, string];
    expect(
      verify(
        "sha256",
        Buffer.from(header + "." + payload),
        publicKey,
        Buffer.from(signature, "base64url"),
      ),
    ).toBe(true);
    expect(JSON.parse(Buffer.from(payload, "base64url").toString())).toEqual({
      iat: T0 / 1000 - 60,
      exp: T0 / 1000 + 540,
      iss: 4242,
    });
  });

  it("reuses the cached token until 5 minutes before expiry, then mints a new one", async () => {
    const { provider, calls, setNow } = setup((_call, index) => tokenAnswer(token(index + 1)));
    const refreshAt = EXPIRES_AT_MS - INSTALLATION_TOKEN_REFRESH_MARGIN_MS;

    expect(INSTALLATION_TOKEN_REFRESH_MARGIN_MS).toBe(300_000);
    expect(await provider.getToken()).toBe(token(1));

    setNow(refreshAt - 1);
    expect(await provider.getToken()).toBe(token(1));
    expect(calls).toHaveLength(1);

    setNow(refreshAt);
    expect(await provider.getToken()).toBe(token(2));
    expect(calls).toHaveLength(2);
  });

  it("shares one in-flight mint between concurrent callers", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { provider, calls } = setup(async (_call, index) => {
      await gate;
      return tokenAnswer(token(index + 1));
    });

    const pending = [provider.getToken(), provider.getToken(), provider.getToken()];
    // Let the first call reach fetch before releasing it.
    await new Promise((resolve) => setImmediate(resolve));
    expect(calls).toHaveLength(1);
    release();

    expect(await Promise.all(pending)).toEqual([token(1), token(1), token(1)]);
    expect(calls).toHaveLength(1);
  });

  it("does not cache a failed mint: the next call tries again", async () => {
    const { provider, calls } = setup((_call, index) =>
      index === 0 ? jsonResponse(500, {}) : tokenAnswer(token(2)),
    );

    const error = await rejectionOf(provider.getToken());
    expect(error).toBeInstanceOf(GitHubError);
    expect((error as GitHubError).code).toBe("HTTP_ERROR");

    expect(await provider.getToken()).toBe(token(2));
    expect(calls).toHaveLength(2);
  });

  const unusable: [string, Record<string, unknown>, number?][] = [
    ["a missing token", { token: undefined }],
    ["a short token", { token: "ghs_short" }],
    ["a token with a space", { token: "ghs_test only token value 0123" }],
    ["a missing expiry", { expires_at: undefined }],
    ["an expiry in the past", { expires_at: new Date(T0 - 1000).toISOString() }],
    ["a status other than 201", {}, 200],
  ];

  it.each(unusable)("refuses %s", async (_name, overrides, status) => {
    const { provider } = setup(() => {
      const answer = tokenAnswer(token(1), overrides);
      return status ? new Response(answer.body, { status }) : answer;
    });
    const error = await rejectionOf(provider.getToken());

    expect(error).toBeInstanceOf(GitHubError);
    expect((error as Error).message).toBe(
      "GitHub's installation token response was not usable (status, token or expiry).",
    );
  });

  it.each([
    ["an extra permission", { contents: "read", metadata: "read", issues: "write" }],
    ["write access", { contents: "write", metadata: "read" }],
    ["a missing permission", { contents: "read" }],
    ["no permissions object", null],
  ])("refuses a token granted %s and does not cache it", async (_name, permissions) => {
    const { provider, calls } = setup(() => tokenAnswer(token(1), { permissions }));
    const message =
      "GitHub granted permissions other than exactly contents:read and metadata:read; the token is not used.";

    expect(((await rejectionOf(provider.getToken())) as Error).message).toBe(message);
    expect(((await rejectionOf(provider.getToken())) as Error).message).toBe(message);
    expect(calls).toHaveLength(2);
  });
});
