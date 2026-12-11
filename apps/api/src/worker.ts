// DevMirror background worker: consumes the analysis and cleanup BullMQ
// queues. It never runs migrations (they are a one-off command run through
// the api service) and never executes code from analyzed repositories.
//
// This import must stay first: it refuses to start unless
// MSGPACKR_NATIVE_ACCELERATION_DISABLED is "true", and ES modules evaluate
// imports in order, so it runs before bullmq loads msgpackr (which reads the
// variable once, when it is evaluated). tests/msgpackr-guard.test.ts checks
// the order; CI smoke step 19 (R11c) proves it on the production image.
import "./config/msgpackr-guard-run.js";
import { Worker } from "bullmq";
import { Redis } from "ioredis";
import { loadRedisConfig } from "./config/redis.js";
import { createDatabasePool } from "./db/pool.js";
import { createHeartbeat } from "./jobs/heartbeat.js";
import { cleanupProcessor, createAnalysisProcessor } from "./jobs/processors.js";
import { BULLMQ_PREFIX, QUEUE_NAMES, WORKER_CONCURRENCY } from "./jobs/queues.js";
import { createWorkerShutdown } from "./jobs/worker-lifecycle.js";
import {
  toProducerConnectionOptions,
  toWorkerConnectionOptions,
} from "./redis/bullmq-connection.js";
import { closeRedisClient, createRedisErrorLogger, describeRedisError } from "./redis/client.js";
import { closeResourcesInParallel, createSignalShutdownHandler } from "./server-lifecycle.js";

let redisConfig;

try {
  redisConfig = loadRedisConfig();
  // Fails here, with a clear message, unless REDIS_USERNAME is worker.
  toWorkerConnectionOptions(redisConfig);
} catch (error) {
  console.error(
    "DevMirror worker could not start: " +
      (error instanceof Error ? error.message : "invalid configuration"),
  );
  process.exit(1);
}

const pool = createDatabasePool();
const errorLogger = createRedisErrorLogger();
// A separate fail-fast connection for the heartbeat PING, so a health check
// never queues behind a blocking BZPOPMIN.
const healthClient = new Redis(toProducerConnectionOptions(redisConfig));

const workerOptions = {
  connection: toWorkerConnectionOptions(redisConfig),
  prefix: BULLMQ_PREFIX,
  concurrency: WORKER_CONCURRENCY,
};
const workers = [
  new Worker(QUEUE_NAMES.analysis, createAnalysisProcessor(pool), workerOptions),
  new Worker(QUEUE_NAMES.cleanup, cleanupProcessor, workerOptions),
];

const heartbeat = createHeartbeat({ ping: () => healthClient.ping(), workers });

function onConnectionError(error: unknown): void {
  errorLogger.onError(error);
  heartbeat.recordError();
}

healthClient.on("error", onConnectionError);
healthClient.on("ready", () => errorLogger.onReady());

for (const worker of workers) {
  worker.on("error", onConnectionError);
  // Job errors are logged by name only: later jobs handle repository data,
  // and error messages are not guaranteed to be free of it.
  worker.on("failed", (job, error) => {
    console.error(
      "DevMirror worker: job " +
        worker.name +
        "/" +
        (job?.id ?? "unknown") +
        " failed (attempt " +
        String(job?.attemptsMade ?? "?") +
        ", " +
        (error.name || describeRedisError(error)) +
        ").",
    );
  });
}

pool.on("error", () => heartbeat.recordError());

heartbeat.start();
console.info(
  "DevMirror worker started (queues: " +
    Object.values(QUEUE_NAMES).join(", ") +
    "; concurrency " +
    WORKER_CONCURRENCY +
    " each).",
);

const shutdown = createSignalShutdownHandler({
  label: "DevMirror worker",
  shutdown: createWorkerShutdown({
    workers,
    stopHeartbeat: () => heartbeat.stop(),
    closeResources: () =>
      closeResourcesInParallel([
        { name: "PostgreSQL pool", close: () => pool.end() },
        { name: "Redis health connection", close: () => closeRedisClient(healthClient) },
      ]),
  }),
});

process.once("SIGINT", (signal) => void shutdown(signal));
process.once("SIGTERM", (signal) => void shutdown(signal));
