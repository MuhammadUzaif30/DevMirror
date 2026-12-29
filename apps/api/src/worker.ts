// DevMirror background worker: consumes the BullMQ queues analysis and cleanup,
// and ai if AI is on. It never runs migrations (they are a one-off command run through
// the api service) and never executes code from analyzed repositories.
//
// This import must stay first: it refuses to start unless
// MSGPACKR_NATIVE_ACCELERATION_DISABLED is "true", and ES modules evaluate
// imports in order, so it runs before bullmq loads msgpackr (which reads the
// variable once, when it is evaluated). tests/msgpackr-guard.test.ts checks
// the order; CI smoke step 19 (R11c) proves it on the production image.
import "./config/msgpackr-guard-run.js";
import { Queue, Worker } from "bullmq";
import { Redis } from "ioredis";
import { createDeleter } from "./analysis/deleter.js";
import { createDispatcher } from "./analysis/dispatcher.js";
import { createAnalysisRunner } from "./analysis/run.js";
import { createAnalysisStore } from "./analysis/store.js";
import { describeAiConfig, loadAiConfig } from "./config/ai.js";
import { describeGitHubAppConfig, loadGitHubAppConfig } from "./config/github.js";
import { loadRedisConfig } from "./config/redis.js";
import { WORKER_QUERY_LIMITS } from "./config/timeouts.js";
import { createDatabasePool } from "./db/pool.js";
import { createCodeReader } from "./explanations/code-reader.js";
import { createExplanationDispatcher } from "./explanations/dispatcher.js";
import { createFactReader } from "./explanations/facts.js";
import { createGeminiProvider } from "./explanations/gemini.js";
import { type Instructions, loadInstructions } from "./explanations/instructions.js";
import { createAiLimits, withLimits } from "./explanations/limits.js";
import { createExplainer } from "./explanations/run.js";
import { createExplanationStore } from "./explanations/store.js";
import { createGitHubAppClient } from "./github/client.js";
import { createHeartbeat } from "./jobs/heartbeat.js";
import {
  cleanupProcessor,
  createAiProcessor,
  createAnalysisProcessor,
  describeJobFailure,
} from "./jobs/processors.js";
import {
  BULLMQ_PREFIX,
  DEFAULT_JOB_OPTIONS,
  QUEUE_NAMES,
  WORKER_CONCURRENCY,
} from "./jobs/queues.js";
import { createWorkerShutdown } from "./jobs/worker-lifecycle.js";
import {
  toProducerConnectionOptions,
  toWorkerConnectionOptions,
} from "./redis/bullmq-connection.js";
import { closeRedisClient, createRedisErrorLogger } from "./redis/client.js";
import { scanWithScanner } from "./scanner/client.js";
import { loadScanLimits } from "./scanner/limits.js";
import { closeResourcesInParallel, createSignalShutdownHandler } from "./server-lifecycle.js";
import { createSourceCache } from "./source/cache.js";
import { SOURCE_SOCKET_PATH } from "./source/protocol.js";
import { createSourceServer, listenForSource } from "./source/server.js";
import { createSourceService } from "./source/service.js";
import { createSourceStore } from "./source/store.js";

let redisConfig;
let gitHubApp;
let ai;
let instructions: Instructions | undefined;
let limits;

try {
  redisConfig = loadRedisConfig();
  // Fails here, with a clear message, unless REDIS_USERNAME is worker.
  toWorkerConnectionOptions(redisConfig);
  // GitHub is optional: without it the worker starts, and every analysis
  // fails with GITHUB_NOT_CONFIGURED. A partial or invalid configuration, or
  // a scan limit above its maximum, stops the start here.
  gitHubApp = loadGitHubAppConfig();
  // AI is optional, too: without a key everything works, and there are no texts.
  ai = loadAiConfig();
  instructions = ai.enabled ? loadInstructions(ai.instructions) : undefined;
  limits = loadScanLimits();
} catch (error) {
  console.error(
    "DevMirror worker could not start: " +
      (error instanceof Error ? error.message : "invalid configuration"),
  );
  process.exit(1);
}

console.info(describeGitHubAppConfig(gitHubApp));
console.info(
  ai.enabled && !gitHubApp.configured
    ? "DevMirror worker: AI is off (it needs the GitHub App, which reads the code)."
    : describeAiConfig(ai),
);

// The probe's statements have no time limit: the shutdown checks hold one on a
// lock on purpose. Every analysis statement is limited.
const probePool = createDatabasePool();
const analysisPool = createDatabasePool(WORKER_QUERY_LIMITS);
const errorLogger = createRedisErrorLogger();
// A separate fail-fast connection for the heartbeat PING and for adding jobs,
// so neither ever queues behind a blocking BZPOPMIN.
const healthClient = new Redis(toProducerConnectionOptions(redisConfig));

