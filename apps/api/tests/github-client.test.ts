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

describe("a token GitHub no longer accepts", () => {
  const SHA = "a".repeat(40);

  /** Mints "token-1", "fake-installation-token-2", ...; `accepts` decides which one works. */
  function rejecting(accepts: (token: string) => boolean, answer: () => Response) {
    let mints = 0;
    return recordingFetch((call) => {
      if (call.url.endsWith("/access_tokens")) {
        mints += 1;
        return mintAnswer(`fake-installation-token-${mints}`);
      }
      const token = String((call.headers as Record<string, string>).Authorization).split(" ")[1];
      return accepts(token as string)
        ? answer()
        : jsonResponse(401, { message: "Bad credentials" });
    });
  }

  it("is dropped, and the request repeated once with a new one", async () => {
    const { fetch, calls } = rejecting(
      (token) => token === "fake-installation-token-2",
      () => jsonResponse(200, repositoryAnswer),
    );
    const github = client(fetch);
    expect((await github.getRepository("octo", "hello")).repository.id).toBe(1296269);
    // The new token stays in use.
    await github.getRepository("octo", "hello");
    expect(calls.filter((call) => call.url.endsWith("/access_tokens"))).toHaveLength(2);
    expect(calls).toHaveLength(5);
  });

  it("fails after the second refusal; there is no further attempt", async () => {
    const { fetch, calls } = rejecting(
      () => false,
      () => jsonResponse(200, repositoryAnswer),
    );
    const error = await rejectionOf(client(fetch).getRepository("octo", "hello"));
    expect(error).toMatchObject({ code: "HTTP_ERROR", status: 401 });
    expect(calls).toHaveLength(4);
  });

  it("streams an archive after the refusal, exactly once", async () => {
    const { fetch } = rejecting(
      (token) => token === "fake-installation-token-2",
      () => new Response("archive"),
    );
    let consumed = 0;
    const text = await client(fetch).streamArchive(
      "octo",
      "hello",
      SHA,
      { maxBytes: 100, signal: new AbortController().signal },
      async (body) => {
        consumed += 1;
        const parts: Uint8Array[] = [];
        for await (const chunk of body) parts.push(chunk);
        return Buffer.concat(parts).toString();
      },
    );
    expect([text, consumed]).toEqual(["archive", 1]);
  });

  it("marks a failed login, so that it is never taken for a missing repository", async () => {
    const { fetch } = recordingFetch(() => jsonResponse(404, { message: "Not Found" }));
    const error = await rejectionOf(client(fetch).getRepository("octo", "hello"));
    expect(error).toMatchObject({ status: 404, duringMint: true });
  });
});

describe("streamArchive", () => {
  const SHA = "a".repeat(40);
  const open = (
    body: ReadableStream<Uint8Array>,
    options: { maxBytes?: number; signal?: AbortSignal },
  ) => {
    const { fetch } = withToken("fake-installation-token", () => new Response(body));
    return (consume: (chunks: AsyncIterable<Uint8Array>) => Promise<unknown>) =>
      client(fetch).streamArchive(
        "octo",
        "hello",
        SHA,
        { maxBytes: 1_000, signal: new AbortController().signal, ...options },
        consume,
      );
  };
  /** 100 bytes per read, far more than any cap here; counts the reads. */
  function endless() {
    const state = { reads: 0, cancelled: false };
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          state.reads += 1;
          controller.enqueue(new Uint8Array(100));
          if (state.reads === 1_000) controller.close();
        },
        cancel() {
          state.cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    return { state, body };
  }
  const drain = async (chunks: AsyncIterable<Uint8Array>) => {
    for await (const chunk of chunks) void chunk;
  };

  it("stops an endless download at the cap", async () => {
    const { body, state } = endless();
    const error = await rejectionOf(open(body, { maxBytes: 1_000 })(drain));
    expect(error).toMatchObject({ code: "RESPONSE_TOO_LARGE" });
    expect(state).toEqual({ reads: 11, cancelled: true });
  });

  it("reads only as fast as the consumer", async () => {
    const { body, state } = endless();
    await open(
      body,
      {},
    )(async (chunks) => {
      const iterator = chunks[Symbol.asyncIterator]();
      await iterator.next();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(state.reads).toBe(1);
      await iterator.return?.();
    });
    expect(state.cancelled).toBe(true);
  });

  it("ends a stalled download at once, with the reason of the abort", async () => {
    // Like the real fetch: the body fails when the request's signal aborts.
    const fetch: FetchLike = async (url, init) =>
      url.endsWith("/access_tokens")
        ? mintAnswer("fake-installation-token")
        : new Response(
            new ReadableStream({
              start(controller) {
                init.signal?.addEventListener("abort", () =>
                  controller.error(new Error("fetch aborted")),
                );
              },
            }),
          );
    const controller = new AbortController();
    const reason = new Error("cancelled by the test");
    const running = client(fetch).streamArchive(
      "octo",
      "hello",
      SHA,
      { maxBytes: 1_000, signal: controller.signal },
      drain,
    );
    setTimeout(() => controller.abort(reason), 20);
    expect(await rejectionOf(running)).toBe(reason);
  });

  it("does not start with a signal that is already aborted", async () => {
    const { body, state } = endless();
    const reason = new Error("already over");
    expect(await rejectionOf(open(body, { signal: AbortSignal.abort(reason) })(drain))).toBe(
      reason,
    );
    expect(state.reads).toBe(0);
  });
});

