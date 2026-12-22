import {
  DISPATCH_INTERVAL_MS,
  RETENTION_INTERVAL_MS,
  VANISHED_AFTER_MS,
  VANISHED_CHECK_INTERVAL_MS,
} from "./config.js";
import { ANALYSIS_JOB_NAME } from "./run.js";
import type { AnalysisStore } from "./store.js";

/**
 * The database limits how often a run starts. BullMQ must only keep delivering
 * the job, also through a long PostgreSQL outage, in which no start is counted.
 */
export const ANALYSIS_JOB_OPTIONS = {
  attempts: 1_000,
  backoff: { type: "fixed", delay: 5_000 },
} as const;

/** The part of a BullMQ Queue the dispatcher uses. */
export interface DispatchQueue {
  add(
    name: string,
    data: { runId: string },
    options: typeof ANALYSIS_JOB_OPTIONS & { jobId: string },
  ): Promise<unknown>;
  getJobState(jobId: string): Promise<string>;
}

export interface DispatcherOptions {
  store: Pick<
    AnalysisStore,
    "pending" | "markQueued" | "cancelWaiting" | "quiet" | "interrupt" | "deleteOldRuns"
  >;
  queue: DispatchQueue;
  intervalMs?: number;
  vanishedAfterMs?: number;
  vanishedCheckIntervalMs?: number;
  retentionIntervalMs?: number;
  now?: () => number;
  log?: Pick<Console, "info" | "error">;
}

/** Jobs in these states will still be delivered to a worker. */
const LIVE_JOB_STATES = new Set([
  "active",
  "waiting",
  "delayed",
  "prioritized",
  "waiting-children",
]);

/**
 * Turns runs the API stored into jobs. The API has no access to the queue;
 * the worker looks for new runs in the database instead. The job ID is the
 * run ID, so adding a run twice (after a crash in between) gives one job.
 */
export function createDispatcher({
  store,
  queue,
  intervalMs = DISPATCH_INTERVAL_MS,
  vanishedAfterMs = VANISHED_AFTER_MS,
  vanishedCheckIntervalMs = VANISHED_CHECK_INTERVAL_MS,
  retentionIntervalMs = RETENTION_INTERVAL_MS,
  now = Date.now,
  log = console,
}: DispatcherOptions) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;
  let stopped = false;
  let lastProblem: string | undefined;
  let nextVanishedCheck = 0;
  let nextRetention = 0;

  async function tick(): Promise<void> {
    for (const runId of await store.cancelWaiting()) {
      log.info(`DevMirror worker: analysis ${runId}: cancelled before it started.`);
    }

    for (const runId of await store.pending()) {
      await queue.add(ANALYSIS_JOB_NAME, { runId }, { ...ANALYSIS_JOB_OPTIONS, jobId: runId });
      await store.markQueued(runId);
    }

    if (now() >= nextVanishedCheck) {
      for (const runId of await store.quiet(vanishedAfterMs)) {
        // Still in the queue (behind another run, or waiting to be recovered).
        if (LIVE_JOB_STATES.has(await queue.getJobState(runId))) {
          continue;
        }

        if (await store.interrupt(runId, vanishedAfterMs)) {
          log.error(`DevMirror worker: analysis ${runId}: its job is gone; INTERRUPTED.`);
        }
      }

      nextVanishedCheck = now() + vanishedCheckIntervalMs;
    }

    if (now() >= nextRetention) {
      const deleted = await store.deleteOldRuns();

      if (deleted > 0) {
        log.info(`DevMirror worker: deleted ${deleted} old failed or cancelled analyses.`);
      }

      nextRetention = now() + retentionIntervalMs;
    }
  }

  /** One round; never rejects. A repeated problem is logged once. */
  async function runOnce(): Promise<void> {
    try {
      await tick();
      lastProblem = undefined;
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      // 42P01: the tables do not exist yet, before the first migration.
      const problem =
        code === "42P01"
          ? "the analysis tables do not exist yet; run the migrations"
          : `PostgreSQL or Redis is unavailable (${typeof code === "string" && /^[A-Z0-9_]{1,32}$/.test(code) ? code : "no code"})`;

      if (problem !== lastProblem) {
        log.error(`DevMirror worker: new analyses are not started: ${problem}.`);
        lastProblem = problem;
      }
    }
  }

  function schedule(): void {
    timer = setTimeout(() => {
      running = runOnce().finally(() => {
        running = undefined;

        if (!stopped) {
          schedule();
        }
      });
    }, intervalMs);
  }

  return {
    runOnce,
    start: schedule,
    /** Resolves once a round in progress has ended. */
    async stop(): Promise<void> {
      stopped = true;
      clearTimeout(timer);
      await running;
    },
  };
}
