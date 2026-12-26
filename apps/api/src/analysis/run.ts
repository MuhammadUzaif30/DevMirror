import { DelayedError, UnrecoverableError, WaitingError } from "bullmq";
import type { GitHubAppClient } from "../github/client.js";
import type { ScannerClientOptions, ScanResult } from "../scanner/client.js";
import type { ScanLimits } from "../scanner/limits.js";
import {
  CANCEL_POLL_MS,
  DOWNLOAD_TIMEOUT_MS,
  ENGINE_VERSION,
  JOB_TIMEOUT_MS,
  MAX_STARTS,
  MIN_RATE_LIMIT_WAIT_MS,
} from "./config.js";
import { AnalysisError, classifyFailure, type Failure } from "./errors.js";
import type { AnalysisStore, ClaimedRun } from "./store.js";

/** Name of the analysis job on the analysis queue; its ID is the run's ID. */
export const ANALYSIS_JOB_NAME = "scan";

const RUN_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** The part of a BullMQ job this uses. */
export interface AnalysisJob {
  data: unknown;
  moveToDelayed(timestamp: number, token?: string): Promise<void>;
  moveToWait(token?: string): Promise<unknown>;
}

export interface AnalysisRunnerOptions {
  store: AnalysisStore;
  /** Undefined: no GitHub App is configured, so every run fails with that code. */
  gitHub:
    | Pick<GitHubAppClient, "authenticate" | "getRepository" | "getBranchHead" | "streamArchive">
    | undefined;
  /** GitHub requests sent so far, for the usage record. */
  gitHubRequests?: () => number;
  scan: (options: ScannerClientOptions) => Promise<ScanResult>;
  limits: ScanLimits;
  jobTimeoutMs?: number;
  cancelPollMs?: number;
  random?: () => number;
  log?: Pick<Console, "info" | "error">;
}

/** Why an attempt was stopped from outside. */
type Stop = "timeout" | "cancelled" | "lost" | "shutdown";

class StopError extends Error {
  readonly stop: Stop;

  constructor(stop: Stop) {
    super(stop);
    this.name = "StopError";
    this.stop = stop;
  }
}

/** Settles with the promise, or at once with the reason when the signal aborts. */
function untilAborted<T>(signal: AbortSignal, promise: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason as Error);

    if (signal.aborted) {
      promise.catch(() => undefined);
      onAbort();
      return;
    }

    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/** The run ID in a job's data. Redis is not trusted: anything else is refused. */
export function parseRunId(data: unknown): string {
  const runId = (data as { runId?: unknown } | null | undefined)?.runId;

  if (typeof runId !== "string" || !RUN_ID.test(runId)) {
    throw new UnrecoverableError("The job data is not an analysis run ID.");
  }

  return runId;
}

/**
 * Runs analyses for the worker. The database decides everything: whether an
 * attempt may start, whether it may publish, and how often it is repeated.
 * BullMQ only delivers the run's ID.
 */
