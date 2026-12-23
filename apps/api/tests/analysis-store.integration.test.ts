// The worker's analysis SQL on the real, migrated Compose database, as
// devmirror_worker; the API's side (submit, cancel) as devmirror_api. Runs in
// the db-roles container, which has every role's password (CI smoke step 02).
// The rows belong to throwaway users and are removed by the superuser.
import { randomBytes, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type AnalysisStore, type ClaimedRun, createAnalysisStore } from "../src/analysis/store.js";
import { WORKER_QUERY_LIMITS } from "../src/config/timeouts.js";
import { createDatabasePool } from "../src/db/pool.js";
import type { ScannedFile, ScanSummary } from "../src/scanner/scan.js";
import { createAdminPool, createRolePool } from "./db-privileges-helpers.js";

const shouldRun = process.env.DEVMIRROR_RUN_DB_PRIVILEGES === "1";
const SHA = "a".repeat(40);
const MINUTES = 60_000;

const files: ScannedFile[] = [
  {
    path: "a.ts",
    language: "typescript",
    sha256: "b".repeat(64),
    size: 3,
    lines: 1,
    generated: false,
    parse: "parsed",
    symbols: [],
  },
  {
    path: "A.ts",
    language: null,
    sha256: "c".repeat(64),
    size: 0,
    lines: 0,
    generated: true,
    parse: "skipped",
    symbols: [],
  },
];
const summary = { files: 2, entries: 3 } as ScanSummary;

