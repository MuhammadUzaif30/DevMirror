import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { GitHubError } from "../src/github/errors.js";
import { createSourceCache } from "../src/source/cache.js";
import {
  GITHUB_REQUESTS_RESERVED,
  SOURCE_CONCURRENCY,
  SOURCE_REQUESTS_PER_MINUTE,
  type SourceServiceOptions,
  createSourceService,
} from "../src/source/service.js";
import type { SourceFile } from "../src/source/store.js";

const REQUEST = {
  userId: "00000000-0000-4000-8000-000000000001",
  runId: "00000000-0000-4000-8000-000000000002",
  fileId: "00000000-0000-4000-8000-000000000003",
};
// Words that must never reach a log line or an answer other than the file itself.
const TEXT = "export const CANARY_SOURCE = 1;\n";
const FILE: SourceFile = {
  repositoryId: "00000000-0000-4000-8000-000000000004",
  gitHubId: "1296269",
  fullName: "Octo/CANARY-name",
  commitSha: "a".repeat(40),
  path: "src/CANARY path.ts",
  contentHash: createHash("sha256").update(TEXT).digest("hex"),
};
const PUBLIC = {
  id: 1296269,
  fullName: "octo/canary-NAME",
  private: false,
  visibility: "public",
  defaultBranch: "main",
};

function setup(options: Partial<SourceServiceOptions> = {}) {
  let time = 1_000_000;
  const now = () => time;
  const file = vi.fn(async (): Promise<SourceFile | undefined> => FILE);
  const getRepository = vi.fn<
    (
      owner: string,
      name: string,
      signal?: AbortSignal,
    ) => Promise<{
      repository: typeof PUBLIC;
      rateLimit: { remaining?: number; resetEpochSeconds?: number };
    }>
  >(async () => ({ repository: PUBLIC, rateLimit: { remaining: 4_999 } }));
  const getFile = vi.fn(async () => Buffer.from(TEXT));
  const log = vi.fn();
  const record = vi.fn<(request: unknown, requests: number) => Promise<void>>(
    async () => undefined,
  );
  const cache = createSourceCache({ now });
  const read = createSourceService({
    store: { file },
    cache,
    gitHub: { getRepository, getFile } as unknown as SourceServiceOptions["gitHub"],
    record,
    now,
    log: { error: log },
    ...options,
  });
  const ask = (request = REQUEST, signal = new AbortController().signal) => read(request, signal);
  return {
    ask,
    file,
    getRepository,
    getFile,
    log,
    record,
    cache,
    pass: (milliseconds: number) => (time += milliseconds),
  };
}

const error = (code: string) => expect.objectContaining({ kind: "error", code });
const http = (status: number, code: "HTTP_ERROR" | "REDIRECT_REFUSED" = "HTTP_ERROR") =>
  new GitHubError(code, "CANARY message of GitHub", { status });