const store = createAnalysisStore(analysisPool);
let gitHubRequests = 0;
const analyses = createAnalysisRunner({
  store,
  gitHub: gitHubApp.configured
    ? createGitHubAppClient(gitHubApp, {
        fetch: (url, init) => {
          gitHubRequests += 1;
          return fetch(url, init);
        },
        // Never waits inside a job: a rate limit is a delayed requeue. Its log
        // line, which would name the repository, is never written either.
        rateLimitMaxWaitMs: -1,
      })
    : undefined,
  gitHubRequests: () => gitHubRequests,
  scan: scanWithScanner,
  limits,
});
const analysisQueue = new Queue(QUEUE_NAMES.analysis, {
  connection: healthClient,
  prefix: BULLMQ_PREFIX,
  defaultJobOptions: DEFAULT_JOB_OPTIONS,
});
const dispatcher = createDispatcher({ store, queue: analysisQueue });
// Files for the API's source viewer (PROJECT_CONTEXT.md, Section 6A). A GitHub client of its own, so
// that its requests are not counted as those of the analysis in progress.
const source = createSourceServer(
  createSourceService({
    store: createSourceStore(analysisPool),
    cache: createSourceCache(),
    gitHub: gitHubApp.configured
      ? createGitHubAppClient(gitHubApp, { rateLimitMaxWaitMs: -1 })
      : undefined,
    record: (request, requests) => store.recordGitHubRequests(request, requests),
  }),
);
const deleter = createDeleter({ store });
// The texts by an AI, after the analyses and never in their way: a queue, a cache and a
// GitHub client of their own. Without AI, or without GitHub, which has the code, only the
// API is told that it is off.
const explanationStore = createExplanationStore(analysisPool, {
  ...(ai.enabled && { requestsPerTurn: ai.requestsPerDay }),
});
const explaining =
  ai.enabled && instructions && gitHubApp.configured
    ? {
        queue: new Queue(QUEUE_NAMES.ai, { connection: healthClient, prefix: BULLMQ_PREFIX }),
        writing: { instructionsVersion: instructions.version, model: ai.model },
        explainer: createExplainer({
          store: explanationStore,
          facts: createFactReader(analysisPool),
          code: createCodeReader({
            gitHub: createGitHubAppClient(gitHubApp, { rateLimitMaxWaitMs: -1 }),
            cache: createSourceCache(),
            record: (project, requests) => store.recordGitHubRequests(project, requests),
          }),
          provider: withLimits(createGeminiProvider(ai), createAiLimits(analysisPool, ai)),
          instructions,
        }),
      }
    : undefined;
const explanations = createExplanationDispatcher({ store: explanationStore, on: explaining });

const workerOptions = {
  connection: toWorkerConnectionOptions(redisConfig),
  prefix: BULLMQ_PREFIX,
  concurrency: WORKER_CONCURRENCY,
  // A crash may interrupt a run twice; the database allows three starts.
  maxStalledCount: 2,
};
const workers = [
  new Worker(QUEUE_NAMES.analysis, createAnalysisProcessor(probePool, analyses), workerOptions),
  new Worker(QUEUE_NAMES.cleanup, cleanupProcessor, workerOptions),
  ...(explaining
    ? [new Worker(QUEUE_NAMES.ai, createAiProcessor(explaining.explainer), workerOptions)]
    : []),
];

const heartbeat = createHeartbeat({ ping: () => healthClient.ping(), workers });

function onConnectionError(error: unknown): void {
  errorLogger.onError(error);
  heartbeat.recordError();
}

healthClient.on("error", onConnectionError);
analysisQueue.on("error", onConnectionError);
explaining?.queue.on("error", onConnectionError);
healthClient.on("ready", () => errorLogger.onReady());

for (const worker of workers) {
  worker.on("error", onConnectionError);
  worker.on("failed", (job, error) => console.error(describeJobFailure(worker.name, job, error)));
}

for (const pool of [probePool, analysisPool]) {
  pool.on("error", () => heartbeat.recordError());
}

heartbeat.start();
dispatcher.start();
deleter.start();
explanations.start();
listenForSource(source.server, SOURCE_SOCKET_PATH);
console.info(
  "DevMirror worker started (queues: " +
    workers.map(({ name }) => name).join(", ") +
    "; concurrency " +
    WORKER_CONCURRENCY +
    " each).",
);

const shutdown = createSignalShutdownHandler({
  label: "DevMirror worker",
  shutdown: createWorkerShutdown({
    workers,
    stopHeartbeat: () => heartbeat.stop(),
    interruptWork: async () => {
      analyses.stop();
      explaining?.explainer.stop();
      await Promise.all([dispatcher.stop(), deleter.stop(), explanations.stop(), source.close()]);
    },
    closeResources: () =>
      closeResourcesInParallel([
        { name: "PostgreSQL pool", close: () => probePool.end() },
        { name: "PostgreSQL analysis pool", close: () => analysisPool.end() },
        { name: "Redis health connection", close: () => closeRedisClient(healthClient) },
      ]),
  }),
});

process.once("SIGINT", (signal) => void shutdown(signal));
process.once("SIGTERM", (signal) => void shutdown(signal));
