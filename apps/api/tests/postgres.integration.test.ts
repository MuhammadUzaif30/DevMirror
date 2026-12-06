import { Resolver } from "node:dns";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { loadDatabaseConfig } from "../src/config/database.js";
import { createDatabasePool } from "../src/db/pool.js";
import { createPostgresProbe } from "../src/db/readiness.js";
import { CancellableDnsSocket } from "../src/db/socket.js";

const shouldRun = process.env.DEVMIRROR_RUN_POSTGRES_INTEGRATION === "1";

describe.skipIf(!shouldRun)("PostgreSQL integration", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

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

  it("connects through CancellableDnsSocket, resolving the host for every connection", async () => {
    // Pass-through spies: the real connect() and DNS queries still run.
    const connect = vi.spyOn(CancellableDnsSocket.prototype, "connect");
    const resolve4 = vi.spyOn(Resolver.prototype, "resolve4");
    const { host, port } = loadDatabaseConfig();
    const pool = createDatabasePool();

    try {
      // Two connections held at the same time: each one is new.
      const first = await pool.connect();
      const second = await pool.connect();
      first.release();
      second.release();

      expect(connect.mock.calls).toEqual([
        [port, host],
        [port, host],
      ]);
      expect(resolve4.mock.calls.filter((call) => call[0] === host)).toHaveLength(2);
      expect(
        process.getActiveResourcesInfo().filter((name) => name === "GetAddrInfoReqWrap"),
      ).toEqual([]);
    } finally {
      await pool.end();
    }
  });
});