describe("reading a source file", () => {
  it("reads the path and the commit of the database, and says whether it is the same content", async () => {
    const t = setup();
    expect(await t.ask()).toEqual({ kind: "ok", bytes: Buffer.from(TEXT), matches: true });
    expect(t.file).toHaveBeenCalledWith(REQUEST);
    expect(t.getRepository).toHaveBeenCalledWith("Octo", "CANARY-name", expect.anything());
    expect(t.getFile).toHaveBeenCalledWith(
      "Octo",
      "CANARY-name",
      FILE.commitSha,
      FILE.path,
      expect.objectContaining({ maxBytes: 1_000_000 }),
    );
    expect(t.record).toHaveBeenCalledWith(REQUEST, 2);

    t.file.mockResolvedValue({ ...FILE, path: "other.ts", contentHash: "0".repeat(64) });
    expect(await t.ask()).toMatchObject({ kind: "ok", matches: false });
    expect(t.log).not.toHaveBeenCalled();
  });

  it("asks GitHub nothing about a file that is not the user's", async () => {
    const t = setup();
    t.file.mockResolvedValue(undefined);
    expect(await t.ask()).toEqual({ kind: "error", code: "NOT_FOUND" });
    expect(t.getRepository).not.toHaveBeenCalled();
    expect(t.record).not.toHaveBeenCalled();
  });

  it.each([
    ["replaced by another one of the same name", { id: 5 }],
    ["private", { private: true }],
    ["private by its visibility only", { visibility: "private" }],
    ["internal", { visibility: "internal" }],
    ["of unknown visibility", { visibility: undefined }],
    ["renamed", { fullName: "octo/other" }],
  ])("a repository that is %s: no source, and nothing is kept", async (_what, change) => {
    const t = setup();
    // In the cache, from when it was still fine.
    expect(await t.ask()).toMatchObject({ kind: "ok" });
    expect(t.cache.size()).toBeGreaterThan(0);

    t.getRepository.mockResolvedValue({
      repository: { ...PUBLIC, ...change } as typeof PUBLIC,
      rateLimit: {},
    });
    expect(await t.ask()).toEqual(error("SOURCE_UNAVAILABLE"));
    expect(t.getFile).toHaveBeenCalledTimes(1);
    expect(t.cache.size()).toBe(0);
  });

  it.each([
    ["deleted, or private", http(404), "SOURCE_UNAVAILABLE"],
    ["renamed: GitHub redirects", http(301, "REDIRECT_REFUSED"), "SOURCE_UNAVAILABLE"],
    ["blocked", http(451), "SOURCE_UNAVAILABLE"],
    ["refused", http(403), "SOURCE_UNAVAILABLE"],
    ["down", http(502), "GITHUB_UNAVAILABLE"],
    ["not reachable", new GitHubError("NETWORK_ERROR", "x"), "GITHUB_UNAVAILABLE"],
    ["slow", new GitHubError("TIMEOUT", "x"), "GITHUB_UNAVAILABLE"],
    ["not letting us in", http(401), "GITHUB_AUTH_FAILED"],
    ["something unknown", new Error("CANARY"), "SOURCE_OFFLINE"],
  ])("GitHub's answer for the repository: %s", async (_what, failure, code) => {
    const t = setup();
    expect(await t.ask()).toMatchObject({ kind: "ok" });
    t.getRepository.mockRejectedValue(failure);
    // Although the file is in the cache.
    expect(await t.ask()).toEqual(error(code));
    expect(t.getFile).toHaveBeenCalledTimes(1);
    expect(t.log).toHaveBeenCalledTimes(1);
    expect(t.log.mock.calls[0]?.[0]).toMatch(
      new RegExp(`^DevMirror worker: source of analysis ${REQUEST.runId}: [A-Za-z_ ()]+\\.$`),
    );
    expect(JSON.stringify(t.log.mock.calls)).not.toMatch(/CANARY/i);
  });

  it("passes on when a rate limit ends, and leaves the last requests to the analyses", async () => {
    const t = setup();
    t.getRepository.mockRejectedValueOnce(
      new GitHubError("RATE_LIMITED", "x", { retryAfterMs: 7_000 }),
    );
    expect(await t.ask()).toEqual({
      kind: "error",
      code: "GITHUB_RATE_LIMITED",
      retryAfterMs: 7_000,
    });

    const left = (remaining: number) =>
      t.getRepository.mockResolvedValueOnce({
        repository: PUBLIC,
        rateLimit: { remaining, resetEpochSeconds: 1_100 },
      });
    left(GITHUB_REQUESTS_RESERVED);
    expect(await t.ask()).toMatchObject({ kind: "ok" });
    // One less: the file in the cache is still shown this time, another one is not.
    left(GITHUB_REQUESTS_RESERVED - 1);
    expect(await t.ask()).toMatchObject({ kind: "ok" });
    t.getRepository.mockClear();
    const limited = { kind: "error", code: "GITHUB_RATE_LIMITED" };
    expect(await t.ask()).toEqual({ ...limited, retryAfterMs: 100_000 });
    // GitHub is not even asked about the repository until its hour is over.
    t.pass(99_999);
    expect(await t.ask()).toEqual({ ...limited, retryAfterMs: 1 });
    expect(t.getRepository).not.toHaveBeenCalled();
    t.pass(1);
    // Without a time of GitHub's: a minute. Not in the cache: not fetched.
    t.file.mockResolvedValue({ ...FILE, path: "other.ts" });
    t.getRepository.mockResolvedValueOnce({ repository: PUBLIC, rateLimit: { remaining: 0 } });
    expect(await t.ask()).toEqual({ ...limited, retryAfterMs: 60_000 });
    expect(t.getFile).toHaveBeenCalledTimes(1);
  });

  it("only text: other content and larger files have their own answer", async () => {
    const t = setup();
    t.getFile.mockResolvedValue(Buffer.from([0x61, 0xff, 0xfe]));
    expect(await t.ask()).toEqual(error("SOURCE_NOT_TEXT"));
    const other = setup();
    other.getFile.mockRejectedValue(new GitHubError("RESPONSE_TOO_LARGE", "x"));
    expect(await other.ask()).toEqual(error("SOURCE_TOO_LARGE"));
  });

  it("without a GitHub App it says so", async () => {
    const t = setup({ gitHub: undefined });
    expect(await t.ask()).toEqual(error("GITHUB_NOT_CONFIGURED"));
  });

  it("60 requests in a minute for each user, counted before anything else", async () => {
    const t = setup();
    for (let i = 0; i < SOURCE_REQUESTS_PER_MINUTE; i += 1) {
      expect(await t.ask()).toMatchObject({ kind: "ok" });
      t.pass(100);
    }
    t.file.mockClear();
    expect(await t.ask()).toEqual({
      kind: "error",
      code: "SOURCE_LIMIT_REACHED",
      retryAfterMs: 54_000,
    });
    expect(t.file).not.toHaveBeenCalled();
    // Another user has their own limit.
    expect(await t.ask({ ...REQUEST, userId: REQUEST.fileId })).toMatchObject({ kind: "ok" });
    t.pass(54_000);
    expect(await t.ask()).toMatchObject({ kind: "ok" });
    expect(await t.ask()).toEqual(error("SOURCE_LIMIT_REACHED"));
  });

  it("a few at a time for all users together; the next one is told to come back", async () => {
    const t = setup();
    let finish: (() => void) | undefined;
    const held = new Promise<void>((resolve) => (finish = resolve));
    t.getFile.mockImplementation(async () => {
      await held;
      return Buffer.from(TEXT);
    });
    const open = Array.from({ length: SOURCE_CONCURRENCY }, () => t.ask());
    expect(await t.ask({ ...REQUEST, userId: REQUEST.fileId })).toEqual(error("SOURCE_BUSY"));
    finish?.();
    expect(await Promise.all(open)).toEqual(
      Array(SOURCE_CONCURRENCY).fill(expect.objectContaining({ kind: "ok" })),
    );
    expect(await t.ask()).toMatchObject({ kind: "ok" });
  });

  it("ends after its time, or when nobody waits any more, also if GitHub never answers", async () => {
    const t = setup({ timeoutMs: 30 });
    t.getRepository.mockReturnValue(new Promise(() => undefined));
    expect(await t.ask()).toEqual(error("GITHUB_UNAVAILABLE"));
    // The signal that the client gets ends its own request as well.
    expect(t.getRepository.mock.calls[0]?.[2]?.aborted).toBe(true);

    const gone = new AbortController();
    const other = setup();
    other.getRepository.mockReturnValue(new Promise(() => undefined));
    const answer = other.ask(REQUEST, gone.signal);
    gone.abort();
    expect(await answer).toMatchObject({ kind: "error" });
    expect(other.log).not.toHaveBeenCalled();
    // Every place is free again.
    other.getRepository.mockResolvedValue({ repository: PUBLIC, rateLimit: {} });
    expect(
      await Promise.all(Array.from({ length: SOURCE_CONCURRENCY }, () => other.ask())),
    ).toEqual(Array(SOURCE_CONCURRENCY).fill(expect.objectContaining({ kind: "ok" })));
  });

  it("asks for a file again only after 15 minutes, but for the rights every time", async () => {
    const t = setup();
    await t.ask();
    t.pass(15 * 60_000 - 1);
    expect(await t.ask()).toMatchObject({ kind: "ok", matches: true });
    expect([t.file, t.getRepository, t.getFile].map((f) => f.mock.calls.length)).toEqual([2, 2, 1]);
    expect(t.record).toHaveBeenLastCalledWith(REQUEST, 1);

    t.file.mockResolvedValueOnce(undefined);
    expect(await t.ask()).toEqual(error("NOT_FOUND"));
    t.pass(1);
    await t.ask();
    expect(t.getFile).toHaveBeenCalledTimes(2);
  });

  it("a database that fails or hangs is not GitHub's fault", async () => {
    const t = setup({ timeoutMs: 30 });
    t.file.mockRejectedValueOnce(new Error("CANARY"));
    expect(await t.ask()).toEqual(error("SOURCE_OFFLINE"));
    t.file.mockReturnValue(new Promise(() => undefined));
    expect(await t.ask()).toEqual(error("SOURCE_OFFLINE"));
    expect(JSON.stringify(t.log.mock.calls)).not.toMatch(/CANARY/);
  });

  it("an answer does not depend on the usage record", async () => {
    const t = setup({ record: () => Promise.reject(new Error("no database")) });
    expect(await t.ask()).toMatchObject({ kind: "ok" });
  });
});

