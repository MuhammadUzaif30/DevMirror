import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/** The worker container's health check reads this file's age (compose.yaml). */
export const HEARTBEAT_FILE = "/tmp/devmirror-worker/heartbeat";
export const HEARTBEAT_INTERVAL_MS = 5_000;
/** A PING slower than this counts as Redis being unhealthy. */
export const HEARTBEAT_PING_TIMEOUT_MS = 2_000;

/** What the heartbeat needs to know about each BullMQ worker. */
export interface HeartbeatWorker {
  isRunning(): boolean;
  /** Set by BullMQ once close() has been called. */
  readonly closing: unknown;
}

export interface HeartbeatFileSystem {
  /** Replaces the file's contents atomically. */
  write(path: string, contents: string): Promise<void>;
  remove(path: string): Promise<void>;
}

export const nodeHeartbeatFileSystem: HeartbeatFileSystem = {
  async write(path, contents) {
    await mkdir(dirname(path), { recursive: true });
    const temporary = path + ".tmp";
    await writeFile(temporary, contents);
    await rename(temporary, path);
  },
  async remove(path) {
    await rm(path, { force: true });
  },
};

export interface HeartbeatOptions {
  /** Sends PING on a worker-user connection. */
  ping: () => Promise<unknown>;
  workers: readonly HeartbeatWorker[];
  filePath?: string;
  intervalMs?: number;
  pingTimeoutMs?: number;
  fileSystem?: HeartbeatFileSystem;
  now?: () => number;
}

export type HeartbeatCheck =
  | { healthy: true }
  | { healthy: false; reason: "error-event" | "worker-not-running" | "redis-ping-failed" };

/**
 * Writes the heartbeat file every intervalMs, but only while everything is
 * healthy: Redis answers PING within pingTimeoutMs, both workers are running
 * and not closing, and no worker or connection "error" event has been
 * reported since the previous check. Otherwise the file is not touched, so it
 * goes stale and the container health check reports unhealthy. The process
 * itself keeps running and recovers on its own.
 */
export function createHeartbeat({
  ping,
  workers,
  filePath = HEARTBEAT_FILE,
  intervalMs = HEARTBEAT_INTERVAL_MS,
  pingTimeoutMs = HEARTBEAT_PING_TIMEOUT_MS,
  fileSystem = nodeHeartbeatFileSystem,
  now = Date.now,
}: HeartbeatOptions) {
  let errorSinceLastCheck = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let stopped = false;
  let running: Promise<HeartbeatCheck> | undefined;

  async function pingWithin(): Promise<boolean> {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<false>((resolve) => {
      timeout = setTimeout(() => resolve(false), pingTimeoutMs);
    });

    try {
      return await Promise.race([ping().then(() => true as const), deadline]);
    } catch {
      return false;
    } finally {
      clearTimeout(timeout);
    }
  }

  async function check(): Promise<HeartbeatCheck> {
    const sawError = errorSinceLastCheck;
    errorSinceLastCheck = false;

    if (sawError) {
      return { healthy: false, reason: "error-event" };
    }

    if (!workers.every((worker) => worker.isRunning() && worker.closing === undefined)) {
      return { healthy: false, reason: "worker-not-running" };
    }

    if (!(await pingWithin())) {
      return { healthy: false, reason: "redis-ping-failed" };
    }

    return { healthy: true };
  }

  async function tick(): Promise<HeartbeatCheck> {
    const result = await check();

    // A stop() during the check wins: never write after stopping.
    if (result.healthy && !stopped) {
      await fileSystem.write(filePath, new Date(now()).toISOString() + "\n");
    }

    return result;
  }

  function runTick(): Promise<HeartbeatCheck> {
    // Never overlap two checks; a slow PING simply delays the next one.
    if (!running) {
      running = tick()
        .catch(() => ({ healthy: false, reason: "redis-ping-failed" }) as const)
        .finally(() => {
          running = undefined;
        });
    }

    return running;
  }

  return {
    /** Call from every worker and connection "error" listener. */
    recordError(): void {
      errorSinceLastCheck = true;
    },
    /** One check (and write, if healthy). Exposed for tests. */
    tick: runTick,
    start(): void {
      if (timer || stopped) {
        return;
      }

      void runTick();
      timer = setInterval(() => void runTick(), intervalMs);
    },
    /** Stops writing and removes the file, so a stopping worker is never reported healthy. */
    async stop(): Promise<void> {
      stopped = true;

      if (timer) {
        clearInterval(timer);
        timer = undefined;
      }

      await running;
      await fileSystem.remove(filePath);
    },
  };
}

export type Heartbeat = ReturnType<typeof createHeartbeat>;
