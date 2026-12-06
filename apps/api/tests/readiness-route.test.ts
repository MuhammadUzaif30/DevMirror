import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";

const ok = async () => undefined;
const failing = (detail: string) => async () => {
  throw new Error(detail);
};
const never = () => new Promise<void>(() => undefined);

describe("GET /api/v1/ready with PostgreSQL and Redis", () => {
  it.each([
    [ok, ok, 200, "ok", "ok", "ok"],
    [ok, failing("redis down"), 503, "unavailable", "ok", "unavailable"],
    [failing("postgres down"), ok, 503, "unavailable", "unavailable", "ok"],
    [
      failing("postgres down"),
      failing("redis down"),
      503,
      "unavailable",
      "unavailable",
      "unavailable",
    ],
  ] as const)(
    "combination %#: HTTP %i with postgres=%s redis=%s",
    async (probePostgres, probeRedis, httpStatus, status, postgres, redis) => {
      const response = await request(createApp({ probePostgres, probeRedis })).get("/api/v1/ready");

      expect(response.status).toBe(httpStatus);
      expect(response.body).toEqual({
        status,
        service: "api",
        dependencies: { postgres, redis },
      });
    },
  );

  it("runs both probes in parallel", async () => {
    const started: string[] = [];
    let releasePostgres!: () => void;
    const app = createApp({
      probePostgres: () => {
        started.push("postgres");
        return new Promise<void>((resolve) => {
          releasePostgres = resolve;
        });
      },
      probeRedis: async () => {
        started.push("redis");
      },
    });

    const pending = request(app).get("/api/v1/ready");
    const responsePromise = pending.then((response) => response);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(started).toEqual(["postgres", "redis"]);
    releasePostgres();
    expect((await responsePromise).status).toBe(200);
  });

  it("answers within the overall deadline when both probes hang", async () => {
    const app = createApp({ probePostgres: never, probeRedis: never, readinessTimeoutMs: 60 });
    const startedAt = Date.now();
    const response = await request(app).get("/api/v1/ready");
    const elapsed = Date.now() - startedAt;

    expect(response.status).toBe(503);
    expect(response.body.dependencies).toEqual({ postgres: "unavailable", redis: "unavailable" });
    // One shared deadline, not one per probe in sequence.
    expect(elapsed).toBeGreaterThanOrEqual(55);
    expect(elapsed).toBeLessThan(500);
  });

  it("reports only the slow dependency as unavailable at the deadline", async () => {
    const app = createApp({ probePostgres: ok, probeRedis: never, readinessTimeoutMs: 40 });
    const response = await request(app).get("/api/v1/ready");

    expect(response.status).toBe(503);
    expect(response.body.dependencies).toEqual({ postgres: "ok", redis: "unavailable" });
  });

  it("treats a probe that throws synchronously as unavailable", async () => {
    const app = createApp({
      probePostgres: ok,
      probeRedis: () => {
        throw new Error("thrown before returning a promise");
      },
    });
    const response = await request(app).get("/api/v1/ready");

    expect(response.status).toBe(503);
    expect(response.body.dependencies.redis).toBe("unavailable");
  });

  it("never returns error details, passwords, or URLs", async () => {
    const app = createApp({
      probePostgres: failing("password=pg-secret host=postgres"),
      probeRedis: failing("WRONGPASS redis://:redis-secret@redis:6379"),
    });
    const response = await request(app).get("/api/v1/ready");
    const body = JSON.stringify(response.body);

    expect(body).not.toContain("secret");
    expect(body).not.toContain("redis://");
    expect(body).not.toContain("WRONGPASS");
  });

  it("keeps liveness independent of both dependencies", async () => {
    const app = createApp({ probePostgres: failing("down"), probeRedis: never });
    const response = await request(app).get("/api/v1/health");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: "ok", service: "api" });
  });
});
