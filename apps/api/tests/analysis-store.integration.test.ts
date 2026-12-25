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
import type { ScanResult } from "../src/scanner/client.js";
import type { Links } from "../src/scanner/relations.js";
import { SCAN_LIMITS } from "../src/scanner/limits.js";
import type { ScannedFile, ScanSummary } from "../src/scanner/scan.js";
import { emptyParseSummary } from "../src/scanner/symbols.js";
import { createAnalysisService } from "../src/analysis/service.js";
import { createAnalysisRunner } from "../src/analysis/run.js";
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
const parse = emptyParseSummary();
const links: Links = {
  packages: [],
  routes: [],
  relations: [],
  outcomes: [{ status: "resolved", counts: {} }, null],
};
const result: ScanResult = { files, summary, parse, links };

/** 75 files with 2,000 symbols each: the most one run may have. */
const largest: ScanResult = {
  files: Array.from({ length: 75 }, (_, index) => ({
    ...files[0]!,
    path: `src/${index}.ts`,
    lines: 2_000,
    symbols: Array.from({ length: 2_000 }, (_unused, position) => {
      // One class for every ten symbols, like real code: most rows have a parent.
      const parent = position - (position % 10);
      const member = position !== parent;
      return {
        kind: member ? ("method" as const) : ("class" as const),
        name: member ? `method${position}` : `Class${position}`,
        qualifiedName: member ? `Class${parent}.method${position}` : `Class${position}`,
        startLine: position + 1,
        endLine: position + 1,
        parent: member ? parent : null,
        exported: !member,
      };
    }),
  })),
  summary: { files: 75, entries: 76 } as ScanSummary,
  parse: { ...parse, symbols: 150_000 },
  links: { ...links, outcomes: Array(75).fill({ status: "resolved", counts: {} }) },
};

