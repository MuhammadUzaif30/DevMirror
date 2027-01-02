import { DelayedError, UnrecoverableError, WaitingError } from "bullmq";
import { describe, expect, it, vi } from "vitest";
import { type AnalysisRunnerOptions, createAnalysisRunner } from "../src/analysis/run.js";
import type { AnalysisStore, ClaimedRun } from "../src/analysis/store.js";
import { GitHubError } from "../src/github/errors.js";
import { describeJobFailure } from "../src/jobs/processors.js";
import type { ScanResult } from "../src/scanner/client.js";
import { ScanError } from "../src/scanner/errors.js";
import { SCAN_LIMITS } from "../src/scanner/limits.js";
import type { SymbolFact } from "../src/scanner/symbols.js";

const RUN_ID = "00000000-0000-4000-8000-0000000000aa";
const SHA = "a".repeat(40);
const result = {
  files: [],
  summary: { files: 0, entries: 1, commitVerified: true },
  parse: { symbols: 3 },
} as unknown as ScanResult;
const never = () => new Promise<never>(() => undefined);
/** Rejects with the abort's reason, like the real client and scanner. */
const untilAborted = (signal?: AbortSignal) =>
  new Promise<never>((_resolve, reject) =>
    signal?.addEventListener("abort", () => reject(signal.reason)),
  );

function setup({
  starts = 1,
  store: storeOverrides = {},
  gitHub: gitHubOverrides = {},
  ...options
}: {
  starts?: number;
  store?: Partial<AnalysisStore>;
  gitHub?: Partial<NonNullable<AnalysisRunnerOptions["gitHub"]>>;
} & Partial<Omit<AnalysisRunnerOptions, "store" | "gitHub">> = {}) {
  const run: ClaimedRun = {
    runId: RUN_ID,
    claim: 1,
    starts,
    userId: "user",
    requestedName: "Typed/Name",
  };
  const store = {
    claim: vi.fn(async () => run as ClaimedRun | undefined),
    check: vi.fn(async () => "ok" as const),
    setStage: vi.fn(async () => true),
    confirmRepository: vi.fn(async () => "repository"),
    reuse: vi.fn(async () => false),
    publish: vi.fn(async () => true),
    fail: vi.fn(async () => true),
    retryLater: vi.fn(async () => true),
    waitForRateLimit: vi.fn(async () => true),
    requeueForShutdown: vi.fn(async () => true),
    recordGitHubRequests: vi.fn(async () => undefined),
    ...storeOverrides,
  } as unknown as AnalysisStore;
  const gitHub = {
    authenticate: vi.fn(async () => undefined),
    getRepository: vi.fn(async () => ({
      repository: {
        id: 7,
        fullName: "real/name",
        private: false,
        visibility: "public",
        defaultBranch: "main",
      },
      rateLimit: {},
    })),
    getBranchHead: vi.fn(async () => ({ sha: SHA, rateLimit: {} })),
    streamArchive: vi.fn((_o, _r, _s, _options, consume: (body: unknown) => unknown) =>
      consume("body"),
    ),
    ...gitHubOverrides,
  } as unknown as NonNullable<AnalysisRunnerOptions["gitHub"]>;
  const lines: string[] = [];
  const log = {
    info: (line: string) => lines.push(line),
    error: (line: string) => lines.push(line),
  };
  const scan = vi.fn(async () => result);
  const runner = createAnalysisRunner({
    store,
    gitHub,
    scan,
    limits: SCAN_LIMITS,
    random: () => 0,
    cancelPollMs: 5,
    log,
    ...options,
  });
  const job = {
    data: { runId: RUN_ID } as unknown,
    moveToDelayed: vi.fn(async () => undefined),
    moveToWait: vi.fn(async () => undefined),
  };

  return { runner, store, gitHub, scan, job, lines, run };
}