describe("the cache", () => {
  const key = (path: string, repositoryId = "r", commitSha = "c") => ({
    repositoryId,
    commitSha,
    path,
  });
  // The rest of the 100 bytes of an entry is its name.
  const entry = (name: string) => Buffer.alloc(100 - JSON.stringify(["r", "c", name]).length);

  it("one entry for each repository, commit and path", () => {
    const cache = createSourceCache();
    cache.set(key("a"), Buffer.from("1"));
    expect(cache.get(key("a"))?.toString()).toBe("1");
    expect(cache.get(key("b"))).toBeUndefined();
    expect(cache.get(key("a", "other"))).toBeUndefined();
    expect(cache.get(key("a", "r", "other"))).toBeUndefined();
    // No way to write one key as another.
    cache.set(key('a","b', "r", "c"), Buffer.from("2"));
    expect(cache.get(key("b", "r", 'c","a'))).toBeUndefined();
  });

  it("never holds more than its limit: what was not used for the longest time goes first", () => {
    const cache = createSourceCache({ maxBytes: 300 });
    for (const name of ["a", "b", "c"]) cache.set(key(name), entry(name));
    expect(cache.size()).toBe(300);
    cache.get(key("a"));
    cache.set(key("d"), entry("d"));
    expect(cache.size()).toBe(300);
    expect(["a", "b", "c", "d"].filter((name) => cache.get(key(name)))).toEqual(["a", "c", "d"]);
    // Again the same one: not counted twice. One that can never fit: not kept.
    cache.set(key("d"), entry("d"));
    expect(cache.size()).toBe(300);
    cache.set(key("e"), Buffer.alloc(301));
    expect([cache.get(key("e")), cache.size()]).toEqual([undefined, 300]);
  });

  it("forgets by time, also when nobody asks, and by repository", () => {
    vi.useFakeTimers();
    try {
      const cache = createSourceCache({ ttlMs: 1_000 });
      cache.set(key("a"), entry("a"));
      vi.advanceTimersByTime(999);
      expect(cache.get(key("a"))).toBeDefined();
      // Reading it did not make it last longer.
      vi.advanceTimersByTime(1);
      expect(cache.size()).toBe(0);
      cache.set(key("a"), entry("a"));
      cache.set(key("a", "other"), entry("a"));
      cache.forget("r");
      expect([cache.get(key("a")), !!cache.get(key("a", "other"))]).toEqual([undefined, true]);
    } finally {
      vi.useRealTimers();
    }
  });
});
