import { verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { GitHubError } from "../src/github/errors.js";
import { createGitHubHttp } from "../src/github/http.js";
import { redactSecrets } from "../src/github/redact.js";
import {
  INSTALLATION_TOKEN_PERMISSIONS,
  MINT_401_HINT,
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

  // Every mint failure starts with this, names the failed check, and must
  // survive redactSecrets unchanged (the CLI redacts what it prints).
  const PREFIX = "Could not mint the installation access token. Failed check: ";
  const FAKE_TOKEN = token(7);

  async function mintFailureOf(handler: Parameters<typeof setup>[0]) {
    const { provider, calls } = setup(handler);
    const error = await rejectionOf(provider.getToken());
    expect(error).toBeInstanceOf(GitHubError);
    const jwt = /^Bearer (.+)$/.exec(calls[0]?.headers.Authorization ?? "")?.[1] ?? "";
    expect(jwt.split(".")).toHaveLength(3);
    const message = (error as GitHubError).message;
    // Our own text survives redaction, and nothing secret is in it.
    expect(redactSecrets(message)).toBe(message);
    for (const secret of [FAKE_TOKEN, jwt, "Bearer", "BEGIN", "PRIVATE KEY"]) {
      expect(message).not.toContain(secret);
    }
    return { error: error as GitHubError, message, calls };
  }

  it.each([
    [
      401,
      "Bad credentials",
      `${PREFIX}status. GitHub answered HTTP 401 with the message "Bad credentials". ${MINT_401_HINT}`,
    ],
    [404, "Not Found", `${PREFIX}status. GitHub answered HTTP 404 with the message "Not Found".`],
    [
      422,
      "The permissions requested are not granted to this installation.",
      `${PREFIX}status. GitHub answered HTTP 422 with the message "The permissions requested are not granted to this installation.".`,
    ],
  ])("names HTTP %i and GitHub's message", async (status, githubMessage, expected) => {
    const { error, message } = await mintFailureOf(() =>
      jsonResponse(status, {
        message: githubMessage,
        documentation_url: "https://docs.github.com/x",
      }),
    );

    expect(message).toBe(expected);
    expect(message).toContain(`HTTP ${status}`);
    expect(message).toContain(githubMessage);
    expect(message).not.toContain("docs.github.com");
    expect(error.code).toBe("HTTP_ERROR");
    expect(error.status).toBe(status);
    expect(error.githubMessage).toBe(githubMessage);
  });

  it("passes GitHub's message through the existing redactor (which eats the word after 'token')", async () => {
    const { message } = await mintFailureOf(() =>
      jsonResponse(401, { message: "A JSON web token could not be decoded" }),
    );
    expect(message).toBe(
      `${PREFIX}status. GitHub answered HTTP 401 with the message "A JSON web token [REDACTED] not be decoded". ${MINT_401_HINT}`,
    );
  });

  it("adds the 401 hint only to 401", async () => {
    const { message } = await mintFailureOf(() => jsonResponse(403, { message: "Forbidden" }));
    expect(message).toBe(`${PREFIX}status. GitHub answered HTTP 403 with the message "Forbidden".`);
  });

  it("strips control characters, redacts and caps GitHub's message at 200 characters", async () => {
    const { message, error } = await mintFailureOf(() =>
      jsonResponse(422, {
        message: `bad\u0000\u001b[31m token ${FAKE_TOKEN} ` + "x".repeat(400),
      }),
    );

    // eslint-disable-next-line no-control-regex
    expect(message).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
    expect(error.githubMessage).toMatch(/^bad\[31m token \[REDACTED\] x+$/);
    expect(error.githubMessage).toHaveLength(200);
  });

  it("says when GitHub's error body has no usable message, and never echoes the body", async () => {
    const { message } = await mintFailureOf(() =>
      jsonResponse(500, { error: `leak ${FAKE_TOKEN}`, message: { nested: "no" } }),
    );
    expect(message).toBe(`${PREFIX}status. GitHub answered HTTP 500 without a message.`);
  });

  // 2xx answers: nothing from the body may appear, except permission names and levels.
  const LEAKY = "secret-looking-value-from-a-2xx-body";

  it.each([
    [
      "a status other than 201",
      () => new Response(JSON.stringify({ token: FAKE_TOKEN, message: LEAKY }), { status: 200 }),
      `${PREFIX}status. GitHub answered HTTP 200, expected 201.`,
    ],
    [
      "a missing token",
      () => tokenAnswer(token(1), { token: undefined, message: LEAKY }),
      `${PREFIX}token-shape. The answer has no usable "token" value (missing, or not 20-255 printable ASCII characters).`,
    ],
    [
      "a bad token shape (a space)",
      () => tokenAnswer(`ghs_test only ${LEAKY}`),
      `${PREFIX}token-shape. The answer has no usable "token" value (missing, or not 20-255 printable ASCII characters).`,
    ],
    [
      "a short token",
      () => tokenAnswer("ghs_short"),
      `${PREFIX}token-shape. The answer has no usable "token" value (missing, or not 20-255 printable ASCII characters).`,
    ],
    [
      "a missing expires_at",
      () => tokenAnswer(FAKE_TOKEN, { expires_at: undefined, message: LEAKY }),
      `${PREFIX}expiry. The answer's expires_at is missing or not a valid date.`,
    ],
    [
      "an invalid expires_at",
      () => tokenAnswer(FAKE_TOKEN, { expires_at: LEAKY }),
      `${PREFIX}expiry. The answer's expires_at is missing or not a valid date.`,
    ],
    [
      "an expires_at in the past",
      () => tokenAnswer(FAKE_TOKEN, { expires_at: new Date(T0 - 1000).toISOString() }),
      `${PREFIX}expiry. The answer's expires_at is not in the future; check the system clock.`,
    ],
  ])("refuses %s, naming the check", async (_name, handler, expected) => {
    const { error, message } = await mintFailureOf(handler);

    expect(message).toBe(expected);
    expect(error.code).toBe("INVALID_RESPONSE");
    expect(message).not.toContain(LEAKY);
  });

  it.each([
    [
      "an extra permission",
      { contents: "read", metadata: "read", issues: "write" },
      "contents:read, issues:write, metadata:read",
    ],
    ["write access", { contents: "write", metadata: "read" }, "contents:write, metadata:read"],
    ["a missing permission", { contents: "read" }, "contents:read"],
    ["no permissions object", null, "no permissions object"],
    ["an empty permissions object", {}, "no permissions"],
    [
      "a level that is not a plain level",
      { contents: LEAKY, metadata: "read" },
      "contents:(unprintable level), metadata:read",
    ],
  ])(
    "refuses a token granted %s, listing names and levels only, and does not cache it",
    async (_name, permissions, listed) => {
      const handler = () => tokenAnswer(FAKE_TOKEN, { permissions, message: LEAKY });
      const { error, message, calls } = await mintFailureOf(handler);
      const expected = `${PREFIX}granted-permissions. GitHub granted ${listed} instead of exactly contents:read and metadata:read; the minted value was discarded.`;

      expect(message).toBe(expected);
      expect(error.code).toBe("INVALID_RESPONSE");
      expect(message).not.toContain(LEAKY);
      expect(calls).toHaveLength(1);
    },
  );

  it("a failed permission check is not cached: the next call mints again", async () => {
    const { provider, calls } = setup(() =>
      tokenAnswer(FAKE_TOKEN, { permissions: { contents: "write", metadata: "read" } }),
    );
    await rejectionOf(provider.getToken());
    await rejectionOf(provider.getToken());
    expect(calls).toHaveLength(2);
  });

  it("keeps the other transport failures' own codes (timeout, network, rate limit)", async () => {
    const { error } = await mintFailureOf(() => {
      throw new TypeError("fetch failed");
    });
    expect(error.code).toBe("NETWORK_ERROR");
    expect(error.message).not.toContain(PREFIX);
  });
});
