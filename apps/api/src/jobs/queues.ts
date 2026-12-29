import type { DefaultJobOptions } from "bullmq";

/**
 * Every BullMQ key lives under this prefix. The Redis `worker` user may only
 * touch `devmirror:bull:*` keys (compose.yaml), so a different prefix fails
 * with NOPERM instead of silently writing elsewhere.
 */
export const BULLMQ_PREFIX = "devmirror:bull";

/**
 * The queues (PROJECT_CONTEXT.md, Section 10). `ai` is only used if AI is on. It has a
 * worker of its own, so that no analysis ever waits for a text.
 */
export const QUEUE_NAMES = {
  analysis: "analysis",
  cleanup: "cleanup",
  ai: "ai",
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

/**
 * Defaults for every job added by DevMirror: three attempts with exponential
 * backoff from 1 s (1 s, then 2 s), and bounded history so finished jobs
 * never fill Redis (maxmemory with noeviction rejects writes when full).
 */
export const DEFAULT_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: "exponential", delay: 1_000 },
  removeOnComplete: { count: 1_000 },
  removeOnFail: { count: 5_000 },
} as const satisfies DefaultJobOptions;

/** Each worker processes one job at a time (PROJECT_CONTEXT.md: concurrency 1 until measured). */
export const WORKER_CONCURRENCY = 1;
