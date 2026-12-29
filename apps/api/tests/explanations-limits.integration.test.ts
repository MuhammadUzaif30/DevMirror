// The count of the AI requests on the real, migrated database, as
// devmirror_worker. Runs in the db-roles container (CI smoke step 02), like
// analysis-store.integration.test.ts.
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { WORKER_QUERY_LIMITS } from "../src/config/timeouts.js";
import {
  AiLimitError,
  createAiLimits,
  dayStart,
  nextDay,
  withLimits,
} from "../src/explanations/limits.js";
import { createAdminPool, createRolePool } from "./db-privileges-helpers.js";
import { createFakeAiProvider } from "./fake-ai-provider.js";

const shouldRun = process.env.DEVMIRROR_RUN_DB_PRIVILEGES === "1";

describe.skipIf(!shouldRun)("the count of the AI requests", { timeout: 30_000 }, () => {
  let admin: Pool;
  let worker: Pool;

  beforeAll(() => {
    admin = createAdminPool();
    worker = createRolePool("worker", WORKER_QUERY_LIMITS);
  });

  const clean = () => admin.query("DELETE FROM ai_requests WHERE model = 'fake-model'");
  beforeEach(clean);

  afterAll(async () => {
    await clean();
    await Promise.allSettled([admin.end(), worker.end()]);
  });

  const limits = (requestsPerDay: number, requestsPerMinute = 100) =>
    createAiLimits(worker, { requestsPerDay, requestsPerMinute });
  /** Requests of an earlier time. */
  const earlier = (count: number, interval: string, outcome: string | null = "OK") =>
    admin.query(
      `INSERT INTO ai_requests (model, created_at, outcome)
       SELECT 'fake-model', now() - $2::interval, $3 FROM generate_series(1, $1)`,
      [count, interval, outcome],
    );

  it("stops at the limit of the day, also with many at the same time", async () => {
    const counter = limits(5);
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, () => counter.reserve("fake-model")),
    );
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(5);
    const refused = results.find(({ status }) => status === "rejected") as PromiseRejectedResult;
    const error = refused.reason as AiLimitError;
    expect(error).toBeInstanceOf(AiLimitError);
    expect(error.limit).toBe("DAY");
    // Midnight in California, at most 25 hours away.
    expect(error.until.getTime()).toBeGreaterThan(Date.now());
    expect(error.until.getTime()).toBeLessThanOrEqual(Date.now() + 25 * 3_600_000);
    expect(error.until.toLocaleTimeString("en-GB", { timeZone: "America/Los_Angeles" })).toBe(
      "00:00:00",
    );
  });

  it("waits for a worker that is just counting", async () => {
    const other = await admin.connect();

    try {
      await other.query("BEGIN");
      await other.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('devmirror:ai-requests', 0))",
      );
      await other.query("INSERT INTO ai_requests (model) VALUES ('fake-model')");
      const reserved = limits(1)
        .reserve("fake-model")
        .catch((error: unknown) => error);
      await new Promise((resolve) => setTimeout(resolve, 300));
      await other.query("COMMIT");
      expect(await reserved).toMatchObject({ limit: "DAY" });
    } finally {
      other.release();
    }
  });

  it("counts refused, failed and unfinished requests, but not those of earlier days", async () => {
    await earlier(10, "2 days");
    const fake = createFakeAiProvider({ fails: "BUSY" }, { fails: "NO_ANSWER" }, { json: {} });
    const provider = withLimits(fake.provider, limits(3));
    const request = {
      instructions: "",
      input: "",
      schema: {},
      signal: new AbortController().signal,
    };
    await expect(provider.ask(request)).rejects.toMatchObject({ code: "BUSY" });
    await expect(provider.ask(request)).rejects.toMatchObject({ code: "NO_ANSWER" });
    await expect(provider.ask(request)).resolves.toMatchObject({ json: {} });
    await expect(provider.ask(request)).rejects.toMatchObject({ limit: "DAY" });
    expect(fake.requests).toHaveLength(3);
    const rows = await admin.query(
      `SELECT outcome, input_tokens FROM ai_requests
       WHERE created_at > now() - interval '1 day' ORDER BY created_at`,
    );
    expect(rows.rows).toEqual([
      { outcome: "BUSY", input_tokens: null },
      { outcome: "NO_ANSWER", input_tokens: null },
      { outcome: "OK", input_tokens: 1000 },
    ]);
  });

  it("waits for the oldest request of the last minute", async () => {
    const counter = limits(100, 2);
    await counter.reserve("fake-model");
    await counter.reserve("fake-model");
    const error = (await counter.reserve("fake-model").catch((e: unknown) => e)) as AiLimitError;
    expect(error.limit).toBe("MINUTE");
    const wait = error.until.getTime() - Date.now();
    expect(wait).toBeGreaterThan(50_000);
    expect(wait).toBeLessThanOrEqual(61_000);
    await admin.query("UPDATE ai_requests SET created_at = created_at - interval '61 seconds'");
    await expect(counter.reserve("fake-model")).resolves.toBeTypeOf("string");
  });

  it.each(["DAY_LIMIT", "COSTS"] as const)("asks no more today after %s", async (outcome) => {
    const counter = limits(100);
    await counter.finish(await counter.reserve("fake-model"), outcome);
    await expect(counter.reserve("fake-model")).rejects.toMatchObject({ limit: "DAY" });
    // Another worker knows it from the database, this one also if it was not written down.
    await expect(limits(100).reserve("fake-model")).rejects.toMatchObject({ limit: "DAY" });
    await admin.query("UPDATE ai_requests SET outcome = NULL");
    await expect(counter.reserve("fake-model")).rejects.toMatchObject({ limit: "DAY" });
    await admin.query(
      "UPDATE ai_requests SET outcome = $1, created_at = created_at - interval '2 days'",
      [outcome],
    );
    await expect(limits(100).reserve("fake-model")).resolves.toBeTypeOf("string");
  });

  // Fixed times, worked out by hand: California is 8 hours behind UTC, 7 in summer.
  it.each([
    ["2026-12-29T07:59:59Z", "2026-12-28T08:00:00Z", "2026-12-29T08:00:00Z"],
    ["2026-12-29T08:00:00Z", "2026-12-29T08:00:00Z", "2026-12-30T08:00:00Z"],
    ["2026-07-01T06:59:59Z", "2026-06-30T07:00:00Z", "2026-07-01T07:00:00Z"],
    // The days on which the clocks change have 23 and 25 hours.
    ["2026-03-08T20:00:00Z", "2026-03-08T08:00:00Z", "2026-03-09T07:00:00Z"],
    ["2026-11-01T20:00:00Z", "2026-11-01T07:00:00Z", "2026-11-02T08:00:00Z"],
  ])("knows the day of %s", async (time, start, end) => {
    const { rows } = await worker.query(
      `SELECT ${dayStart("$1::timestamptz")} AS start, ${nextDay("$1::timestamptz")} AS end`,
      [time],
    );
    expect(rows).toEqual([{ start: new Date(start), end: new Date(end) }]);
  });

  it("counts from midnight in California, not one second earlier", async () => {
    const midnight = new Date(Math.floor(Date.now() / 60_000) * 60_000);

    while (
      midnight.toLocaleTimeString("en-GB", { timeZone: "America/Los_Angeles" }) !== "00:00:00"
    ) {
      midnight.setTime(midnight.getTime() - 60_000);
    }

    const add = (seconds: number) =>
      admin.query("INSERT INTO ai_requests (model, created_at) VALUES ('fake-model', $1)", [
        new Date(midnight.getTime() + seconds * 1000),
      ]);
    await add(-1);
    await expect(limits(1).reserve("fake-model")).resolves.toBeTypeOf("string");
    await clean();
    await add(0);
    await expect(limits(1).reserve("fake-model")).rejects.toMatchObject({ limit: "DAY" });
  });
});
