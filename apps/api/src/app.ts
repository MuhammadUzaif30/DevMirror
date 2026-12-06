import type { HealthResponse, ReadinessResponse } from "@devmirror/shared";
import express from "express";
import { HTTP_READINESS_TIMEOUT_MS } from "./config/timeouts.js";

export interface AppDependencies {
  probePostgres: () => Promise<void>;
  readinessTimeoutMs?: number;
}

export function createApp({
  probePostgres,
  readinessTimeoutMs = HTTP_READINESS_TIMEOUT_MS,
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

  app.get("/api/v1/ready", async (_request, response) => {
    let timeout: ReturnType<typeof setTimeout> | undefined;

    try {
      await Promise.race([
        probePostgres(),
        new Promise<never>((_resolve, reject) => {
          timeout = setTimeout(
            () => reject(new Error("PostgreSQL readiness probe timed out.")),
            readinessTimeoutMs,
          );
        }),
      ]);

      const payload: ReadinessResponse = {
        status: "ok",
        service: "api",
        dependencies: {
          postgres: "ok",
        },
      };

      response.status(200).json(payload);
    } catch {
      const payload: ReadinessResponse = {
        status: "unavailable",
        service: "api",
        dependencies: {
          postgres: "unavailable",
        },
      };

      response.status(503).json(payload);
    } finally {
      if (timeout !== undefined) {
        clearTimeout(timeout);
      }
    }
  });

  return app;
}
