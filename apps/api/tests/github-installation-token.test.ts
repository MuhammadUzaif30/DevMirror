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

// A realistic fake in the legacy shape (ghs_ plus 36 letters and digits, 40
// characters), built at run time so no token-shaped literal sits in the
// source. n (0-9) tells tokens apart.
const token = (n: number) => "ghs" + "_" + ("Qz7" + String(n)).repeat(9);

// A realistic fake in the stateless format GitHub rolled out in October 2026
// (ghs_<app id>_<header>.<payload>.<signature>, base64url segments, about
// 520 characters), built at run time from short pieces.
const APP_ID_DIGITS = "7351862";
const newFormatToken = () =>
  "ghs" +
  "_" +
  APP_ID_DIGITS +
  "_" +
  ["eyJ" + "Ab-9_xY".repeat(10), "Kq3-Zw_".repeat(50), "Rt7_Pm-".repeat(13)].join(".");

/** Every 4-character piece of a value: none may appear in a message. */
function piecesOf(value: string): string[] {
  const pieces: string[] = [];
  for (let i = 0; i + 4 <= value.length; i += 1) pieces.push(value.slice(i, i + 4));
  return pieces;
}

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

  it("accepts a realistic token through the real transport, caches it, and never prints it", async () => {
    const realistic = token(8);
    const body = {
      token: realistic,
      expires_at: new Date(EXPIRES_AT_MS).toISOString(),
      permissions: { contents: "read", metadata: "read" },
      repository_selection: "selected",
    };
    const logs: string[] = [];
    let now = T0;
    const { fetch, calls } = recordingFetch((call, index) => {
      if (call.url.endsWith("/access_tokens")) {
        return new Response(JSON.stringify(body), {
          status: 201,
          headers: { "content-type": "application/json; charset=utf-8" },
        });
      }
      // A later request with the token: GitHub asks for a short wait once,
      // then answers 404 with the token echoed in its message.
      return index === 1
        ? jsonResponse(429, { message: `slow down ${realistic}` }, { "retry-after": "1" })
        : jsonResponse(404, { message: `no access for ${realistic} here` });
    });
    const http = createGitHubHttp({
      fetch,
      now: () => now,
      sleep: async () => undefined,
      log: { warn: (line: string) => logs.push(line) },
    });
    const provider = createInstallationTokenProvider({
      http,
      appId: 4242,
      installationId: 98765,
      privateKey,
      now: () => now,
    });

    expect(await provider.getToken()).toBe(realistic);
    now += 30 * 60 * 1000;
    expect(await provider.getToken()).toBe(realistic);
    expect(calls).toHaveLength(1);

    const error = (await rejectionOf(
      http.request({ method: "GET", path: "/repos/o/r", authorization: `token ${realistic}` }),
    )) as GitHubError;
    expect(error.code).toBe("HTTP_ERROR");
    expect(logs).toHaveLength(1);

    const printed = [error.message, error.githubMessage ?? "", ...logs].join("\n");
    expect(printed).toContain("[REDACTED]");
    for (const piece of piecesOf(realistic)) expect(printed).not.toContain(piece);
  });

  describe("the stateless installation token format (opaque, about 520 characters)", () => {
    const answer = (value: string) =>
      new Response(
        JSON.stringify({
          token: value,
          expires_at: new Date(EXPIRES_AT_MS).toISOString(),
          permissions: { contents: "read", metadata: "read" },
          repository_selection: "selected",
        }),
        { status: 201, headers: { "content-type": "application/json; charset=utf-8" } },
      );

    it("builds a realistic fake: about 520 characters, ghs_<app id>_<3 dotted segments>", () => {
      const value = newFormatToken();
      expect(value.length).toBe(528);
      expect(value.split(".")).toHaveLength(3);
      expect(value.startsWith("ghs" + "_" + APP_ID_DIGITS + "_eyJ")).toBe(true);
    });

    it("is accepted through the real transport and cached for reuse", async () => {
      const value = newFormatToken();
      const { provider, calls, setNow } = setup(() => answer(value));

      expect(await provider.getToken()).toBe(value);
      setNow(T0 + 30 * 60 * 1000);
      expect(await provider.getToken()).toBe(value);
      expect(calls).toHaveLength(1);
    });

    it.each([
      ["19 characters", "a".repeat(19), false],
      ["20 characters", "a".repeat(20), true],
      ["4096 characters", "a".repeat(4096), true],
      ["4097 characters", "a".repeat(4097), false],
      ["a space", "a".repeat(20) + " " + "a".repeat(20), false],
      ["a control character", "a".repeat(20) + "\u0001" + "a".repeat(20), false],
      ["a non-ASCII character", "a".repeat(20) + "\u00e9" + "a".repeat(20), false],
    ])("length and character bounds: %s", async (_name, value, accepted) => {
      const { provider } = setup(() => answer(value));

      if (accepted) {
        expect(await provider.getToken()).toBe(value);
      } else {
        const error = (await rejectionOf(provider.getToken())) as GitHubError;
        expect(error.message).toContain("Failed check: token-shape.");
        expect(error.message).toContain("not 20-4096 printable ASCII characters");
      }
    });

    it("is redacted whole by the pattern alone, in an error, a GitHub message and a log line", async () => {
      const value = newFormatToken();
      const expectGone = (text: string) => {
        expect(text).toContain("[REDACTED]");
        for (const piece of piecesOf(value)) expect(text).not.toContain(piece);
      };

      // A transport error during the mint: the request's secrets list holds
      // only the app JWT, so only the pattern can remove this value.
      const mintFailure = (await rejectionOf(
        setup(() => {
          throw new TypeError(`connection reset after ${value} was sent`);
        }).provider.getToken(),
      )) as GitHubError;
      expect(mintFailure.code).toBe("NETWORK_ERROR");
      expectGone(mintFailure.message);

      // GitHub's message on a request made with a different credential.
      const { fetch } = recordingFetch(() =>
        jsonResponse(404, { message: `unknown installation credential ${value}, sorry` }),
      );
      const httpError = await rejectionOf(
        createGitHubHttp({ fetch }).request({
          method: "GET",
          path: "/repos/o/r",
          authorization: "Bearer another-credential-value-0123",
        }),
      );
      expectGone((httpError as GitHubError).githubMessage ?? "");
      expect((httpError as GitHubError).githubMessage).toBe(
        "unknown installation credential [REDACTED], sorry",
      );

      // A log line and an error text, through the redactor with no secrets list.
      const logLine = redactSecrets(`DevMirror API: retrying with ${value}; waiting 1000 ms.`);
      expect(logLine).toBe("DevMirror API: retrying with [REDACTED]; waiting 1000 ms.");
      const errorText = redactSecrets(`github:resolve failed [X]: ${value}.`);
      expect(errorText).toBe("github:resolve failed [X]: [REDACTED]");
      expectGone(logLine);
      expectGone(errorText);
    });

    it("is removed whole by exact-value redaction (the request's secrets list)", () => {
      const value = newFormatToken();
      const text = redactSecrets(`x ${value} y`, [value]);
      expect(text).toBe("x [REDACTED] y");
    });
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

  describe("token-shape failures: safe metadata only, never a character of the value", () => {
    const SHAPE = `${PREFIX}token-shape. The answer has no usable "token" value (missing, or not 20-4096 printable ASCII characters). `;
    const KEYS = "[token, expires_at, permissions, repository_selection, message]";
    const bytesOf = (body: unknown) => Buffer.byteLength(JSON.stringify(body));
    const answerBody = (value: unknown) => ({
      token: value,
      expires_at: new Date(EXPIRES_AT_MS).toISOString(),
      permissions: { contents: "read", metadata: "read" },
      repository_selection: "selected",
      message: LEAKY,
    });

    it.each([
      ["a missing value", undefined, "type undefined"],
      ["a null value", null, "type null"],
      ["a number", 12345, "type number"],
      ["a short value", "ghs" + "_" + "Qz7".repeat(3), "type string, length 13"],
      [
        "a value with a space",
        token(3).slice(0, 20) + " " + token(3).slice(20),
        "type string, length 41",
      ],
      [
        "a value longer than 4096",
        token(4) + "." + "Ab9_".repeat(1024),
        "type string, length 4137",
      ],
    ])(
      "%s: status, content type, bytes, key names, value type and length",
      async (_name, value, valueText) => {
        const body = answerBody(value);
        const keys = value === undefined ? KEYS.replace("token, ", "") : KEYS;
        const { message, error } = await mintFailureOf(() => jsonResponse(201, body));

        expect(error.code).toBe("INVALID_RESPONSE");
        expect(message).toBe(
          SHAPE +
            `Answer: HTTP 201, content-type application/json, ${bytesOf(body)} bytes, top-level keys ${keys}; the "token" value: ${valueText}.`,
        );
        expect(message).not.toContain(LEAKY);
        if (typeof value === "string") {
          for (const piece of piecesOf(value)) expect(message).not.toContain(piece);
        }
      },
    );

    it("sanitizes key names to [A-Za-z0-9_] and lists at most 12", async () => {
      const body: Record<string, unknown> = { "to-ken\u0000<x>": 1 };
      for (let i = 0; i < 14; i += 1) body[`k${i}`] = i;
      const { message } = await mintFailureOf(() =>
        jsonResponse(201, body, { "content-type": "text/plain\u0007; charset=utf-8" }),
      );

      expect(message).toBe(
        SHAPE +
          `Answer: HTTP 201, content-type text/plain; charset=utf-8, ${bytesOf(body)} bytes, top-level keys [tokenx, k0, k1, k2, k3, k4, k5, k6, k7, k8, k9, k10] and 3 more; the "token" value: type undefined.`,
      );
    });

    it("describes a body that is not a JSON object", async () => {
      const { message } = await mintFailureOf(
        () => new Response(JSON.stringify([token(5)]), { status: 201 }),
      );
      expect(message).toBe(
        SHAPE +
          `Answer: HTTP 201, content-type text/plain;charset=UTF-8, ${bytesOf([token(5)])} bytes, top-level keys none (a JSON array); the "token" value: type undefined.`,
      );
      for (const piece of piecesOf(token(5))) expect(message).not.toContain(piece);
    });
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