describe("createGitHubAppClient.getFile", () => {
  const SHA = "a".repeat(40);
  const RAW = { "content-type": "application/vnd.github.raw+json; charset=utf-8" };
  const read = (fetch: FetchLike, path = "src/a.ts", maxBytes = 100) =>
    client(fetch).getFile("octo", "hello", SHA, path, {
      maxBytes,
      signal: new AbortController().signal,
    });
  const answering = (body: Buffer | string, headers: Record<string, string> = RAW, status = 200) =>
    withToken(CANARIES[0] as string, () => new Response(body, { status, headers }));

  it("the bytes of one file at one commit, with the installation token, without redirects", async () => {
    const bytes = Buffer.from([0x00, 0xff, 0x0a, 0x7b]);
    const { fetch, calls } = answering(bytes);
    expect(await read(fetch)).toEqual(bytes);
    expect(calls[1]?.url).toBe(
      `https://api.github.com/repos/octo/hello/contents/src/a.ts?ref=${SHA}`,
    );
    expect(calls[1]?.headers).toMatchObject({
      Accept: "application/vnd.github.raw+json",
      Authorization: `Bearer ${CANARIES[0]}`,
    });
    expect(calls[1]?.init.redirect).toBe("manual");
  });

  it("no name can leave its place in the URL", async () => {
    const { fetch, calls } = answering("x");
    const names = ["a b?ref=x#y", "100%/..x/%2e%2e", "[id]/(group)/it's*!.ts", "ü/\n\\/\u202e.ts"];
    for (const name of names) await read(fetch, name);
    const urls = calls
      .filter(({ url }) => url.includes("/contents/"))
      .map(({ url }) => new URL(url));
    expect(urls).toHaveLength(names.length);
    urls.forEach((url, i) => {
      expect(url.search).toBe(`?ref=${SHA}`);
      expect(url.hash).toBe("");
      const segments = url.pathname.replace("/repos/octo/hello/contents/", "").split("/");
      expect(segments.map(decodeURIComponent).join("/")).toBe(names[i]);
      expect(url.pathname).toMatch(/^[A-Za-z0-9._~%/-]+$/);
    });
  });

  it.each(["..", "a/../b", "./a", "a//b", "/a", "a/", "", "a".repeat(1_025)])(
    "refuses the path %j before any request",
    async (path) => {
      const { fetch, calls } = answering("x");
      expect(await rejectionOf(read(fetch, path))).toMatchObject({ code: "INVALID_REQUEST" });
      expect(calls).toEqual([]);
    },
  );

  it("refuses a folder's list, a redirect and more than the given size", async () => {
    const list = answering("[]", { "content-type": "application/json; charset=utf-8" });
    expect(await rejectionOf(read(list.fetch))).toMatchObject({ code: "INVALID_RESPONSE" });
    const moved = answering("x", { ...RAW, location: "https://attacker.example.test/" }, 302);
    expect(await rejectionOf(read(moved.fetch))).toMatchObject({ code: "REDIRECT_REFUSED" });
    expect(moved.calls).toHaveLength(2);
    expect(await read(answering("a".repeat(100)).fetch)).toHaveLength(100);
    expect(await rejectionOf(read(answering("a".repeat(101)).fetch))).toMatchObject({
      code: "RESPONSE_TOO_LARGE",
    });
  });
});
