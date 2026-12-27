// The worker's analysis SQL on the real, migrated Compose database, as
// devmirror_worker; the API's side (submit, cancel) as devmirror_api. Runs in
// the db-roles container, which has every role's password (CI smoke step 02).
// The rows belong to throwaway users and are removed by the superuser.
import { randomBytes, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type AnalysisStore, type ClaimedRun, createAnalysisStore } from "../src/analysis/store.js";
import { API_QUERY_LIMITS, WORKER_QUERY_LIMITS } from "../src/config/timeouts.js";
import { createDatabasePool } from "../src/db/pool.js";
import type { ScanResult } from "../src/scanner/client.js";
import {
  CONFIDENCES,
  FRAMEWORKS,
  type Links,
  REFERENCE_STATUSES,
  RELATION_METHODS,
  RELATION_TYPES,
  type RelationFact,
} from "../src/scanner/relations.js";
import { isPackageName } from "../src/scanner/modules.js";
import { HTTP_METHODS } from "../src/scanner/references.js";
import { unfinishedFacts } from "../src/scanner/factcheck.js";
import { SCAN_LIMITS } from "../src/scanner/limits.js";
import type { ScannedFile, ScanSummary } from "../src/scanner/scan.js";
import { emptyParseSummary } from "../src/scanner/symbols.js";
import { createDeleter } from "../src/analysis/deleter.js";
import { summarizeLinks } from "../src/analysis/relation-summary.js";
import { createAnalysisService } from "../src/analysis/service.js";
import { createAnalysisRunner } from "../src/analysis/run.js";
import { createAdminPool, createRolePool } from "./db-privileges-helpers.js";
import { linkSources } from "./link-fixtures.js";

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

/** A call in the first file that leads to the second one, unless told otherwise. */
function edge(more: Partial<RelationFact> = {}): RelationFact {
  return {
    type: "CALLS",
    file: 0,
    symbol: null,
    target: { kind: "file", index: 1, symbol: null },
    method: "imported",
    confidence: "detected",
    group: null,
    typeOnly: false,
    startLine: 1,
    endLine: 1,
    count: 1,
    ...more,
  };
}

const links: Links = {
  packages: [],
  routes: [],
  relations: [],
  outcomes: [{ status: "resolved", counts: {} }, null],
};
const result: ScanResult = { files, summary, parse, links, facts: unfinishedFacts() };