describe.skipIf(!shouldRun)("analysis store", { timeout: 90_000 }, () => {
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
  const storedSymbols = async (runId: string): Promise<number> =>
    (
      await admin.query(
        `SELECT count(*)::int AS n FROM symbols JOIN analysis_files AS file ON file.id = file_id
         WHERE analysis_id = $1`,
        [runId],
      )
    ).rows[0].n;
  /** Resolves once symbols are being written, in a transaction nobody can see into yet. */
  const symbolsBeingWritten = () =>
    expect
      .poll(
        async () =>
          (
            await admin.query(
              `SELECT 1 FROM pg_stat_activity
               WHERE usename = 'devmirror_worker' AND xact_start IS NOT NULL
                 AND query LIKE 'INSERT INTO symbols%'`,
            )
          ).rowCount,
        { timeout: 10_000, interval: 5 },
      )
      .toBe(1);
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
    expect(await store.publish(run, result)).toBe(true);
    expect(await row(runId)).toMatchObject({
      status: "COMPLETED",
      stage: null,
      commit_sha: SHA,
      engine_version: "scan-1",
      summary: { ...summary, parse },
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
    await store.publish(first, result);

    const again = await claimed(await submit());
    await confirm(again);
    expect(await store.reuse(again)).toBe(true);
    expect(await row(again.runId)).toMatchObject({
      status: "COMPLETED",
      reused_run_id: first.runId,
      summary: { ...summary, parse },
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
    await store.publish(earlier, result);
    const run = await claimed(await submit());
    await confirm(run);
    expect(await requestCancel(run.runId)).toBe(1);
    expect(await store.check(run)).toBe("cancelled");
    expect(await store.reuse(run)).toBe(false);
    expect(await store.publish(run, result)).toBe(false);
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
        store.publish(run, result),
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

  it("the largest result: published and deleted well inside the time limits", async () => {
    const service = createAnalysisService(api);
    const run = await claimed(await submit());
    const repositoryId = (await confirm(run))!;
    let started = performance.now();
    const publishing = store.publish(run, largest);
    await symbolsBeingWritten();
    // Nothing of it can be seen before the end.
    expect((await service.get(userId, run.runId))!.status).toBe("RUNNING");
    expect(await service.files(userId, run.runId, 1)).toEqual([]);
    expect([await storedFiles(run.runId), await storedSymbols(run.runId)]).toEqual([0, 0]);
    expect(await publishing).toBe(true);
    const publishMs = performance.now() - started;
    expect([await storedFiles(run.runId), await storedSymbols(run.runId)]).toEqual([75, 150_000]);

    started = performance.now();
    expect(await service.deleteRepository(userId, repositoryId)).toBe("deleted");
    const deleteMs = performance.now() - started;
    console.info(
      `Largest result: published in ${Math.round(publishMs)} ms, deleted in ${Math.round(deleteMs)} ms.`,
    );
    expect(await storedSymbols(run.runId)).toBe(0);
    // One statement deletes everything: half of what a statement may take.
    expect(deleteMs).toBeLessThan(WORKER_QUERY_LIMITS.statement_timeout / 2);
    expect(publishMs).toBeLessThan(60_000);
  });

  it("a cancel while symbols are written does not wait, and nothing is stored", async () => {
    const run = await claimed(await submit());
    await confirm(run);
    // Without a signal the last statement alone has to notice it.
    const publishing = store.publish(run, largest);
    await symbolsBeingWritten();
    const started = performance.now();
    expect(await requestCancel(run.runId)).toBe(1);
    expect(performance.now() - started).toBeLessThan(500);
    expect(await publishing).toBe(false);
    expect([await storedFiles(run.runId), await storedSymbols(run.runId)]).toEqual([0, 0]);
  });

  it.each([
    ["a cancel", "CANCELLED"],
    ["a shutdown (SIGTERM)", "QUEUED"],
  ])("%s stops the worker between two batches and leaves nothing", async (what, status) => {
    const runId = await submit();
    const log: string[] = [];
    const runner = createAnalysisRunner({
      store,
      gitHub: {
        authenticate: async () => undefined,
        getRepository: async () => ({
          repository: {
            id: gitHubId,
            fullName: "Fake/Repository",
            private: false,
            visibility: "public",
            defaultBranch: "main",
          },
        }),
        getBranchHead: async () => ({ sha: SHA }),
        streamArchive: (
          _o: string,
          _r: string,
          _s: string,
          _x: object,
          use: (body: never) => unknown,
        ) => use(undefined as never),
      } as never,
      scan: async () => ({ ...largest, summary: { ...largest.summary, commitVerified: true } }),
      limits: SCAN_LIMITS,
      cancelPollMs: 50,
      log: { info: (line: string) => log.push(line), error: (line: string) => log.push(line) },
    });
    const job = { data: { runId }, moveToDelayed: async () => {}, moveToWait: async () => {} };
    const processing = runner.process(job).catch((error: Error) => error.name);
    await symbolsBeingWritten();
    const started = performance.now();

    if (what === "a cancel") {
      expect(await requestCancel(runId)).toBe(1);
    } else {
      // What the worker's SIGTERM handler calls first.
      runner.stop();
    }

    expect(await processing).toBe(what === "a cancel" ? undefined : "WaitingError");
    // The worker has 5 s to finish its job after SIGTERM.
    expect(performance.now() - started).toBeLessThan(3_000);
    expect((await row(runId)).status).toBe(status);
    expect(log.join("\n")).not.toMatch(/Class|method|src\//);
    expect([await storedFiles(runId), await storedSymbols(runId)]).toEqual([0, 0]);

    if (status === "QUEUED") {
      // The next start is not hindered by anything the first one left.
      const next = await claimed(runId);
      await confirm(next);
      expect(await store.publish(next, result)).toBe(true);
      expect(await storedFiles(runId)).toBe(2);
    }
  });

  it("a connection lost while symbols are written: an error, no crash, nothing stored", async () => {
    // The real pool; without its error listener the lost connection would be
    // an uncaught exception here, and the end of the worker in production.
    const pool = createDatabasePool(WORKER_QUERY_LIMITS);

    try {
      const run = await claimed(await submit());
      await confirm(run);
      const publishing = createAnalysisStore(pool)
        .publish(run, largest)
        .catch(() => "connection lost");
      const writing = "pid <> pg_backend_pid() AND query LIKE 'INSERT INTO symbols%'";
      await expect
        .poll(
          async () =>
            (
              await admin.query(
                `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
                 WHERE state = 'active' AND ${writing}`,
              )
            ).rowCount,
          { timeout: 10_000, interval: 5 },
        )
        .toBe(1);
      expect(await publishing).toBe("connection lost");
      expect([await storedFiles(run.runId), await storedSymbols(run.runId)]).toEqual([0, 0]);
      expect((await row(run.runId)).status).toBe("RUNNING");
      // The pool goes on with a new connection.
      expect((await pool.query("SELECT 1")).rowCount).toBe(1);
    } finally {
      await pool.end();
    }
  });

  it("a publish under way cannot finish once another worker has claimed the run", async () => {
    const run = await claimed(await submit());
    await confirm(run);
    const publishing = store.publish(run, largest);
    await symbolsBeingWritten();
    const next = await claimed(run.runId);
    expect(await publishing).toBe(false);
    expect([await storedFiles(run.runId), await storedSymbols(run.runId)]).toEqual([0, 0]);
    await confirm(next);
    expect(await store.publish(next, result)).toBe(true);
  });

  it("a transaction nobody continues ends before another worker gives up on its locks", async () => {
    const pool = createDatabasePool(WORKER_QUERY_LIMITS);

    try {
      const shown = await pool.query("SHOW idle_in_transaction_session_timeout");
      expect(shown.rows).toEqual([{ idle_in_transaction_session_timeout: "5s" }]);
      expect(WORKER_QUERY_LIMITS.lock_timeout).toBeGreaterThan(5_000);
    } finally {
      await pool.end();
    }
  });

  it("every foreign key a repository's delete follows has an index", async () => {
    const missing = await admin.query(
      `SELECT c.conrelid::regclass::text || ' ' || pg_get_constraintdef(c.oid) AS line
       FROM pg_constraint AS c
       WHERE c.contype = 'f'
         AND c.confrelid IN ('repositories'::regclass, 'analysis_runs'::regclass,
                             'analysis_files'::regclass, 'symbols'::regclass)
         AND NOT EXISTS (
           SELECT 1 FROM pg_index AS i
           WHERE i.indrelid = c.conrelid AND i.indisvalid
             AND (i.indkey::int2[])[0:cardinality(c.conkey) - 1] = c.conkey
             -- A partial index serves only if it leaves out nothing but nulls.
             AND (i.indpred IS NULL
                  OR pg_get_expr(i.indpred, i.indrelid) ~ '^\\(\\w+ IS NOT NULL\\)$'))`,
    );
    expect(missing.rows).toEqual([]);
    const foreignKeys = await admin.query(
      "SELECT 1 FROM pg_constraint WHERE contype = 'f' AND conrelid = 'symbols'::regclass",
    );
    expect(foreignKeys.rowCount).toBe(2);
  });

  it.each<[string, string]>([
    ["position", "2000, NULL, 'class', 'A', 'A', 1, 1"],
    ["parent", "1, 1, 'class', 'A', 'A', 1, 1"],
    ["kind", "1, NULL, 'script', 'A', 'A', 1, 1"],
    ["name", "1, NULL, 'class', '', 'A', 1, 1"],
    ["qualified_name", "1, NULL, 'class', 'A', repeat('a', 1025), 1, 1"],
    ["start_line", "1, NULL, 'class', 'A', 'A', 0, 1"],
    ["end_line", "1, NULL, 'class', 'A', 'A', 2, 1"],
  ])("the table itself refuses a wrong %s", async (_name, values) => {
    const run = await claimed(await submit());
    await confirm(run);
    await store.publish(run, result);
    await expect(
      worker.query(
        `INSERT INTO symbols (file_id, position, parent_position, kind, name, qualified_name,
                              start_line, end_line, is_exported)
         SELECT id, ${values}, false FROM analysis_files WHERE analysis_id = $1 LIMIT 1`,
        [run.runId],
      ),
    ).rejects.toMatchObject({ code: "23514" });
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
    expect(await store.publish(crashed, result)).toBe(false);
    expect(await store.fail(crashed, "INTERRUPTED")).toBe(false);
    expect(await store.requeueForShutdown(crashed)).toBe(false);
    expect(await store.publish(current, result)).toBe(true);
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
    await store.publish(completed, result);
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
