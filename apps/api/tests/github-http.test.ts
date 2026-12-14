import { type Server, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GitHubError } from "../src/github/errors.js";
import {
  type FetchLike,
  GITHUB_ACCEPT,
  GITHUB_API_ORIGIN,
  GITHUB_API_VERSION,
  GITHUB_USER_AGENT,
  createGitHubHttp,
} from "../src/github/http.js";
import { parseRateLimit, rateLimitWaitMs } from "../src/github/rate-limit.js";
import { redactSecrets } from "../src/github/redact.js";
import { jsonResponse, recordingFetch, rejectionOf } from "./github-test-helpers.js";

const AUTH = "Bearer test-only-credential-0123456789";
const NOW_MS = 1_800_000_000_000;

function get(path = "/repos/o/r") {
  return { method: "GET" as const, path, authorization: AUTH };
}

async function githubError(promise: Promise<unknown>): Promise<GitHubError> {
  const error = await rejectionOf(promise);
  expect(error).toBeInstanceOf(GitHubError);
  return error as GitHubError;
}

describe("GitHub HTTP transport: request shape", () => {
  it("sends to https://api.github.com with pinned headers and redirect: manual", async () => {
    const { fetch, calls } = recordingFetch(() => jsonResponse(200, { ok: true }));
    const http = createGitHubHttp({ fetch });
    const response = await http.request(get("/repos/octo/hello"));

    expect(response).toMatchObject({ status: 200, data: { ok: true } });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.github.com/repos/octo/hello");
    expect(calls[0]?.init.method).toBe("GET");
    expect(calls[0]?.init.redirect).toBe("manual");
    expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal);
    expect(calls[0]?.headers).toEqual({
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "DevMirror-API",
      Authorization: AUTH,
    });
    expect([GITHUB_API_ORIGIN, GITHUB_ACCEPT, GITHUB_API_VERSION, GITHUB_USER_AGENT]).toEqual([
      "https://api.github.com",
      "application/vnd.github+json",
      "2022-11-28",
      "DevMirror-API",
    ]);
  });

  it("sends a JSON body with a content type", async () => {
    const { fetch, calls } = recordingFetch(() => jsonResponse(201, {}));
    await createGitHubHttp({ fetch }).request({
      method: "POST",
      path: "/app/installations/1/access_tokens",
      authorization: AUTH,
      body: { a: 1 },
    });

    expect(calls[0]?.headers["Content-Type"]).toBe("application/json");
    expect(calls[0]?.body).toBe('{"a":1}');
  });

  it.each([
    "repos/o/r",
    "//evil.example/x",
    "/repos/o/../r",
    "/repos/./r",
    "/repos/o//r",
    "/repos/o/r?x=1",
    "/repos/o/r#x",
    "/repos/o/r\\x",
    "/repos/o r",
    "https://evil.example/repos/o/r",
  ])("refuses the path %j without sending anything", async (path) => {
    const { fetch, calls } = recordingFetch(() => jsonResponse(200, {}));
    const error = await githubError(createGitHubHttp({ fetch }).request(get(path)));

    expect(error.code).toBe("INVALID_REQUEST");
    expect(error.message).toBe("The GitHub API path was refused.");
    expect(calls).toHaveLength(0);
  });
});

describe("GitHub HTTP transport: redirects", () => {
  it.each([301, 302, 303, 307, 308])(
    "refuses an HTTP %i redirect without following it",
    async (status) => {
      const { fetch, calls } = recordingFetch(
        () => new Response(null, { status, headers: { location: "https://evil.example/x" } }),
      );
      const error = await githubError(createGitHubHttp({ fetch }).request(get()));

      expect(error.code).toBe("REDIRECT_REFUSED");
      expect(error.status).toBe(status);
      expect(error.message).toBe(
        `GitHub answered GET /repos/o/r with a redirect (HTTP ${status}); redirects are refused.`,
      );
      expect(calls).toHaveLength(1);
    },
  );
});

