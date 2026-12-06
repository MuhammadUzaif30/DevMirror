import { createApp } from "./app.js";
import { SHUTDOWN_HARD_DEADLINE_MS } from "./config/timeouts.js";
import { createDatabasePool } from "./db/pool.js";
import { createPostgresProbe } from "./db/readiness.js";
import { closeServerGracefully } from "./server-lifecycle.js";

const port = Number(process.env.API_PORT ?? "4000");

if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  throw new Error("API_PORT must be an integer from 1 to 65535.");
}

const pool = createDatabasePool();
const app = createApp({ probePostgres: createPostgresProbe(pool) });

const server = app.listen(port, "0.0.0.0", () => {
  console.info("DevMirror API listening on port " + port);
});

server.on("error", (error: NodeJS.ErrnoException) => {
  console.error(
    "DevMirror API could not listen on port " +
      port +
      " (" +
      (error.code ?? "unknown error") +
      ").",
  );
  void pool.end().finally(() => {
    process.exit(1);
  });
});

let shuttingDown = false;

function shutdown(signal: NodeJS.Signals): void {
  if (shuttingDown) {
    return;
  }

  shuttingDown = true;
  console.info("DevMirror API received " + signal + "; shutting down.");

  // Last-resort deadline: if a drain or pool close somehow hangs, exit
  // before Docker's stop_grace_period ends in SIGKILL. unref() keeps this
  // timer from holding the process open after a clean shutdown.
  const hardDeadline = setTimeout(() => {
    console.error("DevMirror API shutdown exceeded its deadline; exiting.");
    process.exit(1);
  }, SHUTDOWN_HARD_DEADLINE_MS);
  hardDeadline.unref();

  closeServerGracefully(server, () => pool.end()).then(
    () => {
      console.info("DevMirror API shutdown complete.");
    },
    (error: unknown) => {
      console.error(
        "DevMirror API shutdown failed: " +
          (error instanceof Error ? error.message : "unknown error") +
          ".",
      );
      process.exitCode = 1;
    },
  );
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