describe.skipIf(!shouldRun)("analysis store", { timeout: 30_000 }, () => {
  let admin: Pool;
  let api: Pool;
  let worker: Pool;
  let store: AnalysisStore;
  let userId: string;
  const users: string[] = [];

  beforeAll(() => {
    admin = createAdminPool();
    api = createRolePool("api");
    worker = createRolePool("worker");
    store = createAnalysisStore(worker);
  });

  afterAll(async () => {
    await admin.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [users]);
    await Promise.allSettled([admin.end(), api.end(), worker.end()]);
  });

  beforeEach(async () => {
    userId = randomUUID();
    users.push(userId);
    await api.query("INSERT INTO users (id, display_name) VALUES ($1, 'Fake')", [userId]);
  });

  async function submit(user = userId): Promise<string> {
    const result = await api.query<{ id: string }>(
      "INSERT INTO analysis_runs (user_id, requested_name) VALUES ($1, 'fake/repository') RETURNING id",
      [user],
    );
    return result.rows[0]!.id;
  }

  async function claimed(runId: string): Promise<ClaimedRun> {
    const run = await store.claim(runId);
    expect(run).toBeDefined();
    return run!;
  }

  const gitHubId = randomBytes(4).readUInt32BE() + 1;
  const confirm = (run: ClaimedRun, commitSha = SHA) =>
    store.confirmRepository(
      run,
      { gitHubId, fullName: "Fake/Repository", defaultBranch: "main", commitSha },
      "scan-1",
    );
  const requestCancel = async (runId: string) =>
    (
      await api.query(
        `UPDATE analysis_runs SET cancel_requested_at = now()
         WHERE id = $1 AND status IN ('PENDING', 'QUEUED', 'RUNNING') AND cancel_requested_at IS NULL`,
        [runId],
      )
    ).rowCount;
  const row = async (runId: string): Promise<Record<string, unknown>> =>
    (await admin.query("SELECT * FROM analysis_runs WHERE id = $1", [runId])).rows[0];
  const age = (runId: string, minutes: number) =>
    admin.query(
      "UPDATE analysis_runs SET updated_at = now() - $2::int * interval '1 minute' WHERE id = $1",
      [runId, minutes],
    );
  const storedFiles = async (runId: string) =>
    (await admin.query("SELECT path FROM analysis_files WHERE analysis_id = $1", [runId])).rowCount;

  it("a run goes from submitted to published, with its files", async () => {
    const runId = await submit();
    expect(await store.pending()).toContain(runId);
    expect(await store.markQueued(runId)).toBe(true);
    expect(await store.pending()).not.toContain(runId);

    const run = await claimed(runId);
    expect(run).toMatchObject({ claim: 1, starts: 1, userId, requestedName: "fake/repository" });
    // Too late: a worker has the run.
    expect(await store.markQueued(runId)).toBe(false);
    expect(await confirm(run)).toBeDefined();
    expect(await store.reuse(run)).toBe(false);
    expect(await store.setStage(run, "SCANNING")).toBe(true);
    expect(await store.publish(run, files, summary)).toBe(true);
    expect(await row(runId)).toMatchObject({
      status: "COMPLETED",
      stage: null,
      commit_sha: SHA,
      engine_version: "scan-1",
      summary,
      reused_run_id: null,
    });
    expect(await storedFiles(runId)).toBe(2);

    // A finished run can never be started or changed again.
    expect(await store.claim(runId)).toBeUndefined();
    expect(await store.fail(run, "INTERRUPTED")).toBe(false);
    expect(await requestCancel(runId)).toBe(0);
    expect((await row(runId)).status).toBe("COMPLETED");
  });

  it("the same commit is reused; another user's result never is", async () => {
    const first = await claimed(await submit());
    await confirm(first);
    await store.publish(first, files, summary);

    const again = await claimed(await submit());
    await confirm(again);
    expect(await store.reuse(again)).toBe(true);
    expect(await row(again.runId)).toMatchObject({
      status: "COMPLETED",
      reused_run_id: first.runId,
      summary,
    });
    expect(await storedFiles(again.runId)).toBe(0);

    const newCommit = await claimed(await submit());
    await confirm(newCommit, "b".repeat(40));
    expect(await store.reuse(newCommit)).toBe(false);

    const other = randomUUID();
    users.push(other);
    await api.query("INSERT INTO users (id, display_name) VALUES ($1, 'Other')", [other]);
    const foreign = await claimed(await submit(other));
    await confirm(foreign);
    expect(await store.reuse(foreign)).toBe(false);
  });

  it("a cancel committed first always wins over publish and reuse", async () => {
    // An earlier result of the same commit, so that reuse would be possible.
    const earlier = await claimed(await submit());
    await confirm(earlier);
    await store.publish(earlier, files, summary);
    const run = await claimed(await submit());
    await confirm(run);
    expect(await requestCancel(run.runId)).toBe(1);
    expect(await store.check(run)).toBe("cancelled");
    expect(await store.reuse(run)).toBe(false);
    expect(await store.publish(run, files, summary)).toBe(false);
    expect(await storedFiles(run.runId)).toBe(0);
    // Whatever ended the attempt, the run is CANCELLED, never FAILED.
    expect(await store.fail(run, "TIMED_OUT")).toBe(true);
    expect(await row(run.runId)).toMatchObject({ status: "CANCELLED", error_code: null });
  });

  it("cancel and publish at the same moment: exactly one of them succeeds", async () => {
    for (let round = 0; round < 20; round += 1) {
      const run = await claimed(await submit());
      await confirm(run, round.toString(16).padStart(40, "0"));
      const [published, cancelled] = await Promise.all([
        store.publish(run, files, summary),
        requestCancel(run.runId),
      ]);
      expect(published ? 0 : 1).toBe(cancelled);
      expect(await storedFiles(run.runId)).toBe(published ? 2 : 0);
      if (!published) await store.fail(run, "INTERRUPTED");
    }
  });

  it("a cancel waits for a publish in progress and then finds a finished run", async () => {
    const run = await claimed(await submit());
    await confirm(run);
    const publisher = await worker.connect();

    try {
      await publisher.query("BEGIN");
      await publisher.query(
        "UPDATE analysis_runs SET status = 'COMPLETED', summary = '{}', completed_at = now() WHERE id = $1",
        [run.runId],
      );
      const cancelling = requestCancel(run.runId);
      const first = await Promise.race([
        cancelling,
        new Promise((resolve) => setTimeout(resolve, 200, "waiting")),
      ]);
      expect(first).toBe("waiting");
      await publisher.query("COMMIT");
      expect(await cancelling).toBe(0);
    } finally {
      publisher.release();
    }
  });

  it("only the latest claim may write", async () => {
    const runId = await submit();
    const crashed = await claimed(runId);
    const current = await claimed(runId);
    expect(current).toMatchObject({ claim: 2, starts: 2 });

    expect(await store.check(crashed)).toBe("lost");
    expect(await confirm(crashed)).toBeUndefined();
    const repositories = "SELECT 1 FROM repositories WHERE owner_user_id = $1";
    expect((await admin.query(repositories, [userId])).rowCount).toBe(0);
    await confirm(current);
    expect(await store.setStage(crashed, "SCANNING")).toBe(false);
    expect(await store.publish(crashed, files, summary)).toBe(false);
    expect(await store.fail(crashed, "INTERRUPTED")).toBe(false);
    expect(await store.requeueForShutdown(crashed)).toBe(false);
    expect(await store.publish(current, files, summary)).toBe(true);
  });

  it("a run starts three times at most, then fails as INTERRUPTED", async () => {
    const runId = await submit();
    for (let start = 1; start <= 3; start += 1) await claimed(runId);
    expect(await store.claim(runId)).toBeUndefined();
    expect(await row(runId)).toMatchObject({ status: "FAILED", error_code: "INTERRUPTED" });
  });

  it("a clean shutdown uses no start, ten times at most", async () => {
    const runId = await submit();

    for (let count = 0; count < 10; count += 1) {
      const run = await claimed(runId);
      expect(run.starts).toBe(1);
      expect(await store.requeueForShutdown(run)).toBe(true);
    }

    expect(await store.requeueForShutdown(await claimed(runId))).toBe(false);
  });

  it("a rate-limit wait uses no start, ten minutes at most in total", async () => {
    const runId = await submit();

    for (const [waitMs, accepted] of [
      [6 * MINUTES, true],
      [4 * MINUTES + 1, false],
      [4 * MINUTES, true],
      [1, false],
    ] as const) {
      const run = await claimed(runId);
      expect(await store.waitForRateLimit(run, waitMs)).toBe(accepted);

      if (accepted) {
        expect(await row(runId)).toMatchObject({ status: "QUEUED", starts: run.starts - 1 });
      }
    }

    // A wait of days, as a hostile or broken answer could ask for, is refused too.
    const other = await claimed(runId);
    expect(await store.waitForRateLimit(other, 9e15)).toBe(false);
    expect(await store.fail(other, "GITHUB_RATE_LIMITED", 60 * MINUTES)).toBe(true);
    const failed = await row(runId);
    expect(failed.error_code).toBe("GITHUB_RATE_LIMITED");
    expect((failed.retry_at as Date).getTime()).toBeGreaterThan(Date.now() + 59 * MINUTES);
  });

  it("a vanished run is interrupted, a legitimately delayed one is not", async () => {
    const runId = await submit();
    const run = await claimed(runId);
    expect(await store.quiet(10 * MINUTES)).not.toContain(runId);
    await age(runId, 11);
    expect(await store.quiet(10 * MINUTES)).toContain(runId);

    // Waiting on purpose, for a time that ended less than ten minutes ago.
    await store.waitForRateLimit(run, 5 * MINUTES);
    await age(runId, 14);
    expect(await store.quiet(10 * MINUTES)).not.toContain(runId);
    expect(await store.interrupt(runId, 10 * MINUTES)).toBe(false);

    await admin.query(
      "UPDATE analysis_runs SET retry_at = now() - interval '11 minutes' WHERE id = $1",
      [runId],
    );
    expect(await store.interrupt(runId, 10 * MINUTES)).toBe(true);
    expect(await row(runId)).toMatchObject({ status: "FAILED", error_code: "INTERRUPTED" });
  });

  it("waiting runs are cancelled without a worker; a claim honours a cancel", async () => {
    const waiting = await submit();
    await requestCancel(waiting);
    expect(await store.pending()).not.toContain(waiting);
    expect(await store.cancelWaiting()).toContain(waiting);
    expect((await row(waiting)).status).toBe("CANCELLED");

    const running = await claimed(await submit());
    await requestCancel(running.runId);
    expect(await store.cancelWaiting()).not.toContain(running.runId);
    expect(await store.claim(running.runId)).toBeUndefined();
    expect((await row(running.runId)).status).toBe("CANCELLED");
  });

  it("the worker's statements end instead of waiting for a lock for ever", async () => {
    const run = await claimed(await submit());
    const limited = createDatabasePool({ ...WORKER_QUERY_LIMITS, lock_timeout: 200 });
    const holder = await admin.connect();

    try {
      const setting = await limited.query("SHOW statement_timeout");
      expect(setting.rows).toEqual([{ statement_timeout: "15s" }]);
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM analysis_runs WHERE id = $1 FOR UPDATE", [run.runId]);
      await expect(
        limited.query("UPDATE analysis_runs SET stage = NULL WHERE id = $1", [run.runId]),
      ).rejects.toMatchObject({ code: "55P03" });
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
      await limited.end();
    }
  });

  it("one active run per user, enforced by the database", async () => {
    await submit();
    await expect(submit()).rejects.toMatchObject({ code: "23505" });
  });

  it("old failed runs are deleted after 30 days; completed runs and usage records stay", async () => {
    const old = await claimed(await submit());
    await store.recordGitHubRequests(old, 3);
    await store.fail(old, "INTERRUPTED");
    const recent = await claimed(await submit());
    await store.fail(recent, "INTERRUPTED");
    const completed = await claimed(await submit());
    await confirm(completed);
    await store.publish(completed, files, summary);
    await admin.query(
      `UPDATE analysis_runs SET completed_at = now() - interval '31 days' WHERE id = ANY($1::uuid[])`,
      [[old.runId, completed.runId]],
    );

    expect(await store.deleteOldRuns()).toBeGreaterThanOrEqual(1);
    expect(await row(old.runId)).toBeUndefined();
    expect(await row(recent.runId)).toBeDefined();
    expect(await row(completed.runId)).toBeDefined();
    const usage = await api.query(
      "SELECT units_consumed FROM usage_records WHERE analysis_id = $1",
      [old.runId],
    );
    expect(usage.rows).toEqual([{ units_consumed: 3 }]);
  });
});
