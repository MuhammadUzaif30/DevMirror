import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TREE_MAX_RESPONSE_BYTES } from "../src/github/client.js";
import { ARCHIVE_MAX_BYTES, ARCHIVE_REDIRECT_HOSTS, type FetchLike } from "../src/github/http.js";
import {
  NOT_CONFIGURED_MESSAGE,
  RESOLVE_USAGE,
  type ResolveDependencies,
  runResolveCommand,
} from "../src/github/resolve.js";
import {
  type RecordedCall,
  jsonResponse,
  recordingFetch,
  throwawayRsaKeyPair,
} from "./github-test-helpers.js";

const { privateKey } = throwawayRsaKeyPair();
const NOW_MS = Date.UTC(2026, 11, 13, 12, 0, 0);
// Canaries that must never appear in any output or error. The token is
// deliberately not gh*_-shaped, so only the exact-value redaction (not the
// shape-based one) can hide it; the signed query likewise.
const CANARY_TOKEN = "CANARY-plain-token-value-0123456789";
const CANARY_QUERY_VALUE = "CANARYsignedQUERYvalue0123456789";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const SIGNED_URL = `https://codeload.github.com/octo/hello/legacy.tar.gz/${SHA}?token=${CANARY_QUERY_VALUE}`;
const RATE_HEADERS = {
  "x-ratelimit-limit": "5000",
  "x-ratelimit-remaining": "4990",
  "x-ratelimit-used": "10",
  "x-ratelimit-reset": "1797163200",
  "x-ratelimit-resource": "core",
};
const RATE_LINE =
  "limit 5000, remaining 4990, used 10, reset 1797163200 (2026-12-13T12:00:00.000Z), resource core";
const CONFIG = { configured: true as const, appId: 1, installationId: 2, privateKey };

type Handler = (call: RecordedCall) => Response | Promise<Response>;

const routes: Record<string, Handler> = {
  mint: () =>
    jsonResponse(201, {
      token: CANARY_TOKEN,
      expires_at: new Date(NOW_MS + 3_600_000).toISOString(),
      permissions: { contents: "read", metadata: "read" },
    }),
  repository: () =>
    jsonResponse(
      200,
      {
        id: 1296269,
        full_name: "octo/hello",
        private: false,
        visibility: "public",
        default_branch: "main",
      },
      RATE_HEADERS,
    ),
  ref: () =>
    jsonResponse(
      200,
      { ref: "refs/heads/main", object: { type: "commit", sha: SHA } },
      RATE_HEADERS,
    ),
  tree: () =>
    jsonResponse(
      200,
      { sha: "t", truncated: false, tree: [{ path: "a" }, { path: "b" }, { path: "c" }] },
      RATE_HEADERS,
    ),
  tarball: () =>
    new Response(null, { status: 302, headers: { location: SIGNED_URL, ...RATE_HEADERS } }),
  codeload: () =>
    new Response(new Uint8Array(1234), {
      status: 200,
      headers: { "content-type": "application/x-gzip" },
    }),
};

function route(url: string): keyof typeof routes {
  if (url.endsWith("/access_tokens")) return "mint";
  if (url.startsWith("https://codeload.github.com/")) return "codeload";
  if (url.includes("/tarball/")) return "tarball";
  if (url.includes("/git/trees/")) return "tree";
  if (url.includes("/git/ref/heads/")) return "ref";
  if (url.startsWith("https://api.github.com/repos/")) return "repository";
  throw new Error("unexpected URL in test");
}

/** A fake GitHub: the default routes, with some replaced. */
function fakeGitHub(overrides: Partial<Record<keyof typeof routes, Handler>> = {}) {
  return recordingFetch((call) => {
    const name = route(call.url);
    return (overrides[name] ?? (routes[name] as Handler))(call);
  });
}

