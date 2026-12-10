import type { Server } from "node:http";
import {
  POOL_CLOSE_TIMEOUT_MS,
  SHUTDOWN_GRACE_PERIOD_MS,
  SHUTDOWN_HARD_DEADLINE_MS,
} from "./config/timeouts.js";

export { SHUTDOWN_GRACE_PERIOD_MS };

export interface ShutdownTimeouts {
  gracePeriodMs?: number;
  /** Budget for closing all resources (the database pool and Redis together). */
  poolCloseTimeoutMs?: number;
}

export interface ClosableResource {
  /** A short label for messages, for example "PostgreSQL pool". */
  name: string;
  close: () => Promise<void>;
}

/**
 * Closes all resources at the same time and waits for every one of them, so
 * one failure does not leave the others open. Rejects afterwards, naming the
 * resources that failed (never their error details).
 */
export async function closeResourcesInParallel(
  resources: readonly ClosableResource[],
): Promise<void> {
  const results = await Promise.allSettled(
    resources.map((resource) => Promise.resolve().then(() => resource.close())),
  );
  const failed = resources
    .filter((_resource, index) => results[index]?.status === "rejected")
    .map((resource) => resource.name);

  if (failed.length > 0) {
    throw new Error("Could not close: " + failed.join(", ") + ".");
  }
}

/**
 * Shutdown order:
 * 1. Stop accepting new connections (server.close).
 * 2. Let in-flight requests finish for up to gracePeriodMs, then force-close
 *    any remaining connections.
 * 3. Close the database pool and Redis (closeResources), bounded by
 *    poolCloseTimeoutMs.
 */
export function closeServerGracefully(
  server: Server,
  closeResources: () => Promise<void>,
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
            rejectDeadline(
              new Error(
                "Database and Redis connections did not close before the shutdown deadline.",
              ),
            ),
          poolCloseTimeoutMs,
        );
      });

      let poolClose: Promise<void>;

      try {
        poolClose = closeResources();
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

export interface SignalShutdownHandlerOptions {
  /** Process name in every log line, for example "DevMirror API". */
  label: string;
  /** Closes everything; resolves when the process may exit. */
  shutdown: () => Promise<void>;
  /** Ends the process; defaults to process.exit. Injectable for tests. */
  exit?: (code: number) => void;
  /** Sets the exit code without ending the process; defaults to process.exitCode. */
  setExitCode?: (code: number) => void;
  log?: Pick<Console, "info" | "error">;
  hardDeadlineMs?: number;
  /** Monotonic clock in nanoseconds; defaults to process.hrtime.bigint. Injectable for tests. */
  hrtime?: () => bigint;
}

export interface ShutdownHandlerOptions {
  server: Server;
  closeResources: () => Promise<void>;
  /** Ends the process; defaults to process.exit. Injectable for tests. */
  exit?: (code: number) => void;
  /** Sets the exit code without ending the process; defaults to process.exitCode. */
  setExitCode?: (code: number) => void;
  log?: Pick<Console, "info" | "error">;
  hardDeadlineMs?: number;
  timeouts?: ShutdownTimeouts;
  /** Monotonic clock in nanoseconds; defaults to process.hrtime.bigint. Injectable for tests. */
  hrtime?: () => bigint;
}

/** Whole milliseconds between two process.hrtime.bigint() readings. */
export function elapsedMs(startedNs: bigint, endedNs: bigint): number {
  return Number((endedNs - startedNs) / 1_000_000n);
}

/**
 * Returns a SIGTERM/SIGINT handler for any DevMirror process (the API and
 * the worker). It runs `shutdown` once, however many signals arrive, and
 * returns the same promise to every caller.
 *
 * - Success: logs "<label> shutdown complete in <N> ms" (N measured on the
 *   monotonic clock from the signal to this line) and ends the process with
 *   exit code 0. N does not include the time process.exit() itself takes.
 *   Ending it explicitly means nothing left open delays exit, such as idle
 *   handles. Pending system DNS lookups (getaddrinfo) are the exception:
 *   Node waits for them even in process.exit(). DevMirror avoids them: Redis
 *   connects through its own connector and the PostgreSQL pool through
 *   CancellableDnsSocket (db/socket.ts), both using cancellable DNS queries.
 * - Failure: logs "<label> shutdown failed: <message>." with exactly one
 *   final period (these messages never contain credentials) and sets exit
 *   code 1 without forcing an exit; the hard deadline still ends the process
 *   if it stays alive.
 * - A hard deadline (unref'd, so it never holds the process open by itself)
 *   ends the process with exit code 1 if shutdown hangs. It fires before
 *   Docker's stop grace period ends in SIGKILL.
 */
export function createSignalShutdownHandler({
  label,
  shutdown,
  exit = (code) => process.exit(code),
  setExitCode = (code) => {
    process.exitCode = code;
  },
  log = console,
  hardDeadlineMs = SHUTDOWN_HARD_DEADLINE_MS,
  hrtime = () => process.hrtime.bigint(),
}: SignalShutdownHandlerOptions): (signal: NodeJS.Signals) => Promise<void> {
  let shutdownPromise: Promise<void> | undefined;

  return (signal) => {
    if (shutdownPromise) {
      return shutdownPromise;
    }

    const startedNs = hrtime();
    log.info(label + " received " + signal + "; shutting down.");

    const hardDeadline = setTimeout(() => {
      log.error(label + " shutdown exceeded its deadline; exiting.");
      exit(1);
    }, hardDeadlineMs);
    hardDeadline.unref();

    let closing: Promise<void>;

    try {
      closing = shutdown();
    } catch (error) {
      closing = Promise.reject(error);
    }

    shutdownPromise = closing.then(
      () => {
        clearTimeout(hardDeadline);
        log.info(label + " shutdown complete in " + elapsedMs(startedNs, hrtime()) + " ms");
        exit(0);
      },
      (error: unknown) => {
        const message = error instanceof Error ? error.message : "unknown error";
        // One final period: messages that already end with one keep it.
        log.error(label + " shutdown failed: " + message + (message.endsWith(".") ? "" : "."));
        setExitCode(1);
      },
    );

    return shutdownPromise;
  };
}

/**
 * The API's SIGTERM/SIGINT handler: createSignalShutdownHandler with the
 * label "DevMirror API", where shutdown is closeServerGracefully (stop
 * accepting connections, let in-flight requests finish, then close the
 * database pool and Redis).
 */
export function createShutdownHandler({
  server,
  closeResources,
  timeouts = {},
  ...rest
}: ShutdownHandlerOptions): (signal: NodeJS.Signals) => Promise<void> {
  return createSignalShutdownHandler({
    ...rest,
    label: "DevMirror API",
    shutdown: () => closeServerGracefully(server, closeResources, timeouts),
  });
}