describe("GitHub HTTP transport: errors and responses", () => {
  it("maps a non-2xx answer to HTTP_ERROR without the body", async () => {
    const { fetch } = recordingFetch(() =>
      jsonResponse(404, { message: "Not Found", secret: "body-text-never-shown" }),
    );
    const error = await githubError(createGitHubHttp({ fetch }).request(get()));

    expect(error.code).toBe("HTTP_ERROR");
    expect(error.status).toBe(404);
    expect(error.message).toBe("GitHub API request GET /repos/o/r failed with HTTP 404.");
    expect(error.githubMessage).toBe("Not Found");
    expect(JSON.stringify(error)).not.toContain("body-text-never-shown");
  });

  it.each([
    ["a non-JSON error body", new Response("<html>oops</html>", { status: 502 })],
    ["a body without a message", jsonResponse(500, { error: "x" })],
    ["a non-string message", jsonResponse(500, { message: ["x"] })],
    ["an array body", jsonResponse(500, [{ message: "x" }])],
    ["a message of only control characters", jsonResponse(500, { message: "\u0000\u001b\t" })],
  ])("keeps no GitHub message for %s", async (_name, response) => {
    const { fetch } = recordingFetch(() => response);
    const error = await githubError(createGitHubHttp({ fetch }).request(get()));
    expect(error.code).toBe("HTTP_ERROR");
    expect(error.githubMessage).toBeUndefined();
  });

  it("redacts the request's own credential from GitHub's message", async () => {
    const credential = "a-credential-value-only-this-request-knows";
    const { fetch } = recordingFetch(() =>
      jsonResponse(403, { message: `nope ${credential} nope` }),
    );
    const error = await githubError(
      createGitHubHttp({ fetch }).request({ ...get(), authorization: `Bearer ${credential}` }),
    );
    expect(error.githubMessage).toBe("nope [REDACTED] nope");
  });

  it("maps invalid JSON to INVALID_RESPONSE and an empty body to null", async () => {
    const bad = recordingFetch(() => new Response("{not json", { status: 200 }));
    const error = await githubError(createGitHubHttp({ fetch: bad.fetch }).request(get()));
    expect(error.code).toBe("INVALID_RESPONSE");
    expect(error.message).toBe("GitHub answered GET /repos/o/r with invalid JSON.");

    const empty = recordingFetch(() => new Response(null, { status: 204 }));
    expect((await createGitHubHttp({ fetch: empty.fetch }).request(get())).data).toBeNull();
  });

  it("maps a fetch failure to NETWORK_ERROR", async () => {
    const fetch: FetchLike = () => Promise.reject(new Error("connect ECONNREFUSED"));
    const error = await githubError(createGitHubHttp({ fetch }).request(get()));

    expect(error.code).toBe("NETWORK_ERROR");
    expect(error.message).toBe("GitHub request GET /repos/o/r failed: connect ECONNREFUSED");
  });

  it("enforces the size cap from Content-Length and while reading, and accepts exactly the cap", async () => {
    const cap = 64;
    const exact = JSON.stringify("a".repeat(cap - 2));
    const declared = recordingFetch(
      () => new Response("{}", { status: 200, headers: { "content-length": String(cap + 1) } }),
    );
    const streamed = recordingFetch(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(exact));
              controller.enqueue(new TextEncoder().encode(" "));
              controller.close();
            },
          }),
          { status: 200 },
        ),
    );
    const fits = recordingFetch(() => new Response(exact, { status: 200 }));
    const http = (fetch: FetchLike) => createGitHubHttp({ fetch, maxResponseBytes: cap });
    const message = `GitHub's answer to GET /repos/o/r exceeded ${cap} bytes.`;

    expect(exact).toHaveLength(cap);
    for (const fetch of [declared.fetch, streamed.fetch]) {
      const error = await githubError(http(fetch).request(get()));
      expect(error.code).toBe("RESPONSE_TOO_LARGE");
      expect(error.message).toBe(message);
    }
    expect((await http(fits.fetch).request(get())).data).toBe("a".repeat(cap - 2));
  });

  it("returns the parsed rate-limit headers", async () => {
    const { fetch } = recordingFetch(() =>
      jsonResponse(
        200,
        {},
        {
          "x-ratelimit-limit": "5000",
          "x-ratelimit-remaining": "4999",
          "x-ratelimit-used": "1",
          "x-ratelimit-reset": "1800000600",
          "x-ratelimit-resource": "core",
        },
      ),
    );

    expect((await createGitHubHttp({ fetch }).request(get())).rateLimit).toEqual({
      limit: 5000,
      remaining: 4999,
      used: 1,
      resetEpochSeconds: 1800000600,
      resource: "core",
      retryAfterSeconds: undefined,
    });
  });
});

