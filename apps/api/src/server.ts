import { createGraphService } from "./analysis/graph.js";
import { createExplanationService } from "./explanations/read.js";
import { createPersonalService } from "./flows/personal.js";
import { createFlowService } from "./flows/service.js";
import { createAnalysisService } from "./analysis/service.js";
import { createApp } from "./app.js";
import { describeAuthConfig, loadAuthConfig } from "./auth/config.js";
import { createGitHubProvider } from "./auth/github.js";
import { createGoogleProvider } from "./auth/google.js";
import { createAuthHttp } from "./auth/http.js";
import { createPostgresIdentityStore } from "./auth/identity.js";
import { createPostgresOAuthTransactionStore, startAuthSweep } from "./auth/oauth-transactions.js";
import {
  describeProviderConfig,
  loadGitHubSignInConfig,
  loadGoogleSignInConfig,
} from "./auth/provider-config.js";
import { createSessionService } from "./auth/session-service.js";
import { createPostgresSessionStore } from "./auth/session-store.js";
import { API_QUERY_LIMITS } from "./config/timeouts.js";
import { createDatabasePool } from "./db/pool.js";
import { createPostgresProbe } from "./db/readiness.js";
import { closeRedisClient, createRedisClient } from "./redis/client.js";
import { createRedisProbe } from "./redis/readiness.js";
import { closeResourcesInParallel, createShutdownHandler } from "./server-lifecycle.js";
import { requestSource } from "./source/client.js";

const port = Number(process.env.API_PORT ?? "4000");

if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  throw new Error("API_PORT must be an integer from 1 to 65535.");
}

// Sign-in sessions behind the owner-only gate (ADR 0002). Missing or invalid
// settings do not stop the API: every auth route then answers 503 (fail
// closed) and /health and /ready are unaffected. The line names settings only.
const authConfig = loadAuthConfig();
console.info(describeAuthConfig(authConfig));
// Each sign-in provider is optional (all-or-nothing settings). A partial or
// invalid configuration, or an unreadable secret file, stops startup here.
const googleSignIn = loadGoogleSignInConfig();
const gitHubSignIn = loadGitHubSignInConfig();
console.info(describeProviderConfig("Google", googleSignIn));
console.info(describeProviderConfig("GitHub", gitHubSignIn));
const authHttp = createAuthHttp();

const pool = createDatabasePool(API_QUERY_LIMITS);
// Connects in the background: the API starts even while Redis is down and
// reports itself not ready until the connection succeeds.
const redis = createRedisClient();
const app = createApp({
  probePostgres: createPostgresProbe(pool),
  probeRedis: createRedisProbe(redis),
  analysis: {
    service: createAnalysisService(pool),
    graph: createGraphService(pool),
    flows: createFlowService(pool),
    personal: createPersonalService(pool),
    explanations: createExplanationService(pool),
    source: requestSource,
  },
  auth: {
    config: authConfig,
    sessions: authConfig.ok
      ? createSessionService({
          store: createPostgresSessionStore(pool),
          owner: authConfig.owner,
        })
      : undefined,
    signIn: {
      transactions: createPostgresOAuthTransactionStore(pool),
      identities: createPostgresIdentityStore(pool),
      google: googleSignIn.configured
        ? createGoogleProvider({ credentials: googleSignIn, http: authHttp })
        : undefined,
      github: gitHubSignIn.configured
        ? createGitHubProvider({ credentials: gitHubSignIn, http: authHttp })
        : undefined,
    },
  },
});

// Expired sessions and sign-in transactions: swept at startup and hourly
// (only with a valid auth configuration; the timer never keeps the API alive).
const stopAuthSweep = authConfig.ok ? startAuthSweep(pool) : () => undefined;

function closeResources(): Promise<void> {
  stopAuthSweep();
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
