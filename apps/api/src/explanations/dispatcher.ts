import { ENGINE_VERSION } from "../analysis/config.js";
import { createPoller } from "../analysis/poller.js";
import { EXPLAIN_JOB_NAME } from "./run.js";
import type { ExplanationStore, Writing } from "./store.js";

export const EXPLANATION_INTERVAL_MS = 5_000;

/**
 * The database decides about starts and pauses, so BullMQ tries a job once and keeps
 * nothing of it: a job that is remembered could not be added again.
 */
export const EXPLAIN_JOB_OPTIONS = {
  attempts: 1,
  removeOnComplete: true,
  removeOnFail: true,
} as const;

export interface ExplanationQueue {
  add(
    name: string,
    data: Record<string, never>,
    options: typeof EXPLAIN_JOB_OPTIONS & { jobId: string },
  ): Promise<unknown>;
}

export interface ExplanationDispatcherOptions {
  store: Pick<ExplanationStore, "setStatus" | "endCancelled" | "enqueueFinished" | "next">;
  /** Undefined: AI is off. */
  on: { queue: ExplanationQueue; writing: Writing } | undefined;
  engineVersion?: string;
  intervalMs?: number;
  log?: Pick<Console, "info" | "error">;
}

/**
 * Looks for finished analyses without texts and puts them into the line. Analyses know
 * nothing about it and never wait for it. The job's ID is the turn that it is for, so
 * adding it twice gives one job.
 */
export function createExplanationDispatcher({
  store,
  on,
  engineVersion = ENGINE_VERSION,
  intervalMs = EXPLANATION_INTERVAL_MS,
  log = console,
}: ExplanationDispatcherOptions) {
  let isStatusKnown = false;

  async function tick(): Promise<void> {
    if (!isStatusKnown) {
      await store.setStatus(on !== undefined);
      isStatusKnown = true;
    }

    await store.endCancelled();

    if (!on) {
      return;
    }

    const count = await store.enqueueFinished(engineVersion, on.writing);

    if (count > 0) {
      log.info(`DevMirror worker: ${count} finished analyses wait for their texts.`);
    }

    const next = await store.next(on.writing);

    if (next) {
      await on.queue.add(
        EXPLAIN_JOB_NAME,
        {},
        { ...EXPLAIN_JOB_OPTIONS, jobId: `${next.id}-${next.claim}` },
      );
    }
  }

  return createPoller({ tick, intervalMs, problem: "texts by AI are not started", log });
}
