import { describe, expect, it } from "vitest";
import {
  AUTH_PROVIDER_HOSTS,
  type AuthFetch,
  ProviderError,
  assertAllowedProviderUrl,
  createAuthHttp,
} from "../src/auth/http.js";
import { redactSecrets } from "../src/github/redact.js";

const okFetch: AuthFetch = async () => new Response("{}", { status: 200 });

describe("auth HTTP client: host allowlist", () => {
  it("allows exactly the four provider hosts over https on the default port", () => {
    expect(AUTH_PROVIDER_HOSTS).toEqual([
      "github.com",
      "api.github.com",
      "oauth2.googleapis.com",
      "www.googleapis.com",
    ]);

    for (const host of AUTH_PROVIDER_HOSTS) {
      expect(assertAllowedProviderUrl(`https://${host}/x`).hostname).toBe(host);
    }
  });

  it.each([
    "http://github.com/login/oauth/access_token",
    "https://github.com:8443/x",
    "https://evil.example/x",
    "https://github.com.evil.example/x",
    "https://evilgithub.com/x",
    "https://user:pass@github.com/x",
    "https://accounts.google.com/x",
    "https://localhost/x",
    "https://127.0.0.1/x",
    "not a url",
  ])("refuses %s before any fetch", async (url) => {
    let called = false;
    const http = createAuthHttp({
      fetch: async () => {
        called = true;
        return new Response("{}");
      },
      log: () => undefined,
    });

    await expect(http({ label: "github-token", method: "GET", url })).rejects.toBeInstanceOf(
      ProviderError,
    );
    expect(called).toBe(false);
  });
});

describe("auth HTTP client: transport limits", () => {
  it("sends redirect: manual and refuses a 3xx answer", async () => {
    let init: RequestInit | undefined;
    const http = createAuthHttp({
      fetch: async (_url, requestInit) => {
        init = requestInit;
        return new Response(null, { status: 302, headers: { location: "https://evil.example/" } });
      },
      log: () => undefined,
    });

    await expect(
      http({ label: "github-user", method: "GET", url: "https://api.github.com/user" }),
    ).rejects.toMatchObject({
      reason: "redirect_refused",
    });
    expect(init?.redirect).toBe("manual");
  });

  it("caps the response by Content-Length and while reading", async () => {
    const big = createAuthHttp({
      fetch: async () => new Response("x", { headers: { "content-length": "70000" } }),
      log: () => undefined,
    });
    await expect(
      big({ label: "google-jwks", method: "GET", url: "https://www.googleapis.com/x" }),
    ).rejects.toMatchObject({
      reason: "response_too_large",
    });

    const streamed = createAuthHttp({
      fetch: async () => new Response("y".repeat(11)),
      maxResponseBytes: 10,
      log: () => undefined,
    });
    await expect(
      streamed({ label: "google-jwks", method: "GET", url: "https://www.googleapis.com/x" }),
    ).rejects.toMatchObject({ reason: "response_too_large" });

    const exact = createAuthHttp({
      fetch: async () => new Response("y".repeat(10)),
      maxResponseBytes: 10,
      log: () => undefined,
    });
    await expect(
      exact({ label: "google-jwks", method: "GET", url: "https://www.googleapis.com/x" }),
    ).resolves.toMatchObject({
      status: 200,
    });
  });

  it("times out a hanging call and reports it as unavailable without details", async () => {
    const lines: string[] = [];
    const http = createAuthHttp({
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(new Error("aborted Bearer ghu_secretvalue")),
          );
        }),
      timeoutMs: 20,
      log: (line) => lines.push(line),
    });

    await expect(
      http({ label: "github-token", method: "POST", url: "https://github.com/x" }),
    ).rejects.toMatchObject({
      kind: "unavailable",
      reason: "network",
      message: "Sign-in provider unavailable: network.",
    });
    expect(lines).toEqual([
      "DevMirror API: auth provider call github-token failed (network or timeout).",
    ]);
  });

  it("logs one line per call with the label and status only", async () => {
    const lines: string[] = [];
    const http = createAuthHttp({ fetch: okFetch, log: (line) => lines.push(line) });

    await http({
      label: "github-token",
      method: "POST",
      url: "https://github.com/login/oauth/access_token",
      body: "client_secret=fakefakefakefakefake&code=fakecode",
    });

    expect(lines).toEqual(["DevMirror API: auth provider call github-token answered 200."]);
  });
});

describe("redactor: sign-in additions", () => {
  it.each([
    ["GOCSPX-AbC_def-123", "[REDACTED]"],
    ["token ya29.a0AfH6SMB-x_y", "token [REDACTED]"],
    ["ya29.a0AfH6SMB-x_y", "[REDACTED]"],
    ["ghu_abcDEF012345", "[REDACTED]"],
    ["ghr_abcDEF012345", "[REDACTED]"],
    ['{"code":"4/0Ab-xyz"}', '{"code":"[REDACTED]"}'],
    ['{"access_token": "opaque-value"}', '{"access_token": "[REDACTED]"}'],
    ['{"refresh_token":"opaque"}', '{"refresh_token":"[REDACTED]"}'],
    ['{"id_token":"opaque.v.s"}', '{"id_token":"[REDACTED]"}'],
    [
      "client_secret=opaque&code=abc&state=keep",
      "client_secret=[REDACTED]&code=[REDACTED]&state=keep",
    ],
  ])("redacts %s", (input, expected) => {
    expect(redactSecrets(input)).toBe(expected);
  });

  it("leaves ordinary text alone (positive control)", () => {
    expect(redactSecrets("Google sign-in failed (id_token_aud).")).toBe(
      "Google sign-in failed (id_token_aud).",
    );
    expect(redactSecrets("HTTP status code 500")).toBe("HTTP status code 500");
  });
});
