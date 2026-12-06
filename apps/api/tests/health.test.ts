import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";

describe("GET /api/v1/health", () => {
  it("returns a successful liveness response", async () => {
    const app = createApp({
      probePostgres: async () => undefined,
      probeRedis: async () => undefined,
    });
    const response = await request(app).get("/api/v1/health");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      status: "ok",
      service: "api",
    });
  });
});

describe("GET /api/v1/ready", () => {
  it("returns ready when PostgreSQL and Redis respond", async () => {
    const app = createApp({
      probePostgres: async () => undefined,
      probeRedis: async () => undefined,
    });
    const response = await request(app).get("/api/v1/ready");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      status: "ok",
      service: "api",
      dependencies: {
        postgres: "ok",
        redis: "ok",
      },
    });
  });

  it("returns unavailable when a delayed PostgreSQL probe exceeds its deadline", async () => {
    let releaseProbe!: () => void;
    const delayedProbe = new Promise<void>((resolve) => {
      releaseProbe = resolve;
    });
    const app = createApp({
      probePostgres: () => delayedProbe,
      probeRedis: async () => undefined,
      readinessTimeoutMs: 25,
    });
    const response = await request(app).get("/api/v1/ready");

    expect(response.status).toBe(503);
    expect(response.body.dependencies.postgres).toBe("unavailable");
    releaseProbe();
  });

  it("returns unavailable without leaking database errors", async () => {
    const app = createApp({
      probePostgres: async () => {
        throw new Error("database connection details must not be returned");
      },
      probeRedis: async () => undefined,
    });
    const response = await request(app).get("/api/v1/ready");

    expect(response.status).toBe(503);
    expect(response.body).toEqual({
      status: "unavailable",
      service: "api",
      dependencies: {
        postgres: "unavailable",
        redis: "ok",
      },
    });
    expect(JSON.stringify(response.body)).not.toContain("database connection details");
  });
});
