import { POOL_CLOSE_TIMEOUT_MS, WORKER_CLOSE_GRACE_MS } from "../config/timeouts.js";

/** The part of a BullMQ Worker that shutdown uses. */
export interface ClosableWorker {
  close(): Promise<void>;
}

export interface WorkerShutdownOptions {
  workers: readonly ClosableWorker[];
  /** Stops the heartbeat and removes its file. */
  stopHeartbeat: () => Promise<void>;
  /** Tells work in progress to stop now (an analysis goes back to the queue). */
  interruptWork?: () => Promise<void> | void;
  /** Closes the database pool and the Redis connections. */
  closeResources: () => Promise<void>;
  graceMs?: number;
  resourceTimeoutMs?: number;
  log?: Pick<Console, "info" | "error">;
}

/** Resolves true if the promise settles within ms, false otherwise. Never rejects. */
function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    promise.then(
      () => {
        clearTimeout(timer);
        resolve(true);
      },
      () => {
        clearTimeout(timer);
        resolve(true);
      },
    );
  });
}

/**
 * Returns the worker's shutdown function for createSignalShutdownHandler:
 *
 * 1. Stop the heartbeat (the container stops reporting healthy).
 * 2. close() every BullMQ worker in parallel: no new jobs are taken; a
 *    running analysis is told to stop and returns itself to the queue, and
 *    any other active job may finish, for up to graceMs. BullMQ 6 cannot turn a
 *    pending close() into a forced one, so after graceMs shutdown simply
 *    stops waiting; the unfinished job keeps its lock until the process
 *    exits, and the stalled-job check moves it back to the queue later
 *    (jobs are idempotent).
 * 3. Close the database pool and Redis within resourceTimeoutMs.
 *
 * Rejects (so the handler sets exit code 1) if a resource fails to close or
 * misses its deadline; never with credentials in the message.
 */
export function createWorkerShutdown({
  workers,
  stopHeartbeat,
  interruptWork,
  closeResources,
  graceMs = WORKER_CLOSE_GRACE_MS,
  resourceTimeoutMs = POOL_CLOSE_TIMEOUT_MS,
  log = console,
}: WorkerShutdownOptions): () => Promise<void> {
  return async () => {
    await stopHeartbeat().catch(() => undefined);

    const closed = await settlesWithin(
      Promise.allSettled([
        ...workers.map((worker) => Promise.resolve().then(() => worker.close())),
        Promise.resolve().then(() => interruptWork?.()),
      ]),
      graceMs,
    );

    if (!closed) {
      log.error(
        "DevMirror worker: the active job did not finish within " +
          graceMs +
          " ms; the stalled-job check returns it to the queue or fails it.",
      );
    }

    let resourceTimer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      resourceTimer = setTimeout(
        () =>
          reject(new Error("Database and Redis connections did not close before the deadline.")),
        resourceTimeoutMs,
      );
    });

    try {
      await Promise.race([Promise.resolve().then(closeResources), deadline]);
    } finally {
      clearTimeout(resourceTimer);
    }
  };
}