async function run(
  args: string[],
  fetch: FetchLike,
  // undefined removes an injected default (loadConfig: the real configuration).
  extra: { [K in keyof ResolveDependencies]?: ResolveDependencies[K] | undefined } = {},
): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const dependencies: ResolveDependencies = {
    environment: extra.environment ?? {},
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    http: extra.http ?? { fetch, now: () => NOW_MS, sleep: async () => undefined },
  };
  const loadConfig = "loadConfig" in extra ? extra.loadConfig : () => CONFIG;

  if (loadConfig !== undefined) {
    dependencies.loadConfig = loadConfig;
  }

  if (extra.archiveMaxBytes !== undefined) {
    dependencies.archiveMaxBytes = extra.archiveMaxBytes;
  }

  const code = await runResolveCommand(args, dependencies);

  return { code, out, err };
}

function expectNoCanary(result: { out: string[]; err: string[] }) {
  const text = [...result.out, ...result.err].join("\n");

  expect(text).not.toContain(CANARY_TOKEN);
  expect(text).not.toContain(CANARY_QUERY_VALUE);
  expect(text).not.toContain("legacy.tar.gz");
  expect(text).not.toMatch(/authorization|bearer/i);
}

/** A body of `chunks` chunks of `size` bytes that records how far it was read. */
function countingBody(chunks: number, size: number) {
  const state = { pulled: 0, cancelled: false };
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (state.pulled === chunks) {
        controller.close();
        return;
      }
      state.pulled += 1;
      controller.enqueue(new Uint8Array(size));
    },
    cancel() {
      state.cancelled = true;
    },
  });

  return { body, state };
}

const ARCHIVE_PATH = `/repos/octo/hello/tarball/${SHA}`;
const BASE_OUTPUT = [
  "repository: octo/hello",
  "repository id: 1296269",
  "visibility: public",
  "default branch: main",
  `commit sha: ${SHA}`,
  `tree: 3 entries, truncated by GitHub: no (one request: GET /repos/octo/hello/git/trees/${SHA}?recursive=1)`,
  `rate limit after GET /repos/octo/hello: ${RATE_LINE}`,
  `rate limit after GET /repos/octo/hello/git/ref/heads/main: ${RATE_LINE}`,
  `rate limit after GET /repos/octo/hello/git/trees/${SHA}?recursive=1: ${RATE_LINE}`,
];

