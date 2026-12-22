import type { HealthResponse, ReadinessResponse } from "@devmirror/shared";
import express from "express";
import {
  type AnalysisDependencies,
  createAnalysisRouter,
  createRepositoriesRouter,
} from "./analysis/routes.js";
import { type AuthDependencies, createAuthRouter } from "./auth/routes.js";
import { HTTP_READINESS_TIMEOUT_MS } from "./config/timeouts.js";

type DependencyStatus = ReadinessResponse["dependencies"]["postgres"];

export interface AppDependencies {
  probePostgres: () => Promise<void>;
  probeRedis: () => Promise<void>;
  readinessTimeoutMs?: number;
  /**
   * Sign-in sessions and the owner-only gate. Without it (or with an invalid
   * configuration) every /api/v1/auth route answers 503: fail closed.
   */
  auth?: AuthDependencies;
  /** Repository analyses, behind the same guards. Without it the routes do not exist. */
  analysis?: Omit<AnalysisDependencies, "probeRedis">;
}

/**
 * Runs one probe against a shared deadline. Any failure (rejection, a
 * synchronous throw, or the deadline) becomes "unavailable"; error details
 * are never returned to the client.
 */
function checkDependency(
  probe: () => Promise<void>,
  deadline: Promise<never>,
): Promise<DependencyStatus> {
  return Promise.race([Promise.resolve().then(probe), deadline]).then(
    () => "ok" as const,
    () => "unavailable" as const,
  );
}

export function createApp({
  probePostgres,
  probeRedis,
  readinessTimeoutMs = HTTP_READINESS_TIMEOUT_MS,
  auth,
  analysis,
}: AppDependencies) {
  const app = express();

  app.disable("x-powered-by");

  app.get("/api/v1/health", (_request, response) => {
    const payload: HealthResponse = {
      status: "ok",
      service: "api",
    };

    response.status(200).json(payload);
  });

  // Readiness requires both PostgreSQL and Redis. The probes run in parallel
  // and share one overall deadline, so the response never takes longer than
  // readinessTimeoutMs, whichever dependency is slow.
  app.get("/api/v1/ready", async (_request, response) => {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(
        () => reject(new Error("Readiness probes timed out.")),
        readinessTimeoutMs,
      );
    });
    // The deadline may reject after both probes have finished; that is expected.
    deadline.catch(() => undefined);

    try {
      const [postgres, redis] = await Promise.all([
        checkDependency(probePostgres, deadline),
        checkDependency(probeRedis, deadline),
      ]);
      const ready = postgres === "ok" && redis === "ok";
      const payload: ReadinessResponse = {
        status: ready ? "ok" : "unavailable",
        service: "api",
        dependencies: {
          postgres,
          redis,
        },
      };

      response.status(ready ? 200 : 503).json(payload);
    } finally {
      if (timeout !== undefined) {
        clearTimeout(timeout);
      }
    }
  });

  app.use("/api/v1/auth", createAuthRouter(auth));

  if (analysis) {
    app.use("/api/v1/repositories", createRepositoriesRouter(auth, { ...analysis, probeRedis }));
    app.use("/api/v1/analysis", createAnalysisRouter(auth, { ...analysis, probeRedis }));
  }

  return app;
}
