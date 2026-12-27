// The API's analysis SQL on the real, migrated Compose database, as
// devmirror_api, with the worker's side as devmirror_worker. Runs in the
// db-roles container (CI smoke step 02), like analysis-store.integration.test.ts.
import { randomBytes, randomUUID } from "node:crypto";
import type { AnalysisFile } from "@devmirror/shared";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { API_QUERY_LIMITS, WORKER_QUERY_LIMITS } from "../src/config/timeouts.js";
import { ENGINE_VERSION } from "../src/analysis/config.js";
import { createDatabasePool } from "../src/db/pool.js";
import { type AnalysisService, createAnalysisService } from "../src/analysis/service.js";
import { type AnalysisStore, type ClaimedRun, createAnalysisStore } from "../src/analysis/store.js";
import type { ScannedFile, ScanSummary } from "../src/scanner/scan.js";
import { type FileParser, createFileParser } from "../src/scanner/parsing.js";
import { unfinishedFacts } from "../src/scanner/factcheck.js";
import { SCAN_LIMITS } from "../src/scanner/limits.js";
import { type SymbolFact, SYMBOL_KINDS, emptyParseSummary } from "../src/scanner/symbols.js";
import * as fixtures from "./archive-fixtures.js";
import { createAdminPool, createRolePool } from "./db-privileges-helpers.js";

const shouldRun = process.env.DEVMIRROR_RUN_DB_PRIVILEGES === "1";
const summary = { files: 1, entries: 2 } as ScanSummary;
const parse = emptyParseSummary();
/** No references: none of these files is one with code. */
const links = { packages: [], routes: [], relations: [], outcomes: [] };
const file = (path: string): ScannedFile => ({
  path,
  language: null,
  sha256: "b".repeat(64),
  size: 1,
  lines: 1,
  generated: false,
  parse: null,
  symbols: [],
});