describe("one analysis", () => {
  it("checks the repository, scans the recorded commit and publishes", async () => {
    const t = setup();
    await t.runner.process(t.job, "token");

    expect(t.gitHub.getRepository).toHaveBeenCalledWith("Typed", "Name", expect.anything());
    expect(t.store.confirmRepository).toHaveBeenCalledWith(
      t.run,
      { gitHubId: 7, fullName: "real/name", defaultBranch: "main", commitSha: SHA },
      "scan-10",
    );
    expect(t.scan).toHaveBeenCalledWith(
      expect.objectContaining({ source: "body", commitSha: SHA, timeoutMs: 200_000 }),
    );
    expect(t.store.publish).toHaveBeenCalledWith(t.run, result, expect.any(AbortSignal));
    expect(t.job.moveToDelayed).not.toHaveBeenCalled();
    // IDs, counts and codes only: never the repository's name.
    expect(t.lines.join("\n")).not.toMatch(/real|name|Typed/i);
  });

  it("again: the commit of the earlier result, never the latest one or a reused result", async () => {
    const earlier = "b".repeat(40);
    const t = setup({ store: { reuse: vi.fn(async () => true) } });
    t.run.replaces = { commitSha: earlier, branch: "old" };
    await t.runner.process(t.job, "token");
    expect(t.gitHub.getBranchHead).not.toHaveBeenCalled();
    expect(t.store.reuse).not.toHaveBeenCalled();
    expect(t.store.confirmRepository).toHaveBeenCalledWith(
      t.run,
      expect.objectContaining({ commitSha: earlier }),
      "scan-10",
    );
    expect(t.scan).toHaveBeenCalledWith(expect.objectContaining({ commitSha: earlier }));
    expect(t.store.publish).toHaveBeenCalledTimes(1);
  });

  it("never logs a name found in the code, whether it works or fails", async () => {
    const canary = "canarySymbol";
    const found: SymbolFact = {
      kind: "function",
      name: canary,
      qualifiedName: canary,
      startLine: 1,
      endLine: 1,
      parent: null,
      exported: true,
    };
    const scanned: ScanResult = {
      ...result,
      files: [
        {
          path: "a.ts",
          language: "TypeScript",
          sha256: "0".repeat(64),
          size: 9,
          lines: 1,
          generated: false,
          parse: "parsed",
          symbols: [found],
        },
      ],
      parse: { ...result.parse, symbols: 1 },
    };
    const lines: string[] = [];

    for (const publish of [
      async () => true,
      async () => false,
      // Like PostgreSQL's errors, which quote the row.
      () =>
        Promise.reject(
          Object.assign(new Error(`invalid: ${canary}`), {
            code: "23514",
            detail: `Failing row contains (${canary}).`,
          }),
        ),
    ]) {
      const scan = vi.fn(async () => scanned);
      const t = setup({ store: { publish }, scan });
      await t.runner.process(t.job).catch((error: unknown) => {
        lines.push(describeJobFailure("analysis", { id: RUN_ID, attemptsMade: 1 }, error as Error));
      });
      expect(scan).toHaveBeenCalled();
      lines.push(...t.lines);
    }

    expect(lines).toEqual([
      expect.stringMatching(/completed .*1 symbols/),
      expect.stringMatching(/another worker/),
      `DevMirror worker: job analysis/${RUN_ID} failed (attempt 1, Error).`,
    ]);
    expect(lines.join("\n")).not.toContain(canary);
  });

  it("does not download anything when the commit was analyzed before", async () => {
    const t = setup({ store: { reuse: async () => true } });
    await t.runner.process(t.job);
    expect(t.gitHub.streamArchive).not.toHaveBeenCalled();
    expect(t.store.publish).not.toHaveBeenCalled();
  });

  it.each([
    ["private", { private: true, visibility: "private" }],
    ["internal", { private: false, visibility: "internal" }],
  ])("answers a repository that is %s like a missing one", async (_name, fields) => {
    const t = setup({
      gitHub: {
        getRepository: async () =>
          ({
            repository: { id: 7, fullName: "real/name", defaultBranch: "main", ...fields },
          }) as never,
      },
    });
    await t.runner.process(t.job);
    expect(t.store.fail).toHaveBeenCalledWith(t.run, "REPOSITORY_NOT_FOUND");
    expect(t.store.confirmRepository).not.toHaveBeenCalled();
  });

  it("fails with a fixed code when GitHub is not configured, without any request", async () => {
    const t = setup();
    const runner = createAnalysisRunner({
      store: t.store,
      gitHub: undefined,
      scan: t.scan,
      limits: SCAN_LIMITS,
      log: { info: () => undefined, error: () => undefined },
    });
    await runner.process(t.job);
    expect(t.store.fail).toHaveBeenCalledWith(t.run, "GITHUB_NOT_CONFIGURED");
    expect(t.job.moveToDelayed).not.toHaveBeenCalled();
  });

  it("refuses job data that is not a run ID, and does nothing for a run it cannot claim", async () => {
    const t = setup({ store: { claim: async () => undefined } });

    for (const data of [undefined, {}, { runId: 5 }, { runId: "x" }, { runId: RUN_ID + "0" }]) {
      await expect(t.runner.process({ ...t.job, data })).rejects.toBeInstanceOf(UnrecoverableError);
    }

    await t.runner.process(t.job);
    expect(t.gitHub.authenticate).not.toHaveBeenCalled();
  });
});

