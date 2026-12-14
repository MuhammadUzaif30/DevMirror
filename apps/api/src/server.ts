import { createApp } from "./app.js";
import { describeAuthConfig, loadAuthConfig } from "./auth/config.js";
import { createSessionService } from "./auth/session-service.js";
import { createPostgresSessionStore } from "./auth/session-store.js";
import { describeGitHubAppConfig, loadGitHubAppConfig } from "./config/github.js";
import { createDatabasePool } from "./db/pool.js";
import { createPostgresProbe } from "./db/readiness.js";
import { closeRedisClient, createRedisClient } from "./redis/client.js";
import { createRedisProbe } from "./redis/readiness.js";
import { closeResourcesInParallel, createShutdownHandler } from "./server-lifecycle.js";

const port = Number(process.env.API_PORT ?? "4000");

if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  throw new Error("API_PORT must be an integer from 1 to 65535.");
}

// GitHub is optional: not configured, the API starts and /health and /ready
// are unaffected. A partial or invalid configuration stops the startup here.
// The key is parsed now, so a bad key file fails at startup, not on first use.
const gitHubApp = loadGitHubAppConfig();
console.info(describeGitHubAppConfig(gitHubApp));

// Sign-in sessions behind the owner-only gate (ADR 0002). Missing or invalid
// settings do not stop the API: every auth route then answers 503 (fail
// closed) and /health and /ready are unaffected. The line names settings only.
const authConfig = loadAuthConfig();
console.info(describeAuthConfig(authConfig));

const pool = createDatabasePool();
// Connects in the background: the API starts even while Redis is down and
// reports itself not ready until the connection succeeds.
const redis = createRedisClient();
const app = createApp({
  probePostgres: createPostgresProbe(pool),
  probeRedis: createRedisProbe(redis),
  auth: {
    config: authConfig,
    sessions: authConfig.ok
      ? createSessionService({
          store: createPostgresSessionStore(pool),
          owner: authConfig.owner,
        })
      : undefined,
  },
});

function closeResources(): Promise<void> {
  return closeResourcesInParallel([
    { name: "PostgreSQL pool", close: () => pool.end() },
    { name: "Redis client", close: () => closeRedisClient(redis) },
  ]);
}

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
  void closeResources()
    .catch(() => undefined)
    .finally(() => {
      process.exit(1);
    });
});

const shutdown = createShutdownHandler({ server, closeResources });

process.once("SIGINT", (signal) => void shutdown(signal));
process.once("SIGTERM", (signal) => void shutdown(signal));
