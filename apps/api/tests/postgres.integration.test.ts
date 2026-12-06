import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { createDatabasePool } from "../src/db/pool.js";
import { createPostgresProbe } from "../src/db/readiness.js";

const shouldRun = process.env.DEVMIRROR_RUN_POSTGRES_INTEGRATION === "1";

describe.skipIf(!shouldRun)("PostgreSQL integration", () => {
  it("connects to PostgreSQL and reports the API ready", async () => {
    const pool = createDatabasePool();

    try {
      const queryResult = await pool.query<{ result: number }>("SELECT 1 AS result");
      expect(queryResult.rows[0]?.result).toBe(1);

      // This test covers PostgreSQL only; Redis is replaced by a passing
      // probe here and tested against a real server in its own test.
      const app = createApp({
        probePostgres: createPostgresProbe(pool),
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
    } finally {
      await pool.end();
    }
  });
});