describe("failures", () => {
  const failing = (error: Error, starts = 1, store: Partial<AnalysisStore> = {}) =>
    setup({ starts, store, scan: () => Promise.reject(error) });

  it.each([
    [1, 1_000],
    [2, 2_000],
  ])("start %i: a crashed scanner is retried after %i ms", async (starts, delayMs) => {
    const t = failing(new ScanError("SCANNER_FAILED"), starts);
    const before = Date.now();
    await expect(t.runner.process(t.job, "token")).rejects.toBeInstanceOf(DelayedError);
    expect(t.store.retryLater).toHaveBeenCalledWith(t.run, delayMs);
    const [timestamp, token] = t.job.moveToDelayed.mock.calls[0] as unknown as [number, string];
    expect(timestamp).toBeGreaterThanOrEqual(before + delayMs);
    expect(token).toBe("token");
  });

  it("the third start is the last", async () => {
    const t = failing(new ScanError("SCANNER_FAILED"), 3);
    await t.runner.process(t.job);
    expect(t.store.fail).toHaveBeenCalledWith(t.run, "SCANNER_FAILED");
    expect(t.store.retryLater).not.toHaveBeenCalled();
  });

  it("a limit is final at once", async () => {
    const t = failing(new ScanError("ARCHIVE_TOO_LARGE"));
    await t.runner.process(t.job);
    expect(t.store.fail).toHaveBeenCalledWith(t.run, "ARCHIVE_TOO_LARGE");
  });

  it("a rate limit waits as long as GitHub asks, without using a start", async () => {
    const t = failing(new GitHubError("RATE_LIMITED", "x", { retryAfterMs: 90_000 }), 3);
    await expect(t.runner.process(t.job)).rejects.toBeInstanceOf(DelayedError);
    expect(t.store.waitForRateLimit).toHaveBeenCalledWith(t.run, 90_000);
    expect(t.store.retryLater).not.toHaveBeenCalled();
  });

  it("a rate limit beyond the total wait fails and says when to try again", async () => {
    const t = failing(new GitHubError("RATE_LIMITED", "x", { retryAfterMs: 3_000_000 }), 1, {
      waitForRateLimit: async () => false,
    });
    await t.runner.process(t.job);
    expect(t.store.fail).toHaveBeenCalledWith(t.run, "GITHUB_RATE_LIMITED", 3_000_000);
  });

  it("a database failure is left to BullMQ", async () => {
    const lost = Object.assign(new Error("x"), { code: "57P01" });
    const t = setup({ store: { publish: () => Promise.reject(lost) } });
    await expect(t.runner.process(t.job)).rejects.toBe(lost);
    expect(t.store.fail).not.toHaveBeenCalled();
  });

  it("an unexpected error at the last start ends the run", async () => {
    const t = setup({ starts: 3, store: { publish: () => Promise.reject(new Error("bug")) } });
    await expect(t.runner.process(t.job)).rejects.toThrow("bug");
    expect(t.store.fail).toHaveBeenCalledWith(t.run, "INTERNAL_ERROR");
  });
});

describe("stopping an analysis", () => {
  it("ends at the deadline, even if GitHub's token request hangs", async () => {
    const t = setup({ gitHub: { authenticate: never }, jobTimeoutMs: 20 });
    await t.runner.process(t.job);
    expect(t.store.fail).toHaveBeenCalledWith(t.run, "TIMED_OUT");
  });

  it("ends a scan within a poll of the cancellation and publishes nothing", async () => {
    const t = setup({
      store: { check: async () => "cancelled" as const },
      scan: ({ signal }) => untilAborted(signal),
    });
    await t.runner.process(t.job);
    expect(t.store.fail).toHaveBeenCalledTimes(1); // records CANCELLED
    expect(t.store.publish).not.toHaveBeenCalled();
    expect(t.lines.at(-1)).toContain("cancelled");
  });

  it("writes nothing once another worker has the run", async () => {
    const t = setup({
      store: { check: async () => "lost" as const },
      scan: ({ signal }) => untilAborted(signal),
    });
    await t.runner.process(t.job);
    expect(t.store.fail).not.toHaveBeenCalled();
    expect(t.store.publish).not.toHaveBeenCalled();
  });

  it("returns to the queue on shutdown, and takes no new job afterwards", async () => {
    const t = setup({ scan: ({ signal }) => untilAborted(signal) });
    const processing = t.runner.process(t.job, "token");
    await vi.waitFor(() => expect(t.gitHub.streamArchive).toHaveBeenCalled());
    t.runner.stop();
    await expect(processing).rejects.toBeInstanceOf(WaitingError);
    expect(t.store.requeueForShutdown).toHaveBeenCalledWith(t.run);
    expect(t.job.moveToWait).toHaveBeenCalledWith("token");

    await expect(t.runner.process(t.job)).rejects.toBeInstanceOf(WaitingError);
    expect(t.store.claim).toHaveBeenCalledTimes(1);
  });

  it("an eleventh clean shutdown ends the run", async () => {
    const t = setup({
      store: { requeueForShutdown: async () => false },
      scan: ({ signal }) => untilAborted(signal),
    });
    const processing = t.runner.process(t.job);
    await vi.waitFor(() => expect(t.gitHub.streamArchive).toHaveBeenCalled());
    t.runner.stop();
    await processing;
    expect(t.store.fail).toHaveBeenCalledWith(t.run, "INTERRUPTED");
    expect(t.job.moveToWait).not.toHaveBeenCalled();
  });
});