describe("github:resolve (no archive)", () => {
  it("prints id, visibility, default branch, SHA, the tree summary and the rate-limit headers", async () => {
    const { fetch, calls } = fakeGitHub();
    const result = await run(["octo/hello"], fetch);

    expect(result).toEqual({ code: 0, out: BASE_OUTPUT, err: [] });
    expect(calls.map((call) => call.url)).toEqual([
      "https://api.github.com/app/installations/2/access_tokens",
      "https://api.github.com/repos/octo/hello",
      "https://api.github.com/repos/octo/hello/git/ref/heads/main",
      `https://api.github.com/repos/octo/hello/git/trees/${SHA}?recursive=1`,
    ]);
    // Positive control for the canary checks: the token really was used.
    expect(calls[1]?.headers.Authorization).toBe(`Bearer ${CANARY_TOKEN}`);
    expectNoCanary(result);
  });

  it("reads the real configuration: a throwaway key file in a temporary directory", async () => {
    const directory = mkdtempSync(join(tmpdir(), "devmirror-resolve-key-"));

    try {
      const keyFile = join(directory, "throwaway.pem");
      writeFileSync(keyFile, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
      const { fetch } = fakeGitHub();
      // No injected configuration: loadGitHubAppConfig reads the environment.
      const result = await run(["octo/hello"], fetch, {
        loadConfig: undefined,
        environment: {
          GITHUB_APP_ID: "1",
          GITHUB_APP_INSTALLATION_ID: "2",
          GITHUB_APP_PRIVATE_KEY_FILE: keyFile,
        },
      });

      expect(result.code).toBe(0);
      expect(result.out).toEqual(BASE_OUTPUT);
      expect([...result.out, ...result.err].join("\n")).not.toContain(directory);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("reports a truncated tree", async () => {
    const { fetch } = fakeGitHub({
      tree: () => jsonResponse(200, { truncated: true, tree: [] }, RATE_HEADERS),
    });
    const result = await run(["octo/hello"], fetch);

    expect(result.out[5]).toBe(
      `tree: 0 entries, truncated by GitHub: yes (one request: GET /repos/octo/hello/git/trees/${SHA}?recursive=1)`,
    );
  });

  it("gives the tree request its own response cap", () => {
    expect(TREE_MAX_RESPONSE_BYTES).toBe(8 * 1_048_576);
  });

  it("prints 'none' when a response has no rate-limit headers", async () => {
    const { fetch } = fakeGitHub({
      repository: () =>
        jsonResponse(200, {
          id: 1,
          full_name: "octo/hello",
          private: false,
          visibility: "public",
          default_branch: "main",
        }),
    });
    const result = await run(["octo/hello"], fetch);

    expect(result.out[6]).toBe("rate limit after GET /repos/octo/hello: none");
  });
});

describe("github:resolve failures", () => {
  it.each([
    [[], RESOLVE_USAGE],
    [["octo/hello", "other/repo"], RESOLVE_USAGE],
    [["--verbose"], RESOLVE_USAGE],
    [["octo/hello", "--archive", "--archive"], RESOLVE_USAGE],
    [["octo"], `The repository must be written as <owner>/<repo>. ${RESOLVE_USAGE}`],
    [["octo/hello/x"], `The repository must be written as <owner>/<repo>. ${RESOLVE_USAGE}`],
  ])("refuses the arguments %j with exit code 2", async (args, message) => {
    const { fetch, calls } = fakeGitHub();
    const result = await run(args, fetch);

    expect(result).toEqual({
      code: 2,
      out: [],
      err: [`github:resolve failed [USAGE]: ${message}`],
    });
    expect(calls).toHaveLength(0);
  });

  it("validates owner/repo with the client's validator, before any request", async () => {
    const { fetch, calls } = fakeGitHub();
    const result = await run(["octo/.."], fetch);

    expect(result).toEqual({
      code: 2,
      out: [],
      err: [
        'github:resolve failed [INVALID_REPOSITORY_NAME]: The repository name must be 1-100 letters, digits, ".", "_" or "-", and not "." or "..".',
      ],
    });
    expect(calls).toHaveLength(0);
  });

  it("says 'GitHub not configured' when none of the settings is set", async () => {
    const { fetch, calls } = fakeGitHub();
    const result = await run(["octo/hello"], fetch, { loadConfig: undefined, environment: {} });

    expect(result).toEqual({
      code: 1,
      out: [],
      err: [`github:resolve failed [NOT_CONFIGURED]: ${NOT_CONFIGURED_MESSAGE}`],
    });
    expect(NOT_CONFIGURED_MESSAGE.startsWith("GitHub not configured: ")).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("refuses a partial configuration", async () => {
    const { fetch } = fakeGitHub();
    const result = await run(["octo/hello"], fetch, {
      loadConfig: undefined,
      environment: { GITHUB_APP_ID: "1" },
    });

    expect(result.code).toBe(1);
    expect(result.err).toEqual([
      "github:resolve failed [CONFIG_INVALID]: The GitHub App configuration is incomplete: set GITHUB_APP_ID, GITHUB_APP_INSTALLATION_ID, GITHUB_APP_PRIVATE_KEY_FILE together (missing: GITHUB_APP_INSTALLATION_ID, GITHUB_APP_PRIVATE_KEY_FILE).",
    ]);
  });

  it("reports an HTTP error without the token", async () => {
    const { fetch } = fakeGitHub({
      repository: () => jsonResponse(404, { message: `Not Found ${CANARY_TOKEN}` }),
    });
    const result = await run(["octo/hello"], fetch);

    expect(result).toEqual({
      code: 1,
      out: [],
      err: [
        "github:resolve failed [HTTP_ERROR]: GitHub API request GET /repos/octo/hello failed with HTTP 404.",
      ],
    });
  });

  it.each([
    [
      "HTTP 401",
      () => jsonResponse(401, { message: "Bad credentials" }),
      '[HTTP_ERROR]: Could not mint the installation access token. Failed check: status. GitHub answered HTTP 401 with the message "Bad credentials". Hint: check the App ID, that the private key belongs to this App, and that the system clock is correct.',
    ],
    [
      "a 201 with wrong permissions",
      () =>
        jsonResponse(201, {
          token: CANARY_TOKEN,
          expires_at: "2099-01-01T00:00:00Z",
          permissions: { contents: "write", metadata: "read" },
        }),
      "[INVALID_RESPONSE]: Could not mint the installation access token. Failed check: granted-permissions. GitHub granted contents:write, metadata:read instead of exactly contents:read and metadata:read; the minted value was discarded.",
    ],
  ])(
    "prints a mint failure (%s) whole: the redactor leaves our text intact",
    async (_name, mint, expected) => {
      const { fetch } = fakeGitHub({ mint });
      const result = await run(["octo/hello"], fetch);

      expect(result).toEqual({ code: 1, out: [], err: [`github:resolve failed ${expected}`] });
      expect(result.err.join("\n")).not.toContain("[REDACTED]");
      expectNoCanary(result);
    },
  );

  it("refuses a default branch name it cannot pass on safely, without echoing it", async () => {
    const { fetch, calls } = fakeGitHub({
      repository: () =>
        jsonResponse(200, {
          id: 1,
          full_name: "octo/hello",
          private: false,
          visibility: "public",
          default_branch: "x\u001b[31m#y",
        }),
    });
    const result = await run(["octo/hello"], fetch);

    expect(result.code).toBe(1);
    expect(result.out).toEqual([]);
    expect(result.err).toEqual([
      'github:resolve failed [INVALID_REF]: The branch name is not supported by this client (allowed: letters, digits, ".", "_", "+", "-" and "/" between non-empty segments).',
    ]);
    expect(calls).toHaveLength(2);
  });

  it("refuses a ref answer for another branch or a non-commit object", async () => {
    for (const answer of [
      { ref: "refs/heads/other", object: { type: "commit", sha: SHA } },
      { ref: "refs/heads/main", object: { type: "tag", sha: SHA } },
      { ref: "refs/heads/main", object: { type: "commit", sha: "abc" } },
    ]) {
      const { fetch } = fakeGitHub({ ref: () => jsonResponse(200, answer) });
      const result = await run(["octo/hello"], fetch);

      expect(result.err).toEqual([
        "github:resolve failed [INVALID_RESPONSE]: GitHub's answer to GET /repos/octo/hello/git/ref/heads/main did not name a commit for that branch.",
      ]);
    }
  });

  it("names only the type of an unexpected error", async () => {
    const { fetch } = fakeGitHub();
    const result = await run(["octo/hello"], fetch, {
      loadConfig: () => ({ ...CONFIG, privateKey: { not: "a key" } as never }),
    });

    expect(result.code).toBe(1);
    expect(result.err).toEqual([
      "github:resolve failed [UNEXPECTED]: an unexpected TypeError was thrown.",
    ]);
  });
});

describe("github:resolve --archive", () => {
  it("follows one redirect to the allowlisted host without Authorization, counting the body", async () => {
    const { fetch, calls } = fakeGitHub();
    const result = await run(["octo/hello", "--archive"], fetch);

    expect(result).toEqual({
      code: 0,
      out: [
        ...BASE_OUTPUT,
        `archive request: GET ${ARCHIVE_PATH}`,
        "archive api status: 302",
        `archive api rate limit: ${RATE_LINE}`,
        "archive redirect host: codeload.github.com",
        "archive status: 200",
        "archive content-type: application/x-gzip",
        `archive bytes: 1234 (cap ${ARCHIVE_MAX_BYTES}; counted and discarded)`,
        "archive elapsed: 0 ms",
        "archive host rate limit: none",
      ],
      err: [],
    });
    const [api, host] = calls.slice(-2);
    // Positive control: the API request carries the token...
    expect(api?.url).toBe(`https://api.github.com${ARCHIVE_PATH}`);
    expect(api?.headers.Authorization).toBe(`Bearer ${CANARY_TOKEN}`);
    expect(api?.init.redirect).toBe("manual");
    // ...and the redirect host gets the signed URL, but no Authorization.
    expect(host?.url).toBe(SIGNED_URL);
    expect(host?.init.redirect).toBe("manual");
    expect(Object.keys(host?.headers ?? {}).map((name) => name.toLowerCase())).toEqual([
      "user-agent",
    ]);
    expect(JSON.stringify(host?.init)).not.toContain(CANARY_TOKEN);
    expectNoCanary(result);
  });

  it("uses the 50 MB cap from PROJECT_CONTEXT.md and only codeload.github.com", () => {
    expect(ARCHIVE_MAX_BYTES).toBe(50_000_000);
    expect(ARCHIVE_REDIRECT_HOSTS).toEqual(["codeload.github.com"]);
  });

  it("counts a body the API returns directly (no redirect)", async () => {
    const { fetch, calls } = fakeGitHub({
      tarball: () => new Response(new Uint8Array(10), { status: 200, headers: RATE_HEADERS }),
    });
    const result = await run(["octo/hello", "--archive"], fetch);

    expect(result.code).toBe(0);
    expect(result.out).toContain("archive redirect host: none (no redirect)");
    expect(result.out).toContain("archive content-type: none");
    expect(result.out).toContain(
      `archive bytes: 10 (cap ${ARCHIVE_MAX_BYTES}; counted and discarded)`,
    );
    expect(calls.some((call) => call.url.startsWith("https://codeload"))).toBe(false);
  });

  const redirectTo =
    (location: string | null, status = 302) =>
    () =>
      new Response(null, { status, headers: location === null ? {} : { location } });

  it.each([
    [
      "a host not on the allowlist",
      `https://evil.example/octo/hello?token=${CANARY_QUERY_VALUE}`,
      `GitHub redirected GET ${ARCHIVE_PATH} to host evil.example, which is not on the archive host allowlist; the redirect was not followed.`,
    ],
    [
      "a look-alike host",
      `https://codeload.github.com.evil.example/x?token=${CANARY_QUERY_VALUE}`,
      `GitHub redirected GET ${ARCHIVE_PATH} to host codeload.github.com.evil.example, which is not on the archive host allowlist; the redirect was not followed.`,
    ],
    [
      "a non-HTTPS URL on the allowlisted host",
      `http://codeload.github.com/octo/hello/legacy.tar.gz/${SHA}?token=${CANARY_QUERY_VALUE}`,
      `GitHub redirected GET ${ARCHIVE_PATH} to a non-HTTPS URL (host codeload.github.com); the redirect was not followed.`,
    ],
    [
      "a port",
      `https://codeload.github.com:8443/x?token=${CANARY_QUERY_VALUE}`,
      `GitHub redirected GET ${ARCHIVE_PATH} to host codeload.github.com with a port or credentials in the URL; the redirect was not followed.`,
    ],
    [
      "credentials in the URL",
      `https://user:${CANARY_QUERY_VALUE}@codeload.github.com/x`,
      `GitHub redirected GET ${ARCHIVE_PATH} to host codeload.github.com with a port or credentials in the URL; the redirect was not followed.`,
    ],
    [
      "a relative Location",
      `/octo/hello/legacy.tar.gz?token=${CANARY_QUERY_VALUE}`,
      `GitHub answered GET ${ARCHIVE_PATH} with HTTP 302 and a Location that is not an absolute URL; the redirect was not followed.`,
    ],
    [
      "no Location",
      null,
      `GitHub answered GET ${ARCHIVE_PATH} with HTTP 302 but no Location header.`,
    ],
  ])("refuses a redirect to %s and never contacts it", async (_case, location, message) => {
    const { fetch, calls } = fakeGitHub({ tarball: redirectTo(location) });
    const result = await run(["octo/hello", "--archive"], fetch);

    expect(result.code).toBe(1);
    expect(result.out).toEqual(BASE_OUTPUT);
    expect(result.err).toEqual([`github:resolve failed [REDIRECT_REFUSED]: ${message}`]);
    // Only the API was contacted: nothing went to the redirect target.
    expect(calls.every((call) => call.url.startsWith("https://api.github.com/"))).toBe(true);
    expectNoCanary(result);
  });

  it("follows only one redirect", async () => {
    const { fetch, calls } = fakeGitHub({
      codeload: redirectTo(`https://codeload.github.com/again?token=${CANARY_QUERY_VALUE}`, 301),
    });
    const result = await run(["octo/hello", "--archive"], fetch);

    expect(result.err).toEqual([
      "github:resolve failed [REDIRECT_REFUSED]: The archive host codeload.github.com answered with another redirect (HTTP 301); only one redirect is followed.",
    ]);
    expect(calls.filter((call) => call.url.startsWith("https://codeload"))).toHaveLength(1);
    expectNoCanary(result);
  });

  it("aborts at the cap while streaming, and accepts exactly the cap", async () => {
    // Positive control: exactly the cap passes.
    const exact = countingBody(4, 100);
    const ok = await run(
      ["octo/hello", "--archive"],
      fakeGitHub({ codeload: () => new Response(exact.body) }).fetch,
      {
        archiveMaxBytes: 400,
      },
    );

    expect(ok.code).toBe(0);
    expect(ok.out).toContain("archive bytes: 400 (cap 400; counted and discarded)");

    // One byte over: aborted as soon as the count passes the cap.
    const over = countingBody(1_000, 100);
    const result = await run(
      ["octo/hello", "--archive"],
      fakeGitHub({ codeload: () => new Response(over.body) }).fetch,
      {
        archiveMaxBytes: 399,
      },
    );

    expect(result.code).toBe(1);
    expect(result.err).toEqual([
      "github:resolve failed [RESPONSE_TOO_LARGE]: The archive exceeded 399 bytes; the download was aborted.",
    ]);
    expect(over.state.cancelled).toBe(true);
    expect(over.state.pulled).toBeLessThan(10);
  });

  it("refuses a declared Content-Length over the cap before reading", async () => {
    const big = countingBody(1_000, 100);
    const { fetch } = fakeGitHub({
      codeload: () => new Response(big.body, { headers: { "content-length": "100000" } }),
    });
    const result = await run(["octo/hello", "--archive"], fetch, { archiveMaxBytes: 1_000 });

    expect(result.err).toEqual([
      "github:resolve failed [RESPONSE_TOO_LARGE]: The archive exceeded 1000 bytes; the download was aborted.",
    ]);
    expect(big.state.pulled).toBeLessThanOrEqual(1);
  });

  it("never repeats a network error's message (it could quote the signed URL)", async () => {
    const { fetch } = fakeGitHub({
      codeload: (call) => {
        throw new Error(`fetch failed: ${call.url}`);
      },
    });
    const result = await run(["octo/hello", "--archive"], fetch);

    expect(result.err).toEqual([
      `github:resolve failed [NETWORK_ERROR]: The request to the archive host codeload.github.com for GET ${ARCHIVE_PATH} failed (network error).`,
    ]);
    expectNoCanary(result);
  });

  it("times out a redirect host that does not answer", async () => {
    const { fetch } = fakeGitHub({
      codeload: (call) =>
        new Promise((_resolve, reject) => {
          call.init.signal?.addEventListener("abort", () =>
            reject(new Error(`aborted ${call.url}`)),
          );
        }),
    });
    const result = await run(["octo/hello", "--archive"], fetch, {
      http: { fetch, now: () => NOW_MS, headersTimeoutMs: 20 },
    });

    expect(result.err).toEqual([
      `github:resolve failed [TIMEOUT]: the archive host codeload.github.com did not answer GET ${ARCHIVE_PATH} within 20 ms.`,
    ]);
    expectNoCanary(result);
  });

  it("reports an HTTP error from the archive host without the signed URL", async () => {
    const { fetch } = fakeGitHub({
      codeload: () => new Response(`denied ${SIGNED_URL}`, { status: 403 }),
    });
    const result = await run(["octo/hello", "--archive"], fetch);

    expect(result.err).toEqual([
      `github:resolve failed [HTTP_ERROR]: The archive host codeload.github.com answered GET ${ARCHIVE_PATH} with HTTP 403.`,
    ]);
    expectNoCanary(result);
  });

  it("reports a rate-limited archive request without retrying", async () => {
    const { fetch, calls } = fakeGitHub({
      tarball: () => jsonResponse(403, {}, { ...RATE_HEADERS, "x-ratelimit-remaining": "0" }),
    });
    const result = await run(["octo/hello", "--archive"], fetch);

    expect(result.err).toEqual([
      `github:resolve failed [RATE_LIMITED]: GitHub rate limit reached (resource core) on GET ${ARCHIVE_PATH}; retry after 0 s.`,
    ]);
    expect(calls.filter((call) => call.url.includes("/tarball/"))).toHaveLength(1);
  });
});
