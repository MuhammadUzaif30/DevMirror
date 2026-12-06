import type { Server } from "node:http";
import { POOL_CLOSE_TIMEOUT_MS, SHUTDOWN_GRACE_PERIOD_MS } from "./config/timeouts.js";

export { SHUTDOWN_GRACE_PERIOD_MS };

export interface ShutdownTimeouts {
  gracePeriodMs?: number;
  poolCloseTimeoutMs?: number;
}

/**
 * Shutdown order:
 * 1. Stop accepting new connections (server.close).
 * 2. Let in-flight requests finish for up to gracePeriodMs, then force-close
 *    any remaining connections.
 * 3. Close the database pool, bounded by poolCloseTimeoutMs.
 */
export function closeServerGracefully(
  server: Server,
  closePool: () => Promise<void>,
  {
    gracePeriodMs = SHUTDOWN_GRACE_PERIOD_MS,
    poolCloseTimeoutMs = POOL_CLOSE_TIMEOUT_MS,
  }: ShutdownTimeouts = {},
): Promise<void> {
  return new Promise((resolve, reject) => {
    let poolCloseStarted = false;
    let graceTimer: ReturnType<typeof setTimeout> | undefined;

    const finish = (serverError?: Error): void => {
      if (poolCloseStarted) {
        return;
      }

      poolCloseStarted = true;

      if (graceTimer !== undefined) {
        clearTimeout(graceTimer);
      }

      let poolCloseTimer: ReturnType<typeof setTimeout> | undefined;
      const poolCloseDeadline = new Promise<never>((_resolve, rejectDeadline) => {
        poolCloseTimer = setTimeout(
          () =>
            rejectDeadline(new Error("Database pool did not close before the shutdown deadline.")),
          poolCloseTimeoutMs,
        );
      });

      let poolClose: Promise<void>;

      try {
        poolClose = closePool();
      } catch (error) {
        clearTimeout(poolCloseTimer);
        reject(error);
        return;
      }

      void Promise.race([poolClose, poolCloseDeadline])
        .finally(() => clearTimeout(poolCloseTimer))
        .then(() => {
          if (serverError) {
            reject(serverError);
          } else {
            resolve();
          }
        }, reject);
    };

    try {
      server.close((error) => finish(error));
    } catch (error) {
      finish(error instanceof Error ? error : new Error("HTTP server shutdown failed."));
      return;
    }

    if (!poolCloseStarted) {
      graceTimer = setTimeout(() => {
        try {
          server.closeAllConnections();
          finish();
        } catch (error) {
          finish(error instanceof Error ? error : new Error("HTTP connection shutdown failed."));
        }
      }, gracePeriodMs);
    }
  });
}