const SYMBOLS = 1_500;
/** Files with 1,500 symbols, 10 routes and 1,990 relations each. */
const sized = (size: number): ScanResult => ({
  files: Array.from({ length: size }, (_, index) => ({
    ...files[0]!,
    path: `src/${index}.ts`,
    size: 100_000,
    lines: SYMBOLS,
    symbols: Array.from({ length: SYMBOLS }, (_unused, position) => {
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
  summary: { files: size, entries: size + 1 } as ScanSummary,
  parse: { ...parse, symbols: size * SYMBOLS },
  links: {
    packages: Array.from({ length: 500 }, (_, index) => `package-${index}`),
    routes: Array.from({ length: size * 10 }, (_, index) => ({
      framework: "express" as const,
      method: "GET" as const,
      path: `/route/${index}`,
      complete: true,
      file: index % size,
      startLine: 1,
      endLine: 1,
    })),
    relations: Array.from({ length: size * 1_990 }, (_, index) => {
      const at = index % size;
      const round = Math.floor(index / size);
      const line = (round % SYMBOLS) + 1;
      return edge(
        round < 10
          ? {
              type: "HANDLES",
              file: at,
              symbol: round,
              target: { kind: "route", index, symbol: null },
              method: "express_route",
            }
          : round < 100
            ? {
                type: "IMPORTS",
                file: at,
                target: { kind: "file", index: (at + round) % size, symbol: null },
                method: "relative",
              }
            : round < 200
              ? {
                  file: at,
                  symbol: round,
                  target: { kind: "package", index: (at + round) % 500, symbol: null },
                  method: "package",
                  startLine: line,
                  endLine: line,
                }
              : {
                  file: at,
                  symbol: round % SYMBOLS,
                  target: { kind: "symbol", index: (at * 7 + round) % size, symbol: round % 1_490 },
                  startLine: line,
                  endLine: line,
                },
      );
    }),
    outcomes: Array(size).fill({ status: "resolved", counts: { call_member: 3 } }),
  },
  facts: unfinishedFacts(),
});
/** The most one run may have. */
const largest = sized(100);
/** Large enough to be interrupted in every part of it. */
const MEDIUM = 20;
const medium = sized(MEDIUM);

/** Two files with everything a relation can lead to. */
const small: ScanResult = {
  files: ["a.ts", "b.ts"].map((path) => ({
    ...files[0]!,
    path,
    size: 100,
    lines: 9,
    symbols: [
      {
        kind: "class" as const,
        name: "A",
        qualifiedName: "A",
        startLine: 1,
        endLine: 9,
        parent: null,
        exported: true,
      },
    ],
  })),
  summary,
  parse,
  links: {
    packages: ["node:fs", "@scope/name"],
    routes: [
      {
        framework: "next",
        method: "ALL",
        path: "/api/[id]/été",
        complete: false,
        file: 1,
        startLine: 2,
        endLine: 3,
      },
    ],
    relations: [
      edge({ type: "IMPORTS", method: "tsconfig_paths", typeOnly: true, startLine: 4, endLine: 5 }),
      edge({ symbol: 0, target: { kind: "symbol", index: 1, symbol: 0 }, count: 7 }),
      edge({ target: { kind: "package", index: 1, symbol: null }, method: "package" }),
      edge({
        type: "HANDLES",
        file: 1,
        symbol: 0,
        target: { kind: "route", index: 0, symbol: null },
        method: "next_file",
        confidence: "inferred",
      }),
      ...[0, 1].map((index) =>
        edge({
          type: "EXTENDS",
          file: 1,
          symbol: 0,
          target: { kind: "symbol", index, symbol: 0 },
          confidence: "uncertain",
          group: 0,
        }),
      ),
    ],
    outcomes: [
      { status: "timed_out", counts: { call_member: 2, call_timeout: 1 } },
      { status: "limit_reached", counts: { call_builtin: 4 } },
    ],
  },
  facts: unfinishedFacts(),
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
    api = createRolePool("api", API_QUERY_LIMITS);
    worker = createRolePool("worker", WORKER_QUERY_LIMITS);
    store = createAnalysisStore(worker);
  });

  afterAll(async () => {
    await admin.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [users]);
    await Promise.allSettled([admin.end(), api.end(), worker.end()]);
  }, 60_000);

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
  const storedRelations = async (runId: string): Promise<number> =>
    (await admin.query("SELECT count(*)::int AS n FROM relations WHERE analysis_id = $1", [runId]))
      .rows[0].n;
  /** Resolves once rows are being written, in a transaction nobody can see into yet. */
  const beingWritten = (table: "symbols" | "relations") =>
    expect
      .poll(
        async () =>
          (
            await admin.query(
              `SELECT 1 FROM pg_stat_activity
               WHERE usename = 'devmirror_worker' AND xact_start IS NOT NULL
                 AND query LIKE 'INSERT INTO ' || $1 || '%'`,
              [table],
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
      summary: { ...summary, parse, relations: summarizeLinks(links) },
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

  it("the largest result: published, hidden at once, and deleted in short steps", async () => {
    const service = createAnalysisService(api);
    const run = await claimed(await submit());
    const repositoryId = (await confirm(run))!;
    let started = performance.now();
    const publishing = store.publish(run, largest);
    await beingWritten("symbols");
    // Nothing of it can be seen before the end.
    expect((await service.get(userId, run.runId))!.status).toBe("RUNNING");
    expect(await service.files(userId, run.runId, 1)).toEqual([]);
    expect([await storedFiles(run.runId), await storedSymbols(run.runId)]).toEqual([0, 0]);
    expect(await publishing).toBe(true);
    const publishMs = performance.now() - started;
    expect([
      await storedFiles(run.runId),
      await storedSymbols(run.runId),
      await storedRelations(run.runId),
    ]).toEqual([100, 150_000, 199_000]);

    started = performance.now();
    expect(await service.deleteRepository(userId, repositoryId)).toBe("deleting");
    const markMs = performance.now() - started;
    expect(await service.get(userId, run.runId)).toBeUndefined();

    const steps: number[] = [];
    for (let more: boolean | "busy" = true; more;) {
      started = performance.now();
      more = await store.deleteStep({ kind: "repository", id: repositoryId });
      steps.push(performance.now() - started);
    }

    const slowest = Math.max(...steps);
    const total = steps.reduce((sum, ms) => sum + ms, 0);
    console.info(
      `Largest result: published in ${Math.round(publishMs)} ms, marked in ${Math.round(markMs)} ms, ` +
        `deleted in ${Math.round(total)} ms, ${steps.length} steps of at most ${Math.round(slowest)} ms.`,
    );
    expect(await row(run.runId)).toBeUndefined();
    expect([await storedSymbols(run.runId), await storedRelations(run.runId)]).toEqual([0, 0]);
    expect(markMs).toBeLessThan(1_000);
    // The worker has 5 s to end a step after SIGTERM.
    expect(slowest).toBeLessThan(5_000);
    expect(publishMs).toBeLessThan(90_000);
  });

  it("takes every package name that the scanner takes", async () => {
    const names = ["-", "-a", "~a", "_a", "@-a/b", "@a/-", "A.b", "a".repeat(214), "node:sqlite"];
    const links = await linkSources({
      "a.js": names.map((name) => `import "${name}";\n`).join(""),
    });
    const accepted = names.filter((name) => isPackageName(name));
    expect(accepted).toHaveLength(names.length - 1);
    expect(links.links.packages).toEqual(expect.arrayContaining(accepted));
    const run = await claimed(await submit());
    await confirm(run);
    expect(await store.publish(run, links)).toBe(true);
    const stored = await admin.query<{ name: string }>(
      "SELECT name FROM external_packages WHERE analysis_id = $1",
      [run.runId],
    );
    expect(stored.rows.map(({ name }) => name).sort()).toEqual([...accepted].sort());
  });

  it("stores every relation with both of its ends, and what has none", async () => {
    const run = await claimed(await submit());
    await confirm(run);
    expect(await store.publish(run, small)).toBe(true);
    const stored = await admin.query(
      `SELECT concat_ws(' ', r.type, source.path, own.name, '->', target.path, other.name,
                        package.name, route.path, r.method, r.confidence, r.candidate_group,
                        CASE WHEN r.is_type_only THEN 'type' END,
                        r.start_line || '-' || r.end_line, 'x' || r.occurrences) AS line
       FROM relations AS r
       JOIN analysis_files AS source ON source.id = r.source_file_id
       LEFT JOIN symbols AS own
         ON own.file_id = r.source_file_id AND own.position = r.source_position
       LEFT JOIN analysis_files AS target ON target.id = r.target_file_id
       LEFT JOIN symbols AS other
         ON other.file_id = r.target_file_id AND other.position = r.target_position
       LEFT JOIN external_packages AS package ON package.id = r.target_package_id
       LEFT JOIN routes AS route ON route.id = r.target_route_id
       WHERE r.analysis_id = $1 ORDER BY r.position`,
      [run.runId],
    );
    expect(stored.rows.map(({ line }) => line)).toEqual([
      "IMPORTS a.ts -> b.ts tsconfig_paths detected type 4-5 x1",
      "CALLS a.ts A -> b.ts A imported detected 1-1 x7",
      "CALLS a.ts -> @scope/name package detected 1-1 x1",
      "HANDLES b.ts A -> /api/[id]/été next_file inferred 1-1 x1",
      "EXTENDS b.ts A -> a.ts A imported uncertain 0 1-1 x1",
      "EXTENDS b.ts A -> b.ts A imported uncertain 0 1-1 x1",
    ]);
    const routes = await admin.query(
      `SELECT framework, method, routes.path, is_complete, start_line, end_line, file.path AS file
       FROM routes JOIN analysis_files AS file ON file.id = file_id WHERE routes.analysis_id = $1`,
      [run.runId],
    );
    expect(routes.rows).toEqual([
      {
        framework: "next",
        method: "ALL",
        path: "/api/[id]/été",
        is_complete: false,
        start_line: 2,
        end_line: 3,
        file: "b.ts",
      },
    ]);
    const outcomes = await admin.query(
      "SELECT path, reference_status, reference_counts FROM analysis_files WHERE analysis_id = $1 ORDER BY path",
      [run.runId],
    );
    expect(outcomes.rows).toEqual([
      {
        path: "a.ts",
        reference_status: "timed_out",
        reference_counts: { call_member: 2, call_timeout: 1 },
      },
      { path: "b.ts", reference_status: "limit_reached", reference_counts: { call_builtin: 4 } },
    ]);
    // Calls as often as they are written; known external ones are no gap.
    expect((await row(run.runId)).summary).toMatchObject({
      relations: {
        files: { resolved: 0, limit_reached: 1, timed_out: 1 },
        types: {
          IMPORTS: { detected: 1, inferred: 0, uncertain: 0 },
          CALLS: { detected: 2, inferred: 0, uncertain: 0 },
          EXTENDS: { detected: 0, inferred: 0, uncertain: 2 },
          HANDLES: { detected: 0, inferred: 1, uncertain: 0 },
        },
        packages: 2,
        routes: 1,
        calls: { resolved: 7, ambiguous: 0, external: 5, unresolved: 3 },
        unresolved: { call_member: 2, call_timeout: 1, call_builtin: 4 },
      },
    });
  });

  describe("the tables themselves", () => {
    let runs: string[];

    beforeEach(async () => {
      runs = [];

      for (const commit of ["1", "2"]) {
        const run = await claimed(await submit());
        await confirm(run, commit.repeat(40));
        expect(await store.publish(run, small)).toBe(true);
        runs.push(run.runId);
      }
    });

    /** Inserts one relation, rolled back; the error code, or "stored". */
    async function insert(columns: Record<string, string>): Promise<string> {
      const row = {
        analysis_id: "one.analysis_id",
        position: "100",
        type: "'CALLS'",
        source_file_id: "one.id",
        method: "'imported'",
        confidence: "'detected'",
        is_type_only: "false",
        start_line: "1",
        end_line: "1",
        occurrences: "1",
        ...columns,
      };
      const client = await admin.connect();

      try {
        await client.query("BEGIN");
        return await client
          .query(
            `WITH one AS (SELECT * FROM analysis_files WHERE analysis_id = $1 AND path = 'a.ts'),
                  two AS (SELECT * FROM analysis_files WHERE analysis_id = $2 AND path = 'a.ts')
             INSERT INTO relations (${Object.keys(row).join(", ")})
             SELECT ${Object.values(row).join(", ")} FROM one, two`,
            runs,
          )
          .then(
            (result) => (result.rowCount === 1 ? "stored" : "nothing"),
            (error: { code?: string }) => String(error.code),
          );
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    }

    const packageOf = (run: string) =>
      `(SELECT id FROM external_packages WHERE analysis_id = ${run}.analysis_id AND name = 'node:fs')`;
    const routeOf = (run: string) =>
      `(SELECT id FROM routes WHERE analysis_id = ${run}.analysis_id)`;
    const toPackage = (run: string) => ({ target_package_id: packageOf(run), method: "'package'" });
    const toRoute = (run: string) => ({
      type: "'HANDLES'",
      method: "'express_route'",
      target_route_id: routeOf(run),
    });

    it("an edge never leads into another run, whatever its target is", async () => {
      // Control: the same rows inside of one run are accepted.
      expect(await insert({ target_file_id: "one.id" })).toBe("stored");
      expect(await insert({ target_file_id: "one.id", target_position: "0" })).toBe("stored");
      expect(await insert({ target_file_id: "one.id", source_position: "0" })).toBe("stored");
      expect(await insert(toPackage("one"))).toBe("stored");
      expect(await insert(toRoute("one"))).toBe("stored");

      expect(await insert({ target_file_id: "two.id" })).toBe("23503");
      expect(await insert({ target_file_id: "two.id", target_position: "0" })).toBe("23503");
      expect(await insert(toPackage("two"))).toBe("23503");
      expect(await insert(toRoute("two"))).toBe("23503");
      expect(await insert({ source_file_id: "two.id", target_file_id: "one.id" })).toBe("23503");
      expect(await insert({ analysis_id: "two.analysis_id", target_file_id: "two.id" })).toBe(
        "23503",
      );
      // Symbols that do not exist, on both sides.
      expect(await insert({ target_file_id: "one.id", target_position: "1" })).toBe("23503");
      expect(await insert({ target_file_id: "one.id", source_position: "1" })).toBe("23503");
    });

    it.each<[string, Record<string, string>]>([
      ["no target", {}],
      ["two targets", { target_file_id: "one.id", target_package_id: packageOf("one") }],
      ["a symbol without its file", { ...toPackage("one"), target_position: "0" }],
      ["a call of a route", { target_route_id: routeOf("one") }],
      ["a handler of a file", { type: "'HANDLES'", target_file_id: "one.id" }],
      ["a package found by a path", { target_package_id: packageOf("one") }],
      ["a file found as a package", { target_file_id: "one.id", method: "'package'" }],
      ["uncertain without a group", { target_file_id: "one.id", confidence: "'uncertain'" }],
      ["a group without a choice", { target_file_id: "one.id", candidate_group: "0" }],
      [
        "an import by a symbol",
        { type: "'IMPORTS'", source_position: "0", target_file_id: "one.id" },
      ],
      [
        "an import of a symbol",
        { type: "'RE_EXPORTS'", target_position: "0", target_file_id: "one.id" },
      ],
      [
        "a file that extends",
        { type: "'EXTENDS'", target_file_id: "one.id", target_position: "0" },
      ],
      ["extending a file", { type: "'EXTENDS'", target_file_id: "one.id", source_position: "0" }],
      ["an unknown type", { type: "'USES'", target_file_id: "one.id" }],
      ["an unknown method", { method: "'guessed'", target_file_id: "one.id" }],
      ["an unknown confidence", { confidence: "'sure'", target_file_id: "one.id" }],
      ["line 0", { start_line: "0", target_file_id: "one.id" }],
      ["an end before its start", { start_line: "2", target_file_id: "one.id" }],
      ["no occurrence", { occurrences: "0", target_file_id: "one.id" }],
      ["more than 200,000", { position: "200000", target_file_id: "one.id" }],
    ])("refuse %s", async (_what, columns) => {
      expect(await insert(columns)).toBe("23514");
    });

    it.each<[string, string, string]>([
      ["external_packages", "name", "'../x y'"],
      ["external_packages", "name", "repeat('a', 215)"],
      ["routes", "path", "repeat('/', 257)"],
      ["routes", "path", "E'/a\\nb'"],
      ["routes", "method", "'TRACE'"],
      ["routes", "framework", "'koa'"],
      ["analysis_files", "reference_status", "'fine'"],
      ["analysis_files", "reference_counts", "'[]'"],
      ["analysis_files", "reference_counts", "NULL"],
    ])("refuse %s.%s = %s", async (table, column, value) => {
      const client = await admin.connect();

      try {
        await client.query("BEGIN");
        await expect(
          client.query(`UPDATE ${table} SET ${column} = ${value} WHERE analysis_id = $1`, [
            runs[0],
          ]),
        ).rejects.toMatchObject({ code: "23514" });
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    });

    it("know exactly the words that the code knows", async () => {
      const constraints = await admin.query<{ table: string; column: string; text: string }>(
        `SELECT c.conrelid::regclass::text AS table, a.attname::text AS column,
                pg_get_constraintdef(c.oid) AS text
         FROM pg_constraint AS c
         JOIN pg_attribute AS a ON a.attrelid = c.conrelid AND c.conkey = ARRAY[a.attnum]
         WHERE c.contype = 'c' AND pg_get_constraintdef(c.oid) LIKE '%= ANY (ARRAY[%'`,
      );
      const words = (table: string, column: string) =>
        [
          ...constraints.rows
            .find((row) => row.table === table && row.column === column)!
            .text.matchAll(/'([^']+)'/g),
        ]
          .map(([, word]) => word)
          .sort();
      expect(words("relations", "type")).toEqual([...RELATION_TYPES].sort());
      expect(words("relations", "method")).toEqual([...RELATION_METHODS].sort());
      expect(words("relations", "confidence")).toEqual([...CONFIDENCES].sort());
      expect(words("routes", "framework")).toEqual([...FRAMEWORKS].sort());
      expect(words("routes", "method")).toEqual([...HTTP_METHODS].sort());
      expect(words("analysis_files", "reference_status")).toEqual([...REFERENCE_STATUSES].sort());
    });
  });

  describe("deleting in the background", () => {
    const mark = async (repositoryId: string) =>
      expect(await createAnalysisService(api).deleteRepository(userId, repositoryId)).toBe(
        "deleting",
      );
    const quiet = { info: () => undefined, error: () => undefined };

    // Whatever another test left would be deleted first.
    beforeEach(async () => {
      for (let id = await store.nextDeletion(); id; id = await store.nextDeletion()) {
        while (await store.deleteStep(id));
      }
    });

    async function published(data: ScanResult, commit = SHA) {
      const run = await claimed(await submit());
      const repositoryId = (await confirm(run, commit))!;
      expect(await store.publish(run, data)).toBe(true);
      return { runId: run.runId, repositoryId };
    }

    it("goes on after a crash with what is left, and touches nothing else", async () => {
      const { runId, repositoryId } = await published(medium);
      const second = await published(small, "c".repeat(40));
      const reused = await claimed(await submit());
      await confirm(reused);
      expect(await store.reuse(reused)).toBe(true);
      await store.recordGitHubRequests(reused, 3);
      // Another user's result of the same repository.
      const owner = userId;
      userId = randomUUID();
      users.push(userId);
      await api.query("INSERT INTO users (id, display_name) VALUES ($1, 'Other')", [userId]);
      const other = await published(small);
      userId = owner;
      await mark(repositoryId);

      // The worker dies in the middle of a step: its connection is cut.
      const dying = createDatabasePool(WORKER_QUERY_LIMITS);
      const errors: string[] = [];
      const crashing = createDeleter({
        store: createAnalysisStore(dying),
        log: { info: () => undefined, error: (line) => errors.push(line) },
      });
      const round = crashing.runOnce();
      await expect
        .poll(async () => await storedRelations(runId), { timeout: 10_000, interval: 5 })
        .toBeLessThan(MEDIUM * 1_990);
      const killed = () =>
        admin.query(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
           WHERE pid <> pg_backend_pid() AND state = 'active' AND query LIKE 'DELETE FROM relations%'`,
        );
      await expect
        .poll(async () => (await killed()).rowCount, { timeout: 5_000, interval: 1 })
        .toBe(1);
      await round;
      await dying.end();
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatch(/^DevMirror worker: deleted repositories are not removed: /);
      const left = await storedRelations(runId);
      expect(left).toBeGreaterThan(0);
      // The interrupted step was undone as a whole: only full ones count.
      const gone = MEDIUM * 1_990 + 6 - left - (await storedRelations(second.runId));
      expect([gone > 0, gone % 5_000]).toEqual([true, 0]);
      expect(await storedSymbols(runId)).toBe(MEDIUM * SYMBOLS);

      // The next worker needs nothing but the database.
      const lines: string[] = [];
      await createDeleter({
        store,
        log: { info: (line) => lines.push(line), error: (line) => lines.push(line) },
      }).runOnce();
      expect(lines).toEqual([`DevMirror worker: repository ${repositoryId}: deleted.`]);
      const remaining = async (user: string) =>
        (
          await admin.query(
            `SELECT (SELECT count(*)::int FROM repositories WHERE owner_user_id = $1) AS repositories,
                    (SELECT count(*)::int FROM analysis_runs WHERE user_id = $1) AS runs,
                    (SELECT count(*)::int FROM usage_records WHERE user_id = $1) AS usage`,
            [user],
          )
        ).rows[0];
      expect(await remaining(userId)).toEqual({ repositories: 0, runs: 0, usage: 1 });
      expect(await storedRelations(other.runId)).toBe(small.links.relations.length);
      expect(await storedFiles(other.runId)).toBe(2);
      expect(await store.nextDeletion()).toBeUndefined();
    });

    it("two workers: one deletes at a time, and no step grows", async () => {
      const { runId, repositoryId } = await published(medium);
      await mark(repositoryId);
      const pools = [1, 2].map(() => createDatabasePool(WORKER_QUERY_LIMITS));
      const [first, second] = pools.map((pool) => createAnalysisStore(pool)) as [
        AnalysisStore,
        AnalysisStore,
      ];
      const blocker = await admin.connect();

      try {
        // The first worker hangs in the middle of its step.
        await blocker.query("BEGIN");
        await blocker.query("SELECT 1 FROM relations WHERE analysis_id = $1 FOR UPDATE", [runId]);
        const step = first.deleteStep({ kind: "repository", id: repositoryId });
        await expect
          .poll(
            async () =>
              (
                await admin.query(
                  `SELECT 1 FROM pg_stat_activity
                   WHERE wait_event_type = 'Lock' AND query LIKE 'DELETE FROM relations%'`,
                )
              ).rowCount,
            { timeout: 5_000 },
          )
          .toBe(1);
        expect(await second.deleteStep({ kind: "repository", id: repositoryId })).toBe("busy");
        await blocker.query("ROLLBACK");
        expect(await step).toBe(true);
        expect(await storedRelations(runId)).toBe(MEDIUM * 1_990 - 5_000);
        expect(await storedFiles(runId)).toBe(MEDIUM);

        const problems: string[] = [];
        const log = { info: () => undefined, error: (line: string) => problems.push(line) };
        const deleters = [first, second].map((own) => createDeleter({ store: own, log }));
        await expect
          .poll(
            async () => {
              await Promise.all(deleters.map((deleter) => deleter.runOnce()));
              return store.nextDeletion();
            },
            { timeout: 30_000, interval: 10 },
          )
          .toBeUndefined();
        expect(problems).toEqual([]);
        expect(await storedFiles(runId)).toBe(0);
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
        await Promise.all(pools.map((pool) => pool.end()));
      }
    });

    it("needs the user's mark, for every single step", async () => {
      const { runId, repositoryId } = await published(small);
      expect(await store.nextDeletion()).toBeUndefined();
      expect(await store.deleteStep({ kind: "repository", id: repositoryId })).toBe(false);
      expect([await storedFiles(runId), await storedRelations(runId)]).toEqual([2, 6]);

      await mark(repositoryId);
      expect(await store.nextDeletion()).toEqual({ kind: "repository", id: repositoryId });
      const left: unknown[] = [];
      while (await store.deleteStep({ kind: "repository", id: repositoryId })) {
        left.push([await storedRelations(runId), await storedFiles(runId)]);
        // Taken back by hand: nothing may go on without the mark.
        await admin.query("UPDATE repositories SET delete_requested_at = NULL WHERE id = $1", [
          repositoryId,
        ]);
        expect(await store.deleteStep({ kind: "repository", id: repositoryId })).toBe(false);
        await admin.query("UPDATE repositories SET delete_requested_at = now() WHERE id = $1", [
          repositoryId,
        ]);
      }
      // Relations, packages, files, the run, the repository.
      expect(left).toEqual([
        [0, 2],
        [0, 2],
        [0, 0],
        [0, 0],
        [0, 0],
      ]);
      expect(await row(runId)).toBeUndefined();
    });

    it("a shutdown ends it after the step in progress", async () => {
      const { runId, repositoryId } = await published(medium);
      await mark(repositoryId);
      const deleter = createDeleter({ store, intervalMs: 1, log: quiet });
      deleter.start();
      await expect
        .poll(async () => await storedRelations(runId), { timeout: 10_000, interval: 5 })
        .toBeLessThan(MEDIUM * 1_990);
      const started = performance.now();
      await deleter.stop();
      expect(performance.now() - started).toBeLessThan(3_000);
      const left = await storedRelations(runId);
      expect(left).toBeGreaterThan(0);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(await storedRelations(runId)).toBe(left);
    });

    it("a run under a former name never brings the repository back", async () => {
      const { repositoryId } = await published(small);
      await mark(repositoryId);
      const run = await claimed(await submit());
      await expect(confirm(run, "d".repeat(40))).rejects.toMatchObject({
        code: "REPOSITORY_DELETING",
      });
      const repository = await admin.query(
        "SELECT last_commit_sha, delete_requested_at IS NOT NULL AS marked FROM repositories WHERE id = $1",
        [repositoryId],
      );
      expect(repository.rows).toEqual([{ last_commit_sha: SHA, marked: true }]);
      expect((await row(run.runId)).repository_id).toBeNull();

      while (await store.deleteStep({ kind: "repository", id: repositoryId }));
      const again = await claimed(run.runId);
      expect(await confirm(again)).not.toBe(repositoryId);
    });
  });

  it.each(["symbols", "relations"] as const)(
    "a cancel while %s are written does not wait, and nothing is stored",
    async (table) => {
      const run = await claimed(await submit());
      await confirm(run);
      // Without a signal the last statement alone has to notice it.
      const publishing = store.publish(run, medium);
      await beingWritten(table);
      const started = performance.now();
      expect(await requestCancel(run.runId)).toBe(1);
      expect(performance.now() - started).toBeLessThan(500);
      expect(await publishing).toBe(false);
      expect([await storedFiles(run.runId), await storedSymbols(run.runId)]).toEqual([0, 0]);
    },
  );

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
      scan: async () => ({ ...medium, summary: { ...medium.summary, commitVerified: true } }),
      limits: SCAN_LIMITS,
      cancelPollMs: 50,
      log: { info: (line: string) => log.push(line), error: (line: string) => log.push(line) },
    });
    const job = { data: { runId }, moveToDelayed: async () => {}, moveToWait: async () => {} };
    const processing = runner.process(job).catch((error: Error) => error.name);
    await beingWritten("symbols");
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
        .publish(run, medium)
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
    const publishing = store.publish(run, medium);
    await beingWritten("symbols");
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

  it("the worker finds rows by an index, even in a table that looks empty", async () => {
    const find = `EXPLAIN SELECT 1 FROM worker_probe_results WHERE probe_id = 'x'`;
    const plan = async (pool: Pool) =>
      (await pool.query<{ "QUERY PLAN": string }>(find)).rows.map((line) => line["QUERY PLAN"]);
    // One page: reading all of it looks cheaper than any index, unless that is ruled out.
    await admin.query(
      "INSERT INTO worker_probe_results (probe_id, job_id, attempts_made) VALUES ('it-plan', 'x', 1)",
    );
    await admin.query("VACUUM ANALYZE worker_probe_results");

    try {
      expect((await plan(admin)).join()).toContain("Seq Scan");
      expect((await plan(worker)).join()).toMatch(/Index (Only )?Scan/);
    } finally {
      await admin.query("DELETE FROM worker_probe_results WHERE probe_id = 'it-plan'");
    }
  });

  it("every foreign key a repository's delete follows has an index", async () => {
    const missing = await admin.query(
      `SELECT c.conrelid::regclass::text || ' ' || pg_get_constraintdef(c.oid) AS line
       FROM pg_constraint AS c
       WHERE c.contype = 'f'
         AND c.confrelid IN ('repositories'::regclass, 'analysis_runs'::regclass,
                             'analysis_files'::regclass, 'symbols'::regclass,
                             'external_packages'::regclass, 'routes'::regclass)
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
      `SELECT conrelid::regclass::text || ' ' || count(*) AS line FROM pg_constraint
       WHERE contype = 'f' AND conrelid IN ('symbols'::regclass, 'relations'::regclass)
       GROUP BY conrelid ORDER BY 1`,
    );
    expect(foreignKeys.rows).toEqual([{ line: "relations 6" }, { line: "symbols 2" }]);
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
