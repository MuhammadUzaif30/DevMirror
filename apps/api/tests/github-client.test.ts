import { describe, expect, it } from "vitest";
import { createGitHubAppClient } from "../src/github/client.js";
import { GitHubError } from "../src/github/errors.js";
import type { FetchLike } from "../src/github/http.js";
import {
  type RecordedCall,
  jsonResponse,
  recordingFetch,
  rejectionOf,
  throwawayRsaKeyPair,
} from "./github-test-helpers.js";

const { privateKey } = throwawayRsaKeyPair();
const NOW_MS = Date.UTC(2026, 11, 13, 12, 0, 0);
// Canary installation tokens. One has GitHub's ghs_ shape, the other does
// not, so both the shape-based and the value-based redaction are exercised.
const CANARIES = ["ghs_CANARYinstallationTOKEN0123456789", "CANARY-plain-token-value-0123456789"];

const repositoryAnswer = {
  id: 1296269,
  full_name: "octo/hello",
  private: false,
  visibility: "public",
  default_branch: "main",
};

function mintAnswer(token: string) {
  return jsonResponse(201, {
    token,
    expires_at: new Date(NOW_MS + 3_600_000).toISOString(),
    permissions: { contents: "read", metadata: "read" },
  });
}

function client(fetch: FetchLike, log: string[] = []) {
  return createGitHubAppClient(
    { configured: true, appId: 1, installationId: 2, privateKey },
    {
      fetch,
      now: () => NOW_MS,
      sleep: async () => undefined,
      log: { warn: (line) => log.push(line) },
      maxResponseBytes: 4096,
    },
  );
}

/** Answers the mint with `token`, then the repository request with `answer`. */
function withToken(token: string, answer: (call: RecordedCall) => Response | Promise<Response>) {
  return recordingFetch((call) =>
    call.url.endsWith("/access_tokens") ? mintAnswer(token) : answer(call),
  );
}

describe("createGitHubAppClient.getRepository", () => {
  it("returns validated metadata, authenticated with the installation token", async () => {
    const { fetch, calls } = withToken(CANARIES[0] as string, () =>
      jsonResponse(200, repositoryAnswer, { "x-ratelimit-remaining": "4999" }),
    );
    const result = await client(fetch).getRepository("octo", "hello");

    expect(result.repository).toEqual({
      id: 1296269,
      fullName: "octo/hello",
      private: false,
      visibility: "public",
      defaultBranch: "main",
    });
    expect(result.rateLimit.remaining).toBe(4999);
    expect(calls.map((call) => call.url)).toEqual([
      "https://api.github.com/app/installations/2/access_tokens",
      "https://api.github.com/repos/octo/hello",
    ]);
    // Positive control for the canary test below: the token really is sent.
    expect(calls[1]?.headers.Authorization).toBe(`Bearer ${CANARIES[0]}`);
  });

  it("validates the names before minting or sending anything", async () => {
    const { fetch, calls } = withToken(CANARIES[0] as string, () =>
      jsonResponse(200, repositoryAnswer),
    );
    const error = await rejectionOf(client(fetch).getRepository("octo", ".."));

    expect((error as GitHubError).code).toBe("INVALID_REPOSITORY_NAME");
    expect(calls).toHaveLength(0);
  });

  it("refuses an answer that does not describe a repository", async () => {
    const { fetch } = withToken(CANARIES[0] as string, () =>
      jsonResponse(200, { ...repositoryAnswer, default_branch: 7 }),
    );
    const error = await rejectionOf(client(fetch).getRepository("octo", "hello"));

    expect((error as GitHubError).code).toBe("INVALID_RESPONSE");
    expect((error as Error).message).toBe(
      "GitHub's answer to GET /repos/octo/hello did not describe a repository.",
    );
  });

  it.each([
    ["missing", undefined],
    ["unknown", "secret"],
    ["not a string", 1],
  ])("refuses an answer whose visibility is %s", async (_case, visibility) => {
    const { fetch } = withToken(CANARIES[0] as string, () =>
      jsonResponse(200, { ...repositoryAnswer, visibility }),
    );
    const error = await rejectionOf(client(fetch).getRepository("octo", "hello"));

    expect((error as GitHubError).code).toBe("INVALID_RESPONSE");
  });

  // Every failure after the token is minted, each one carrying the token in
  // whatever the server or the network layer reports.
  const failures: [string, (token: string) => Response | Promise<Response>][] = [
    [
      "a network error quoting the header",
      (token) => {
        throw new Error(`write EPIPE; headers: { authorization: 'Bearer ${token}' }`);
      },
    ],
    [
      "a network error quoting the token",
      (token) => {
        throw new Error(`invalid character in header content ["${token}"]`);
      },
    ],
    [
      "a redirect to a URL with the token",
      (token) =>
        new Response(null, { status: 302, headers: { location: `https://x.example/?t=${token}` } }),
    ],
    ["an HTTP error echoing the token", (token) => jsonResponse(500, { echoed: token })],
    ["invalid JSON with the token", (token) => new Response(`{${token}`, { status: 200 })],
    [
      "an oversized body with the token",
      (token) => new Response(token.repeat(200), { status: 200 }),
    ],
    [
      "a rate limit (retried once, then refused)",
      (token) => jsonResponse(429, { token }, { "retry-after": "1" }),
    ],
    [
      "a repository answer with the token",
      (token) => jsonResponse(200, { ...repositoryAnswer, full_name: token, id: "x" }),
    ],
  ];

  it.each(CANARIES)("never puts the token %s in an error or log line", async (canary) => {
    const texts: string[] = [];
    const log: string[] = [];

    for (const [, failure] of failures) {
      const { fetch } = withToken(canary, () => failure(canary));
      const error = await rejectionOf(client(fetch, log).getRepository("octo", "hello"));

      expect(error).toBeInstanceOf(GitHubError);
      texts.push(
        (error as Error).message,
        String(error),
        JSON.stringify(error),
        (error as Error).stack ?? "",
      );
    }

    expect(texts).toHaveLength(failures.length * 4);
    expect(log).toHaveLength(1);
    for (const text of [...texts, ...log]) {
      expect(text).not.toContain(canary);
    }
    // The credential was really present in what was reported, and removed.
    expect(texts.join("\n")).toContain("[REDACTED]");
  });
});