describe.skipIf(!shouldRun)("analysis service", { timeout: 30_000 }, () => {
  let admin: Pool;
  let api: Pool;
  let worker: Pool;
  let service: AnalysisService;
  let store: AnalysisStore;
  let userId: string;
  const users: string[] = [];

  beforeAll(() => {
    admin = createAdminPool();
    api = createRolePool("api", API_QUERY_LIMITS);
    worker = createRolePool("worker", WORKER_QUERY_LIMITS);
    service = createAnalysisService(api);
    store = createAnalysisStore(worker);
  });

  afterAll(async () => {
    await admin.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [users]);
    await Promise.allSettled([admin.end(), api.end(), worker.end()]);
  });

  async function newUser(): Promise<string> {
    const id = randomUUID();
    users.push(id);
    await api.query("INSERT INTO users (id, display_name) VALUES ($1, 'Fake')", [id]);
    return id;
  }

  beforeEach(async () => {
    userId = await newUser();
  });

  const gitHubId = randomBytes(4).readUInt32BE() + 1;
  const confirm = (run: ClaimedRun) =>
    store.confirmRepository(
      run,
      { gitHubId, fullName: "Fake/Repository", defaultBranch: "main", commitSha: "a".repeat(40) },
      ENGINE_VERSION,
    );

  async function submitted(name = "fake/repository", user = userId): Promise<string> {
    const result = await service.submit(user, name);
    expect(result.kind).toBe("created");
    return (result as { id: string }).id;
  }

  async function finished(files = [file("a")], user = userId): Promise<string> {
    const id = await submitted("fake/repository", user);
    const run = (await store.claim(id))!;
    await confirm(run);
    if (!(await store.reuse(run)))
      expect(
        await store.publish(run, { files, summary, parse, links, facts: unfinishedFacts() }),
      ).toBe(true);
    return id;
  }

  const usage = async () =>
    (
      await admin.query(
        "SELECT 1 FROM usage_records WHERE user_id = $1 AND operation_type = 'analysis'",
        [userId],
      )
    ).rowCount;

  it("concurrent submits of one repository give one run and one usage record", async () => {
    const results = await Promise.all(
      Array.from({ length: 8 }, () => service.submit(userId, "fake/repository")),
    );
    expect(results.map((result) => result.kind).sort()).toEqual([
      "created",
      ...Array<string>(7).fill("existing"),
    ]);
    expect(new Set(results.map((result) => (result as { id: string }).id)).size).toBe(1);
    expect(await usage()).toBe(1);
    expect(await service.submit(userId, "FAKE/Repository")).toMatchObject({ kind: "existing" });
    expect(await service.submit(userId, "fake/other")).toEqual({ kind: "busy" });
  });

  it("concurrent submits cannot pass the limit of 10 in 24 hours", async () => {
    await admin.query(
      `INSERT INTO usage_records (user_id, operation_type, units_consumed, created_at)
       SELECT $1, 'analysis', 1, now() - n * interval '1 hour' FROM generate_series(1, 9) n`,
      [userId],
    );
    const first = await Promise.all(
      Array.from({ length: 5 }, (_, index) => service.submit(userId, `fake/r${index}`)),
    );
    expect(first.filter((result) => result.kind === "created")).toHaveLength(1);
    expect(await usage()).toBe(10);

    const id = (first.find((result) => result.kind === "created") as { id: string }).id;
    await store.fail((await store.claim(id))!, "INTERRUPTED");
    const refused = await service.submit(userId, "fake/next");
    expect(refused.kind).toBe("quota");
    // The oldest record is 9 hours old, so it leaves the window in 15 hours.
    const hours = ((refused as { retryAt: Date }).retryAt.getTime() - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(14.9);
    expect(hours).toBeLessThan(15.1);

    await admin.query(
      "UPDATE usage_records SET created_at = created_at - interval '16 hours' WHERE user_id = $1",
      [userId],
    );
    expect((await service.submit(userId, "fake/next")).kind).toBe("created");
  });

  it("deleting the repository deletes its results but never the usage", async () => {
    for (let count = 0; count < 10; count += 1) {
      const id = await finished();
      const { repositoryId } = (await service.get(userId, id))!;
      expect(await service.deleteRepository(userId, repositoryId!)).toBe("deleting");
      expect(await service.get(userId, id)).toBeUndefined();
      // What the worker does in the background.
      while (await store.deleteStep({ kind: "repository", id: repositoryId! }));
    }

    expect(await service.list(userId)).toEqual([]);
    expect(await usage()).toBe(10);
    expect((await service.submit(userId, "fake/repository")).kind).toBe("quota");
  });

  it("while it is being deleted, a repository is gone for every query and cannot be submitted", async () => {
    const id = await finished();
    const reused = await finished();
    const kept = await submitted("fake/other");
    await store.fail((await store.claim(kept))!, "REPOSITORY_NOT_FOUND");
    const { repositoryId } = (await service.get(userId, reused))!;
    const fileId = (await service.files(userId, reused, 1))[0]!.id;
    expect(await service.symbols(userId, reused, fileId, 1)).toBeDefined();
    const used = await usage();
    expect(await service.deleteRepository(userId, repositoryId!)).toBe("deleting");

    // Nothing has been deleted yet, and nothing of it can be seen.
    expect(
      (await admin.query("SELECT 1 FROM analysis_runs WHERE id = ANY($1::uuid[])", [[id, reused]]))
        .rowCount,
    ).toBe(2);
    expect((await service.list(userId)).map((run) => run.id)).toEqual([kept]);

    for (const run of [id, reused]) {
      expect(await service.get(userId, run)).toBeUndefined();
      expect(await service.files(userId, run, 1)).toEqual([]);
      expect(await service.symbols(userId, run, fileId, 1)).toBeUndefined();
      expect(await service.cancel(userId, run)).toBe("missing");
    }

    expect(await service.deleteRepository(userId, repositoryId!)).toBe("missing");
    expect(await service.submit(userId, "FAKE/repository")).toEqual({ kind: "deleting" });
    expect(await usage()).toBe(used);
    // Another repository and another user are not held up.
    const stranger = await newUser();
    expect((await service.submit(stranger, "fake/repository")).kind).toBe("created");

    while (await store.deleteStep({ kind: "repository", id: repositoryId! }));
    expect((await service.submit(userId, "fake/repository")).kind).toBe("created");
  });

  it("a statement of the API ends after 5 s", async () => {
    const limited = createDatabasePool(API_QUERY_LIMITS);

    try {
      const started = performance.now();
      await expect(limited.query("SELECT pg_sleep(20)")).rejects.toMatchObject({ code: "57014" });
      const seconds = (performance.now() - started) / 1_000;
      expect(seconds).toBeGreaterThan(4.5);
      expect(seconds).toBeLessThan(6.5);
      // The connection is still good, and the limit applies to transactions as well.
      expect((await limited.query("SHOW lock_timeout")).rows).toEqual([{ lock_timeout: "3s" }]);
    } finally {
      await limited.end();
    }
  });

  it("a repository with an active run cannot be deleted, tied to it or not", async () => {
    const { repositoryId } = (await service.get(userId, await finished()))!;
    const id = await submitted("FAKE/repository");
    expect(await service.deleteRepository(userId, repositoryId!)).toBe("active");

    // Submitted under a former name, then tied to the same repository.
    const run = (await store.claim(id))!;
    await store.fail(run, "INTERRUPTED");
    const renamed = (await store.claim(await submitted("former/name")))!;
    await confirm(renamed);
    expect(await service.deleteRepository(userId, repositoryId!)).toBe("active");
    await store.fail(renamed, "INTERRUPTED");
    expect(await service.deleteRepository(userId, repositoryId!)).toBe("deleting");
  });

  it("a delete waits for a run being tied to the repository, and then refuses", async () => {
    const { repositoryId } = (await service.get(userId, await finished()))!;
    const id = await submitted("former/name");
    const claimed = (await store.claim(id))!;
    // The worker's transaction, held open between its lock and its commit.
    const client = await worker.connect();

    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('devmirror:analyses:' || $1::text, 0))",
        [userId],
      );
      await client.query("UPDATE analysis_runs SET repository_id = $2 WHERE id = $1", [
        claimed.runId,
        repositoryId,
      ]);
      const deleting = service.deleteRepository(userId, repositoryId!);
      expect(
        await Promise.race([
          deleting,
          new Promise((resolve) => setTimeout(resolve, 200, "waiting")),
        ]),
      ).toBe("waiting");
      await client.query("COMMIT");
      expect(await deleting).toBe("active");
    } finally {
      client.release();
    }
  });

  it("nothing of another user can be seen, cancelled or deleted", async () => {
    const id = await finished();
    const { repositoryId } = (await service.get(userId, id))!;
    const stranger = await newUser();

    expect(await service.get(stranger, id)).toBeUndefined();
    expect(await service.files(stranger, id, 1)).toEqual([]);
    expect(await service.list(stranger)).toEqual([]);
    expect(await service.cancel(stranger, id)).toBe("missing");
    expect(await service.deleteRepository(stranger, repositoryId!)).toBe("missing");
    const active = await submitted();
    expect(await service.cancel(stranger, active)).toBe("missing");

    // Neither the run nor the file helps, alone or with something of their own.
    const fileId = (await service.files(userId, id, 1))[0]!.id;
    const strangers = await finished([file("theirs")], stranger);
    expect(await service.symbols(userId, id, fileId, 1)).toBeDefined();
    expect(await service.symbols(stranger, id, fileId, 1)).toBeUndefined();
    expect(await service.symbols(stranger, strangers, fileId, 1)).toBeUndefined();
    expect(await service.symbols(userId, strangers, fileId, 1)).toBeUndefined();
    expect((await service.files(userId, id, 1, fileId)).map(({ id: one }) => one)).toEqual([
      fileId,
    ]);
    expect(await service.files(stranger, id, 1, fileId)).toEqual([]);
    expect(await service.files(stranger, strangers, 1, fileId)).toEqual([]);
    expect(await service.files(userId, strangers, 1, fileId)).toEqual([]);

    // The same repository analyzed by the stranger is their own copy.
    const own = await finished([file("not used: the same commit")], stranger);
    expect((await service.files(stranger, own, 1)).map(({ path }) => path)).toEqual(["theirs"]);
    expect((await service.files(userId, id, 1)).map(({ path }) => path)).toEqual(["a"]);
    expect((await service.get(stranger, own))!.reused).toBe(true);
    expect((await service.get(stranger, strangers))!.reused).toBe(false);
  });

  it("a reused run shows the earlier run's files, in stable pages", async () => {
    const paths = Array.from({ length: 150 }, (_, index) => `f${String(index).padStart(3, "0")}`);
    const first = await finished(paths.map(file));
    const again = await finished();
    expect(await service.get(userId, again)).toMatchObject({
      reused: true,
      name: "Fake/Repository",
      status: "COMPLETED",
      summary: { ...summary, parse },
    });

    for (const id of [first, again]) {
      const pages = [
        await service.files(userId, id, 1),
        await service.files(userId, id, 2),
        await service.files(userId, id, 3),
      ];
      expect(pages.map((page) => page.length)).toEqual([100, 50, 0]);
      expect(pages.flat().map(({ path }) => path)).toEqual(paths);
    }
  });

  const symbol = (name: string, line: number, more: Partial<SymbolFact> = {}): SymbolFact => ({
    kind: "function",
    name,
    qualifiedName: name,
    startLine: line,
    endLine: line,
    parent: null,
    exported: false,
    ...more,
  });

  it("shows a file's symbols in order, in pages of 100, also through a reused run", async () => {
    const symbols = [
      symbol("A", 1, { kind: "class", endLine: 9, exported: true }),
      symbol("m", 2, { kind: "method", qualifiedName: "A.m", parent: 0 }),
      ...Array.from({ length: 148 }, (_, index) => symbol(`f${index}`, index + 10)),
    ];
    const first = await finished([
      { ...file("a.ts"), lines: 200, parse: "parsed", symbols },
      { ...file("b.ts"), parse: "timed_out" },
      file("c.md"),
    ]);
    const again = await finished();
    expect((await service.get(userId, again))!.reused).toBe(true);

    for (const id of [first, again]) {
      const [a, b, c] = (await service.files(userId, id, 1)) as [
        AnalysisFile,
        AnalysisFile,
        AnalysisFile,
      ];
      expect([a.parseStatus, b.parseStatus, c.parseStatus]).toEqual(["parsed", "timed_out", null]);
      const pages = [1, 2, 3].map((page) => service.symbols(userId, id, a.id, page));
      const [one, two, three] = await Promise.all(pages);
      expect(one).toMatchObject({ parseStatus: "parsed", total: 150, symbols: { length: 100 } });
      expect(two).toMatchObject({ total: 150, symbols: { length: 50 } });
      expect(three).toEqual({ parseStatus: "parsed", total: 150, symbols: [] });
      const anyId = expect.stringMatching(/^[0-9a-f-]{36}$/) as string;
      expect(one!.symbols.slice(0, 2)).toEqual([
        {
          id: anyId,
          kind: "class",
          name: "A",
          qualifiedName: "A",
          startLine: 1,
          endLine: 9,
          exported: true,
        },
        {
          id: anyId,
          kind: "method",
          name: "m",
          qualifiedName: "A.m",
          startLine: 2,
          endLine: 2,
          exported: false,
        },
      ]);
      expect([...one!.symbols, ...two!.symbols].map(({ name }) => name)).toEqual(
        symbols.map(({ name }) => name),
      );
      expect(await service.symbols(userId, id, b.id, 1)).toEqual({
        parseStatus: "timed_out",
        total: 0,
        symbols: [],
      });
      expect(await service.symbols(userId, id, randomUUID(), 1)).toBeUndefined();
    }
  });

  it("everything the real parser finds fits the tables and comes back unchanged", async () => {
    const long = "n".repeat(256);
    const nested = [long, long, long, "x".repeat(251), "f"];
    const source = [
      "export class Shop<T> { #secret() {} get name() { return 1; } constructor() {} }",
      "interface Item { id: string }\r",
      "type Key = keyof Item;",
      "enum Color { Red }",
      `namespace ${nested.slice(0, 4).join(".")} { export function f() {} }`,
      "export const größe = 1, pay\u3164 = 2;",
      "function broken( {",
    ].join("\n");
    let parser: FileParser | undefined;

    try {
      parser = createFileParser(SCAN_LIMITS, { execArgv: ["--import", "tsx"] });
      const scanned = await fixtures.scan(
        fixtures.archive(
          fixtures.file("a.ts", source),
          fixtures.file("deep.ts", "(".repeat(5_000)),
          fixtures.file("many.js", "var a=1;".repeat(2_001)),
        ),
        { parser },
      );
      const [a, deep, many] = scanned.files as [ScannedFile, ScannedFile, ScannedFile];
      expect([a.parse, deep.parse, many.parse]).toEqual([
        "partial",
        "too_complex",
        "limit_reached",
      ]);
      expect(new Set(a.symbols.map(({ kind }) => kind))).toEqual(new Set(SYMBOL_KINDS));
      // The longest name and the longest qualified name are among them.
      expect(Math.max(...a.symbols.map(({ name }) => name.length))).toBe(256);
      expect(Math.max(...a.symbols.map(({ qualifiedName }) => qualifiedName.length))).toBe(1_024);

      const id = await finished(scanned.files);
      const stored = await service.files(userId, id, 1);
      const symbols = await service.symbols(userId, id, stored[0]!.id, 1);
      // Apart from its ID, exactly what the parser reported.
      expect(symbols!.symbols).toMatchObject(
        a.symbols.map(({ kind, name, qualifiedName, startLine, endLine, exported }) => ({
          kind,
          name,
          qualifiedName,
          startLine,
          endLine,
          exported,
        })),
      );
      expect(symbols!.total).toBe(a.symbols.length);
      expect(await service.symbols(userId, id, stored[2]!.id, 20)).toMatchObject({
        parseStatus: "limit_reached",
        total: 2_000,
        symbols: { length: 100 },
      });
      expect(await service.symbols(userId, id, stored[1]!.id, 1)).toMatchObject({ total: 0 });
    } finally {
      parser?.close();
    }
  });

  it("a result from before symbols stays readable, and is not reused", async () => {
    const id = await finished([file("a.ts")]);
    // What a "scan-1" result looks like: no statuses and no totals.
    await admin.query(
      "UPDATE analysis_runs SET engine_version = 'scan-1', summary = summary - 'parse' WHERE id = $1",
      [id],
    );
    const old = (await service.get(userId, id))!;
    expect(old).toMatchObject({ status: "COMPLETED", engineVersion: "scan-1" });
    expect(old.summary!.parse).toBeUndefined();
    const fileId = (await service.files(userId, id, 1))[0]!.id;
    expect(await service.symbols(userId, id, fileId, 1)).toEqual({
      parseStatus: null,
      total: 0,
      symbols: [],
    });
    expect((await service.get(userId, await finished()))!.reused).toBe(false);
  });

  it("cancel asks once, keeps the first time, and refuses a finished run", async () => {
    const id = await submitted();
    expect(await service.cancel(userId, id)).toBe("requested");
    const time = async () =>
      (await admin.query("SELECT cancel_requested_at AS t FROM analysis_runs WHERE id = $1", [id]))
        .rows[0].t;
    const before = await time();
    expect(await service.cancel(userId, id)).toBe("requested");
    expect(await time()).toEqual(before);
    // The run being cancelled is not offered as the answer to a new submit.
    expect(await service.submit(userId, "fake/repository")).toEqual({ kind: "busy" });
    await store.cancelWaiting();
    expect(await service.cancel(userId, id)).toBe("finished");
    expect(await service.cancel(userId, randomUUID())).toBe("missing");
  });
});