export function createAnalysisRunner({
  store,
  gitHub,
  gitHubRequests = () => 0,
  scan,
  limits,
  jobTimeoutMs = JOB_TIMEOUT_MS,
  cancelPollMs = CANCEL_POLL_MS,
  random = Math.random,
  log = console,
}: AnalysisRunnerOptions) {
  const active = new Set<AbortController>();
  let stopping = false;

  async function analyze(run: ClaimedRun, signal: AbortSignal): Promise<string> {
    if (!gitHub) {
      throw new AnalysisError("GITHUB_NOT_CONFIGURED");
    }

    const [owner = "", name = ""] = run.requestedName.split("/");
    await untilAborted(signal, gitHub.authenticate());
    const { repository } = await untilAborted(signal, gitHub.getRepository(owner, name, signal));

    // Asked again at every attempt. A private repository the App can see is
    // answered exactly like a missing one.
    if (repository.private || repository.visibility !== "public") {
      throw new AnalysisError("REPOSITORY_NOT_FOUND");
    }

    const [realOwner = "", realName = ""] = repository.fullName.split("/");
    // "Analyze again" is about the commit of the result that it replaces.
    const sha =
      run.replaces?.commitSha ??
      (
        await untilAborted(
          signal,
          gitHub.getBranchHead(realOwner, realName, repository.defaultBranch, signal),
        )
      ).sha;

    if (
      !(await store.confirmRepository(
        run,
        {
          gitHubId: repository.id,
          fullName: repository.fullName,
          defaultBranch: repository.defaultBranch,
          commitSha: sha,
        },
        ENGINE_VERSION,
      ))
    ) {
      throw new StopError("lost");
    }

    if (!run.replaces && (await store.reuse(run))) {
      return "completed (earlier result of the same commit)";
    }

    signal.throwIfAborted();
    await store.setStage(run, "SCANNING");
    const result = await untilAborted(
      signal,
      gitHub.streamArchive(
        realOwner,
        realName,
        sha,
        { maxBytes: limits.maxArchiveBytes, signal },
        (source) =>
          scan({ source, commitSha: sha, limits, signal, timeoutMs: DOWNLOAD_TIMEOUT_MS }),
      ),
    );

    if (!result.summary.commitVerified) {
      log.info(`DevMirror worker: analysis ${run.runId}: the archive names no commit.`);
    }

    await store.setStage(run, "FINALIZING");
    signal.throwIfAborted();

    if (!(await store.publish(run, result, signal))) {
      // Cancelled just before, or claimed by another worker.
      throw new StopError((await store.check(run)) === "cancelled" ? "cancelled" : "lost");
    }

    return (
      `completed (${result.summary.files} files, ${result.summary.entries} entries, ` +
      `${result.parse.symbols} symbols)`
    );
  }

  /** Records a failed attempt; returns the delay after which to run it again. */
  async function settleFailure(run: ClaimedRun, failure: Failure): Promise<number | undefined> {
    if (failure.kind === "rate-limited") {
      // Up to 10% more, so that waiting runs do not all come back at once.
      const waitMs = Math.ceil(
        Math.max(failure.waitMs, MIN_RATE_LIMIT_WAIT_MS) * (1 + random() * 0.1),
      );

      if (await store.waitForRateLimit(run, waitMs)) {
        return waitMs;
      }

      await store.fail(run, "GITHUB_RATE_LIMITED", waitMs);
      return undefined;
    }

    if (failure.kind === "transient" && run.starts < MAX_STARTS) {
      // 1 s, then 2 s, each with up to 50% more.
      const delayMs = Math.ceil(1_000 * 2 ** (run.starts - 1) * (1 + random() * 0.5));

      if (await store.retryLater(run, delayMs)) {
        return delayMs;
      }
    }

    await store.fail(run, failure.code);
    return undefined;
  }

  return {
    /** Processes one job. Resolves when the run needs no further job. */
    async process(job: AnalysisJob, token?: string): Promise<void> {
      const runId = parseRunId(job.data);

      if (stopping) {
        await job.moveToWait(token);
        throw new WaitingError();
      }

      const controller = new AbortController();
      active.add(controller);
      const stop = (reason: Stop) => controller.abort(new StopError(reason));
      const deadline = setTimeout(() => stop("timeout"), jobTimeoutMs);
      let watcher: ReturnType<typeof setTimeout> | undefined;

      try {
        const run = await store.claim(runId);

        if (!run) {
          log.info(`DevMirror worker: analysis ${runId}: nothing to do.`);
          return;
        }

        const watch = () => {
          watcher = setTimeout(() => {
            void store
              .check(run)
              .then((state) => (state === "ok" ? undefined : stop(state)))
              // The database is briefly unavailable: publishing checks again.
              .catch(() => undefined)
              .finally(() => {
                if (!controller.signal.aborted && active.has(controller)) {
                  watch();
                }
              });
          }, cancelPollMs);
        };
        watch();

        const requestsBefore = gitHubRequests();
        let outcome: string;
        let delayMs: number | undefined;

        try {
          outcome = await analyze(run, controller.signal);
        } catch (error) {
          const reason = error instanceof StopError ? error.stop : undefined;

          if (reason === "lost") {
            outcome = "stopped: another worker has the run";
          } else if (reason === "shutdown") {
            if (await store.requeueForShutdown(run)) {
              log.info(`DevMirror worker: analysis ${runId}: returned to the queue (shutdown).`);
              await job.moveToWait(token);
              throw new WaitingError();
            }

            await store.fail(run, "INTERRUPTED");
            outcome = "INTERRUPTED (stopped too often)";
          } else {
            const failure: Failure | undefined =
              reason === "timeout"
                ? { kind: "final", code: "TIMED_OUT" }
                : reason === "cancelled"
                  ? { kind: "final", code: "INTERRUPTED" } // fail() records CANCELLED
                  : classifyFailure(error);

            // Not the analysis's own failure (for example PostgreSQL is
            // down): BullMQ delivers the job again and it is claimed anew,
            // unless this was the last start.
            if (!failure) {
              if (run.starts >= MAX_STARTS) {
                await store.fail(run, "INTERNAL_ERROR");
              }

              throw error;
            }

            delayMs = await settleFailure(run, failure);
            outcome =
              reason === "cancelled"
                ? "cancelled"
                : (failure.kind === "rate-limited" ? "GITHUB_RATE_LIMITED" : failure.code) +
                  (delayMs === undefined ? "" : `, again in ${delayMs} ms`);
          }
        } finally {
          const requests = gitHubRequests() - requestsBefore;

          if (requests > 0) {
            await store.recordGitHubRequests(run, requests).catch(() => undefined);
          }
        }

        log.info(
          `DevMirror worker: analysis ${runId}: ${outcome} (start ${run.starts} of ${MAX_STARTS}).`,
        );

        if (delayMs !== undefined) {
          await job.moveToDelayed(Date.now() + delayMs, token);
          throw new DelayedError();
        }
      } finally {
        clearTimeout(deadline);
        clearTimeout(watcher);
        active.delete(controller);
      }
    },

    /** Stops the running analysis so that it goes back to the queue. */
    stop(): void {
      stopping = true;

      for (const controller of active) {
        controller.abort(new StopError("shutdown"));
      }
    },
  };
}