describe("GitHub HTTP transport: rate limits", () => {
  function rateLimited(headers: Record<string, string>, status = 403) {
    return jsonResponse(status, { message: "rate limited" }, headers);
  }

  function setup(responses: (() => Response)[], maxWaitMs = 30_000) {
    const sleeps: number[] = [];
    const warnings: string[] = [];
    const { fetch, calls } = recordingFetch((_call, index) => {
      const response = responses[index];
      if (!response) throw new Error("unexpected extra request");
      return response();
    });
    const http = createGitHubHttp({
      fetch,
      now: () => NOW_MS,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      rateLimitMaxWaitMs: maxWaitMs,
      log: { warn: (line) => warnings.push(line) },
    });

    return { http, calls, sleeps, warnings };
  }

  it("honors Retry-After within the bound: waits, then retries once", async () => {
    const { http, calls, sleeps, warnings } = setup([
      () => rateLimited({ "retry-after": "2", "x-ratelimit-resource": "core" }, 429),
      () => jsonResponse(200, { ok: 1 }),
    ]);

    expect((await http.request(get())).data).toEqual({ ok: 1 });
    expect(calls).toHaveLength(2);
    expect(sleeps).toEqual([2000]);
    expect(warnings).toEqual([
      "DevMirror API: GitHub rate limit (resource core) on GET /repos/o/r; waiting 2000 ms before one retry.",
    ]);
  });

  it("waits until x-ratelimit-reset when the primary limit is used up", async () => {
    const { http, sleeps } = setup([
      () =>
        rateLimited({
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": String(NOW_MS / 1000 + 10),
        }),
      () => jsonResponse(200, {}),
    ]);

    await http.request(get());
    expect(sleeps).toEqual([10_000]);
  });

  it("waits exactly the bound, but refuses one second more with a typed error", async () => {
    const atBound = setup([
      () => rateLimited({ "retry-after": "30" }),
      () => jsonResponse(200, {}),
    ]);
    await atBound.http.request(get());
    expect(atBound.sleeps).toEqual([30_000]);

    const overBound = setup([
      () => rateLimited({ "retry-after": "31", "x-ratelimit-resource": "core" }),
    ]);
    const error = await githubError(overBound.http.request(get()));

    expect(error.code).toBe("RATE_LIMITED");
    expect(error.status).toBe(403);
    expect(error.retryAfterMs).toBe(31_000);
    expect(error.rateLimit?.retryAfterSeconds).toBe(31);
    expect(error.message).toBe(
      "GitHub rate limit reached (resource core) on GET /repos/o/r; retry after 31 s.",
    );
    expect(overBound.sleeps).toEqual([]);
    expect(overBound.calls).toHaveLength(1);
  });

  it("retries at most once", async () => {
    const { http, calls, sleeps } = setup([
      () => rateLimited({ "retry-after": "1" }),
      () => rateLimited({ "retry-after": "1" }),
    ]);
    const error = await githubError(http.request(get()));

    expect(error.code).toBe("RATE_LIMITED");
    expect(error.message).toBe(
      "GitHub rate limit reached (resource unknown) on GET /repos/o/r; retry after 1 s.",
    );
    expect(calls).toHaveLength(2);
    expect(sleeps).toEqual([1000]);
  });

  it("treats a 403 without rate-limit signals as an ordinary HTTP error (positive control)", async () => {
    const { http, sleeps } = setup([() => rateLimited({ "x-ratelimit-remaining": "12" })]);
    const error = await githubError(http.request(get()));

    expect(error.code).toBe("HTTP_ERROR");
    expect(sleeps).toEqual([]);
  });

  it("computes waits from the headers", () => {
    const info = (headers: Record<string, string>) => parseRateLimit(new Headers(headers));

    expect(rateLimitWaitMs(429, info({ "retry-after": "5" }), NOW_MS)).toBe(5000);
    expect(rateLimitWaitMs(200, info({ "retry-after": "5" }), NOW_MS)).toBeUndefined();
    expect(rateLimitWaitMs(403, info({ "x-ratelimit-remaining": "0" }), NOW_MS)).toBe(60_000);
    expect(
      rateLimitWaitMs(
        403,
        info({ "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(NOW_MS / 1000 - 5) }),
        NOW_MS,
      ),
    ).toBe(0);
    expect(rateLimitWaitMs(403, info({ "retry-after": "soon" }), NOW_MS)).toBeUndefined();
  });
});

describe("GitHub HTTP transport: redaction", () => {
  const CANARY = "CANARY-plain-credential-7f3a9c2e51";

  it("removes known values and credential shapes", () => {
    expect(redactSecrets(`x ${CANARY} y`, [CANARY])).toBe("x [REDACTED] y");
    expect(redactSecrets("token ghs_abcdefghijklmnop0123 end")).toBe("token [REDACTED] end");
    expect(redactSecrets("Authorization: Bearer abc.def")).toBe("Authorization: Bearer [REDACTED]");
    expect(redactSecrets("a eyJhbGciOi.eyJpc3MiOjF9.c2ln b")).toBe("a [REDACTED] b");
    expect(redactSecrets("ghp_1234567890abcdef")).toBe("[REDACTED]");
    // Positive control: ordinary text is left alone.
    expect(redactSecrets("GET /repos/o/r failed with HTTP 500.", [CANARY])).toBe(
      "GET /repos/o/r failed with HTTP 500.",
    );
  });

  it("never puts the request's credential into an error or log line", async () => {
    const authorization = `Bearer ${CANARY}`;
    const failures: FetchLike[] = [
      () => Promise.reject(new Error(`socket closed; Authorization: ${authorization}`)),
      () => Promise.reject(new Error(`bad header value ${CANARY}`)),
    ];
    const texts: string[] = [];

    for (const fetch of failures) {
      const error = await githubError(
        createGitHubHttp({ fetch }).request({ method: "GET", path: "/repos/o/r", authorization }),
      );
      texts.push(error.message, String(error), JSON.stringify(error), error.stack ?? "");
    }

    expect(texts).toHaveLength(8);
    for (const text of texts) {
      expect(text).not.toContain(CANARY);
    }
    // The credential was really present in what was reported, and removed.
    expect(texts.join("\n")).toContain("[REDACTED]");
  });
});

describe("GitHub HTTP transport against a 127.0.0.1 server", () => {
  let server: Server;
  let origin: string;
  const hits: string[] = [];

  beforeAll(async () => {
    server = createServer((request, response) => {
      hits.push(request.url ?? "");
      switch (request.url) {
        case "/ok":
          response.writeHead(200, { "content-type": "application/json" });
          response.end('{"ok":true}');
          break;
        case "/redirect":
          response.writeHead(302, { location: "/ok" });
          response.end();
          break;
        case "/big":
          // Chunked, no Content-Length: only the streaming cap can stop it.
          response.writeHead(200, { "content-type": "application/json" });
          response.write('"' + "a".repeat(600));
          response.write("a".repeat(600));
          response.end('"');
          break;
        case "/silent":
          // Never answers: the headers timeout must fire.
          break;
        case "/slow-body":
          response.writeHead(200, { "content-type": "application/json" });
          response.write('"partial');
          // Never finishes: the total timeout must fire.
          break;
        default:
          response.writeHead(404);
          response.end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  // Real fetch, with only the fixed origin swapped for the local server.
  const localFetch: FetchLike = (url, init) => fetch(url.replace(GITHUB_API_ORIGIN, origin), init);

  function http(options: Parameters<typeof createGitHubHttp>[0] = {}) {
    return createGitHubHttp({ fetch: localFetch, ...options });
  }

  it("reads a real answer (positive control)", async () => {
    expect((await http().request(get("/ok"))).data).toEqual({ ok: true });
  });

  it("does not follow a real redirect", async () => {
    hits.length = 0;
    const error = await githubError(http().request(get("/redirect")));

    expect(error.code).toBe("REDIRECT_REFUSED");
    expect(hits).toEqual(["/redirect"]);
  });

  it("stops a chunked body at the cap", async () => {
    const error = await githubError(http({ maxResponseBytes: 1000 }).request(get("/big")));
    expect(error.code).toBe("RESPONSE_TOO_LARGE");

    expect((await http({ maxResponseBytes: 1202 }).request(get("/big"))).data).toHaveLength(1200);
  });

  it("times out waiting for headers", async () => {
    const started = Date.now();
    const error = await githubError(
      http({ headersTimeoutMs: 100, totalTimeoutMs: 5000 }).request(get("/silent")),
    );

    expect(error.code).toBe("TIMEOUT");
    expect(error.message).toBe("GitHub did not answer GET /silent within 100 ms.");
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("times out reading a body that never ends", async () => {
    const started = Date.now();
    const error = await githubError(
      http({ headersTimeoutMs: 1000, totalTimeoutMs: 200 }).request(get("/slow-body")),
    );

    expect(error.code).toBe("TIMEOUT");
    expect(error.message).toBe("GitHub did not complete GET /slow-body within 200 ms.");
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe("GitHub HTTP transport: query parameters", () => {
  it("sends a valid query on the fixed origin", async () => {
    const { fetch, calls } = recordingFetch(() => jsonResponse(200, {}));
    await createGitHubHttp({ fetch }).request({
      ...get("/repos/o/r/git/trees/abc"),
      query: { recursive: "1" },
    });

    expect(calls[0]?.url).toBe(`${GITHUB_API_ORIGIN}/repos/o/r/git/trees/abc?recursive=1`);
  });

  it.each([
    [{ Recursive: "1" }],
    [{ recursive: "" }],
    [{ recursive: "1&x=2" }],
    [{ recursive: "a b" }],
    [{ "x-y": "1" }],
  ])("refuses the query %j before sending", async (query) => {
    const { fetch, calls } = recordingFetch(() => jsonResponse(200, {}));
    const error = await githubError(createGitHubHttp({ fetch }).request({ ...get(), query }));

    expect(error.code).toBe("INVALID_REQUEST");
    expect(error.message).toBe("The GitHub API query was refused.");
    expect(calls).toHaveLength(0);
  });
});
