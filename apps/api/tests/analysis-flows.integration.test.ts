// Gated: the SQL of flows and personalizations, as the roles that use it, on a real PostgreSQL.
import { randomBytes, randomUUID } from "node:crypto";
import type { PersonalItem } from "@devmirror/shared";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ENGINE_VERSION } from "../src/analysis/config.js";
import { createAnalysisService } from "../src/analysis/service.js";
import { type AnalysisStore, type ClaimedRun, createAnalysisStore } from "../src/analysis/store.js";
import { API_QUERY_LIMITS, WORKER_QUERY_LIMITS } from "../src/config/timeouts.js";
import { createFactReader } from "../src/explanations/facts.js";
import { MAX_GROUPS, planOf } from "../src/explanations/plan.js";
import { codeOfFlow, presentChange } from "../src/flows/change.js";
import {
  MAX_NOTE_LENGTH,
  MAX_PERSONAL_ITEMS,
  type PersonalService,
  createPersonalService,
} from "../src/flows/personal.js";
import { presentFlow, presentLooseEnds, presentOverview, startHere } from "../src/flows/present.js";
import { type FlowService, createFlowService } from "../src/flows/service.js";
import type { ScanResult } from "../src/scanner/client.js";
import { FACT_LIMITS, fitFacts } from "../src/scanner/factcheck.js";
import type { FlowFacts, UseFact } from "../src/scanner/facts.js";
import type { ScanSummary } from "../src/scanner/scan.js";
import { emptyParseSummary } from "../src/scanner/symbols.js";
import { createAdminPool, createRolePool } from "./db-privileges-helpers.js";
import { filesOf, linesOf } from "./flow-files.js";
import { medislot } from "./flow-samples/medislot.js";
import { thumbify } from "./flow-samples/thumbify.js";

const shouldRun = process.env.DEVMIRROR_RUN_DB_PRIVILEGES === "1";
const SHA = "a".repeat(40);

function resultOf(facts: FlowFacts): ScanResult {
  const files = filesOf(facts);
  return {
    files,
    summary: { files: files.length } as ScanSummary,
    parse: emptyParseSummary(),
    links: { packages: [], routes: [], relations: [], outcomes: files.map(() => null) },
    facts,
  };
}

/** As much as the limits allow, in one repository. */
function largest(): FlowFacts {
  const base = medislot();
  const roles = Array.from({ length: FACT_LIMITS.roles }, (_, at) => ({
    ...base.roles[0]!,
    path: `src/${at}.js`,
    place: null,
  }));
  const hex = (at: number) => at.toString(16).padStart(12, "0");
  const path = (at: number) => `src/${at % FACT_LIMITS.roles}.js`;
  const routes = Array.from({ length: FACT_LIMITS.routes }, (_, at) => ({
    ...base.routes[at % base.routes.length]!,
    key: `r${hex(at)}`,
  }));
  const flows = Array.from({ length: FACT_LIMITS.flows }, (_, at) => {
    const flow = base.flows[at % base.flows.length]!;
    return {
      ...flow,
      key: `f${hex(at)}`,
      targets: flow.targets.map((target) => ({
        ...target,
        route:
          target.route && routes[base.routes.findIndex(({ key }) => key === target.route)]!.key,
      })),
    };
  });
  const uses = Array.from({ length: FACT_LIMITS.uses }, (_, at): UseFact => ({
    from: [path(at * 7 + 1), `use${at % 9}`],
    to: [path(at), `use${Math.floor(at / 5_000)}`],
  }));
  return { ...base, routes, flows, roles, uses, totals: { ...base.totals, routes: 3_000 } };
}

describe.skipIf(!shouldRun)("flows in the database", { timeout: 60_000 }, () => {
  let admin: Pool;
  let api: Pool;
  let store: AnalysisStore;
  let flows: FlowService;
  let personal: PersonalService;
  let worker: Pool;
  let userId: string;
  const users: string[] = [];
  const gitHubId = randomBytes(4).readUInt32BE() + 1;

  beforeAll(() => {
    admin = createAdminPool();
    api = createRolePool("api", API_QUERY_LIMITS);
    worker = createRolePool("worker", WORKER_QUERY_LIMITS);
    store = createAnalysisStore(worker);
    flows = createFlowService(api);
    personal = createPersonalService(api);
  });

  afterAll(async () => {
    await admin.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [users]);
    await Promise.allSettled([admin.end(), api.end(), worker.end()]);
  }, 60_000);

  async function addUser(): Promise<string> {
    const id = randomUUID();
    users.push(id);
    await api.query("INSERT INTO users (id, display_name) VALUES ($1, 'Fake')", [id]);
    return id;
  }

  beforeEach(async () => {
    userId = await addUser();
  });

  async function started(user: string, commit: string): Promise<[ClaimedRun, string]> {
    const created = await api.query<{ id: string }>(
      "INSERT INTO analysis_runs (user_id, requested_name) VALUES ($1, 'fake/repository') RETURNING id",
      [user],
    );
    const run = (await store.claim(created.rows[0]!.id))!;
    const repository = await store.confirmRepository(
      run,
      { gitHubId, fullName: "Fake/Repository", defaultBranch: "main", commitSha: commit },
      ENGINE_VERSION,
    );
    return [run, repository!];
  }

  async function published(facts: FlowFacts, user = userId, commit = SHA) {
    const [run, repositoryId] = await started(user, commit);
    expect(await store.publish(run, resultOf(facts))).toBe(true);
    return { runId: run.runId, repositoryId };
  }

  /** What the API must answer, straight from the facts. */
  async function expected(facts: FlowFacts, runId: string) {
    const files = await admin.query<{ id: string; path: string }>(
      "SELECT id, path FROM analysis_files WHERE analysis_id = $1",
      [runId],
    );
    const ids = new Map(files.rows.map(({ id, path }) => [path, id]));
    const fileId = (path: string) => ids.get(path);
    const identity = { analysisId: runId, commitSha: SHA };
    const routes = new Map(facts.routes.map((route) => [route.key, route]));
    const models = new Map(facts.models.map(({ name, place }) => [name, place]));
    return {
      fileId,
      overview: presentOverview(identity, facts, fileId),
      flow: (key: string) =>
        presentFlow(
          identity,
          { ...facts, flow: facts.flows.find((flow) => flow.key === key)! },
          fileId,
        ),
      looseEnds: presentLooseEnds(facts, fileId),
      files: startHere(facts, fileId),
      change: (path: string, symbol: string | null) =>
        presentChange(
          identity,
          { path, symbol },
          { ...facts, flows: facts.flows.map((flow) => codeOfFlow(flow, routes, models)) },
          fileId,
        ),
    };
  }

  it.each([
    ["thumbify", thumbify, "server/controllers/AuthControllers.ts", "loginUser"],
    ["medislot", medislot, "backend/src/services/appointments.js", null],
  ])("answers about %s exactly what the facts say", async (_name, make, path, symbol) => {
    const facts = make();
    const { runId } = await published(facts);
    const right = await expected(facts, runId);
    expect(await flows.overview(userId, runId)).toEqual(right.overview);
    for (const { key } of facts.flows) {
      expect(await flows.flow(userId, runId, key)).toEqual(right.flow(key));
    }
    expect((await flows.looseEnds(userId, runId))?.looseEnds).toEqual(right.looseEnds);
    expect((await flows.startHere(userId, runId))?.files).toEqual(right.files);
    const change = await flows.change(userId, runId, right.fileId(path)!, symbol);
    expect(change).toEqual(right.change(path, symbol));
    expect(change?.flows.length).toBeGreaterThan(0);
    expect((await flows.roles(userId, runId))?.size).toBe(facts.roles.length);
    expect(await flows.change(userId, runId, right.fileId(path)!, "noSuchName")).toBeNull();
    const run = await createAnalysisService(api).get(userId, runId);
    expect(run?.summary?.flows).toEqual({
      state: "ready",
      pages: facts.pages.length,
      routes: facts.routes.length,
      flows: facts.flows.length,
      limited: false,
    });
  });

  it("shows nothing to another user, and nothing of another run", async () => {
    const facts = thumbify();
    const { runId } = await published(facts);
    const stranger = await addUser();
    const theirs = await published(medislot(), stranger);
    const key = facts.flows[0]!.key;
    const file = (await expected(facts, runId)).fileId(facts.roles[0]!.path)!;
    const theirFile = (await expected(medislot(), theirs.runId)).fileId(medislot().roles[0]!.path)!;

    // The controls: each of these answers its own user.
    expect(await flows.flow(userId, runId, key)).toBeDefined();
    expect(await flows.change(userId, runId, file, null)).toBeDefined();
    expect(await flows.change(stranger, theirs.runId, theirFile, null)).toBeDefined();

    for (const id of [runId, randomUUID()]) {
      expect(await flows.overview(stranger, id)).toBeUndefined();
      expect(await flows.flow(stranger, id, key)).toBeUndefined();
      expect(await flows.looseEnds(stranger, id)).toBeUndefined();
      expect(await flows.startHere(stranger, id)).toBeUndefined();
      expect(await flows.change(stranger, id, file, null)).toBeUndefined();
      expect(await flows.roles(stranger, id)).toBeUndefined();
    }

    // The own run, but a flow or a file of the other one.
    expect(await flows.flow(stranger, theirs.runId, key)).toBeUndefined();
    expect(await flows.change(stranger, theirs.runId, file, null)).toBeUndefined();
    expect(await flows.change(userId, runId, theirFile, null)).toBeUndefined();
  });

  it("never mixes in a result that has the same keys and paths", async () => {
    const facts = thumbify();
    const twin = structuredClone(facts);
    twin.project.evidence = [];
    twin.totals.flows += 1;
    for (const one of [...twin.pages, ...twin.shared, ...twin.flows, ...twin.forms]) {
      one.name = "Theirs";
    }
    for (const model of twin.models) model.fields = ["theirs"];
    for (const role of twin.roles) role.about = "Theirs";
    for (const { steps, endings } of twin.routes) {
      for (const step of steps) step.name = "Theirs";
      for (const ending of endings) ending.fields = ["theirs"];
    }
    // One before and one after, whatever order the rows are read in.
    const before = await addUser();
    await published(twin, before);
    const { runId } = await published(facts);
    const after = await addUser();
    await published(twin, after);

    const { fileId } = await expected(facts, runId);
    const answers = async () => ({
      overview: await flows.overview(userId, runId),
      looseEnds: await flows.looseEnds(userId, runId),
      startHere: await flows.startHere(userId, runId),
      flows: await Promise.all(facts.flows.map(({ key }) => flows.flow(userId, runId, key))),
      changes: await Promise.all(
        facts.models.map(({ place }) => flows.change(userId, runId, fileId(place[0])!, null)),
      ),
      roles: await flows.roles(userId, runId),
    });
    const all = await answers();
    expect(JSON.stringify(all)).not.toMatch(/theirs/i);
    await admin.query("DELETE FROM analysis_runs WHERE user_id = ANY ($1::uuid[])", [
      [before, after],
    ]);
    expect(await answers()).toEqual(all);
  });

  it("answers through a run that reuses the result, and not without flows", async () => {
    const facts = thumbify();
    const { runId } = await published(facts);
    const [again] = await started(userId, SHA);
    expect(await store.reuse(again)).toBe(true);
    const overview = await flows.overview(userId, again.runId);
    expect(overview?.analysisId).toBe(again.runId);
    expect(overview?.flows).toHaveLength(facts.flows.length);
    await admin.query("DELETE FROM insights WHERE analysis_id = $1", [runId]);
    expect(await flows.overview(userId, again.runId)).toBeUndefined();
    expect(await flows.overview(userId, runId)).toBeUndefined();
  });

  it("checks a method as its class", async () => {
    const facts = thumbify();
    const path = facts.roles[0]!.path;
    const user = facts.roles[1]!.path;
    facts.uses = [{ from: [user, "run"], to: [path, "Mailer"] }];
    const result = resultOf(facts);
    const file = result.files.find((one) => one.path === path)!;
    const range = { startLine: 1, endLine: 1, exported: false };
    file.symbols = [
      { kind: "class", name: "Mailer", qualifiedName: "Mailer", parent: null, ...range },
      { kind: "method", name: "send", qualifiedName: "Mailer.send", parent: 0, ...range },
    ];
    const [run] = await started(userId, SHA);
    expect(await store.publish(run, result)).toBe(true);
    const id = (await expected(facts, run.runId)).fileId(path)!;
    const change = await flows.change(userId, run.runId, id, "Mailer.send");
    expect(change?.target.symbol).toBe("Mailer");
    expect(change?.affected.map((one) => [one.path, one.symbol])).toEqual([[user, "run"]]);
  });

  it("publishes flows with the run or not at all", async () => {
    const [run] = await started(userId, SHA);
    const facts = thumbify();
    const result = resultOf(facts);
    // A role for a file that the run does not have: only the database can notice.
    const broken = { ...facts, roles: [...facts.roles, { ...facts.roles[0]!, path: "no.ts" }] };
    await expect(store.publish(run, { ...result, facts: broken })).rejects.toMatchObject({
      code: "23514",
    });
    const stop = new AbortController();
    stop.abort(new Error("stopped"));
    await expect(store.publish(run, result, stop.signal)).rejects.toThrow("stopped");
    for (const table of ["insights", "insight_items", "symbol_uses", "analysis_files"]) {
      const rows = await admin.query(`SELECT 1 FROM ${table} WHERE analysis_id = $1`, [run.runId]);
      expect(rows.rowCount, table).toBe(0);
    }
    expect(await store.publish(run, result)).toBe(true);
  });

  describe("the database refuses, whatever the application does", () => {
    let mine: string;
    let other: string;
    let file: string;
    let otherFile: string;
    let repositoryId: string;

    beforeEach(async () => {
      ({ runId: mine, repositoryId } = await published(thumbify()));
      ({ runId: other } = await published(thumbify(), userId, "b".repeat(40)));
      const fileOf = async (run: string) =>
        (
          await admin.query<{ id: string }>(
            "SELECT id FROM analysis_files WHERE analysis_id = $1 ORDER BY path LIMIT 1",
            [run],
          )
        ).rows[0]!.id;
      file = await fileOf(mine);
      otherFile = await fileOf(other);
    });

    const item = (more: Record<string, unknown> = {}) => {
      const row = {
        analysis_id: mine,
        kind: "model",
        position: 4_000,
        key: "x",
        file_id: file,
        outline: "{}",
        detail: null,
        ...more,
      };
      return admin.query(
        `INSERT INTO insight_items (${Object.keys(row).join()})
         VALUES (${Object.keys(row).map((_, at) => `$${at + 1}`)})`,
        Object.values(row),
      );
    };
    const use = (from: string, to: string, name = "a", position = 39_999) =>
      admin.query("INSERT INTO symbol_uses VALUES ($1, $2, $3, $4, $5, '')", [
        mine,
        position,
        from,
        name,
        to,
      ]);

    it("accepts a row inside of one run (the control)", async () => {
      await item();
      await use(file, file);
    });

    it("rows that lead to another run, are too large or make no sense", async () => {
      const FOREIGN_KEY = "23503";
      const CHECK = "23514";
      const UNIQUE = "23505";
      const large = JSON.stringify({ a: "x".repeat(400_000) });

      for (const [change, code] of [
        [{ file_id: otherFile }, FOREIGN_KEY],
        [{ analysis_id: other }, FOREIGN_KEY],
        [{ analysis_id: randomUUID() }, FOREIGN_KEY],
        [{ kind: "secret" }, CHECK],
        [{ position: 5_000 }, CHECK],
        [{ key: null }, CHECK],
        [{ key: thumbify().models[0]!.key }, UNIQUE],
        [{ file_id: null }, CHECK],
        [{ detail: "{}" }, CHECK],
        [{ kind: "flow" }, CHECK],
        [{ outline: "[]" }, CHECK],
        [{ outline: large }, CHECK],
        [{ kind: "flow", detail: large }, CHECK],
      ] as const) {
        await expect(item(change), JSON.stringify(change).slice(0, 80)).rejects.toMatchObject({
          code,
        });
      }
      for (const [from, to, name, position, code] of [
        [otherFile, file, "a", 39_999, FOREIGN_KEY],
        [file, otherFile, "a", 39_999, FOREIGN_KEY],
        [file, file, "a".repeat(201), 39_999, CHECK],
        [file, file, "a\nb", 39_999, CHECK],
        [file, file, "a", 40_000, CHECK],
      ] as const) {
        await expect(use(from, to, name, position)).rejects.toMatchObject({ code });
      }
    });

    it("notes for a repository of somebody else, and too much of them", async () => {
      const stranger = await addUser();
      const save = (user: string, items: string, version = 1) =>
        admin.query("INSERT INTO personalizations VALUES ($1, $2, $3, $4)", [
          user,
          repositoryId,
          version,
          items,
        ]);
      await expect(save(stranger, "[]")).rejects.toMatchObject({ code: "23503" });
      const many = JSON.stringify(Array(MAX_PERSONAL_ITEMS + 1).fill(0));
      const large = JSON.stringify(["x".repeat(1_500_000)]);
      for (const items of ["{}", "5", many, large]) {
        await expect(save(userId, items)).rejects.toMatchObject({ code: "23514" });
      }
      await expect(save(userId, "[]", 0)).rejects.toMatchObject({ code: "23514" });
      await save(userId, "[]");
    });
  });

  describe("personalizations", () => {
    const item = (path: string, note = ""): PersonalItem => ({
      path,
      role: "page",
      position: { x: 1.5, y: -2 },
      size: null,
      color: "blue",
      hidden: true,
      note,
    });

    it("each save replaces everything and needs the last version", async () => {
      const { repositoryId } = await published(thumbify());
      expect(await personal.load(userId, repositoryId)).toEqual({ version: 0, items: [] });
      const first = [item("a", "Ünï <b>\n")];
      expect(await personal.save(userId, repositoryId, { version: 1, items: first })).toBe(
        undefined,
      );
      expect(await personal.save(userId, repositoryId, { version: 0, items: first })).toBe(1);
      expect(await personal.save(userId, repositoryId, { version: 0, items: [] })).toBe(undefined);
      expect(await personal.load(userId, repositoryId)).toEqual({ version: 1, items: first });
      expect(await personal.save(userId, repositoryId, { version: 1, items: [] })).toBe(2);
      expect(await personal.load(userId, repositoryId)).toEqual({ version: 2, items: [] });
    });

    it("of two saves at the same time only one succeeds", async () => {
      const { repositoryId } = await published(thumbify());
      for (const version of [0, 1]) {
        const saved = await Promise.all(
          Array.from({ length: 6 }, (_, at) =>
            personal.save(userId, repositoryId, { version, items: [item(`${at}`)] }),
          ),
        );
        expect(saved.filter((one) => one !== undefined)).toEqual([version + 1]);
        const stored = await personal.load(userId, repositoryId);
        expect(stored?.items[0]?.path).toBe(`${saved.indexOf(version + 1)}`);
      }
    });

    it("takes the last change of a page that did not wait for its save", async () => {
      const { repositoryId } = await published(thumbify());
      const save = (version: number, note: string, previous?: string) =>
        personal.save(userId, repositoryId, {
          version,
          items: [item("a", note)],
          ...(previous !== undefined && { previous: [item("a", previous)] }),
        });
      const note = async () => (await personal.load(userId, repositoryId))?.items[0]?.note;
      // For the first save ever, and for a later one.
      for (const version of [0, 2]) {
        expect(await save(version, "one")).toBe(version + 1);
        // Something else than that was saved in between: a change of somebody else.
        expect(await save(version, "two", "other")).toBeUndefined();
        expect(await save(version, "two")).toBeUndefined();
        expect(await note()).toBe("one");
        expect(await save(version, "two", "one")).toBe(version + 2);
        // The same once more, or the first one late: too old.
        expect(await save(version, "two", "one")).toBeUndefined();
        expect(await save(version, "one")).toBeUndefined();
        expect(await note()).toBe("two");
      }
      // It overtakes the first one.
      expect(await save(4, "four", "three")).toBe(5);
      expect(await save(4, "three")).toBeUndefined();
      expect(await note()).toBe("four");
    });

    it("holds the most that the API accepts", async () => {
      const { repositoryId } = await published(thumbify());
      const items = Array.from({ length: MAX_PERSONAL_ITEMS }, (_, at) =>
        item(`${at}/${"p".repeat(600)}`, at < 120 ? '"'.repeat(MAX_NOTE_LENGTH) : ""),
      );
      expect(JSON.stringify(items).length).toBeGreaterThan(900_000);
      expect(await personal.save(userId, repositoryId, { version: 0, items })).toBe(1);
    });

    it("belong to one user, and outlive an analysis but not the repository", async () => {
      const { repositoryId } = await published(thumbify());
      await personal.save(userId, repositoryId, { version: 0, items: [item("a", "mine")] });
      const stranger = await addUser();
      const theirs = await published(thumbify(), stranger);
      await personal.save(stranger, theirs.repositoryId, { version: 0, items: [item("b")] });

      expect(await personal.load(stranger, repositoryId)).toBeUndefined();
      for (const version of [0, 1]) {
        expect(await personal.save(stranger, repositoryId, { version, items: [] })).toBeUndefined();
      }
      const next = await published(thumbify(), userId, "c".repeat(40));
      expect(next.repositoryId).toBe(repositoryId);
      expect((await personal.load(userId, repositoryId))?.items[0]?.note).toBe("mine");

      expect(await createAnalysisService(api).deleteRepository(userId, repositoryId)).toBe(
        "deleting",
      );
      expect(await personal.load(userId, repositoryId)).toBeUndefined();
      expect(await personal.save(userId, repositoryId, { version: 1, items: [] })).toBeUndefined();

      for (let left = await store.nextDeletion(); left; left = await store.nextDeletion()) {
        while (await store.deleteStep(left));
      }
      const notes = await admin.query<{ user_id: string }>(
        "SELECT user_id FROM personalizations WHERE user_id = ANY($1::uuid[])",
        [[userId, stranger]],
      );
      expect(notes.rows).toEqual([{ user_id: stranger }]);
      const items = await admin.query(
        `SELECT 1 FROM insight_items WHERE analysis_id = ANY($1::uuid[])`,
        [[next.runId]],
      );
      expect(items.rowCount).toBe(0);
      expect(await flows.overview(stranger, theirs.runId)).toBeDefined();
    });
  });

  it("the largest result: publishing, every answer and deleting in time", async () => {
    const all = largest();
    const facts = fitFacts(all, linesOf(all));
    expect([facts.flows.length, facts.uses.length]).toEqual([FACT_LIMITS.flows, FACT_LIMITS.uses]);
    const times: Record<string, number> = {};
    const timed = async <T>(name: string, work: () => Promise<T>): Promise<T> => {
      const start = performance.now();
      const result = await work();
      times[name] = Math.round(performance.now() - start);
      return result;
    };
    const { runId, repositoryId } = await timed("publish", () => published(facts));
    const files = await expected(facts, runId);
    await timed("overview", () => flows.overview(userId, runId));
    await timed("flow", () => flows.flow(userId, runId, facts.flows[7]!.key));
    await timed("loose ends", () => flows.looseEnds(userId, runId));
    // What the texts by an AI are made from, with the rights and limits of the worker.
    const project = await timed("everything", () =>
      createFactReader(worker)({
        userId,
        repositoryId,
        commitSha: SHA,
        engineVersion: ENGINE_VERSION,
      }),
    );
    expect(project?.flows).toHaveLength(FACT_LIMITS.flows);
    const plan = await timed("plan", async () => planOf(project!));
    expect([plan.groups.length, plan.isCut]).toEqual([MAX_GROUPS, true]);
    await timed("start here", () => flows.startHere(userId, runId));
    const change = await timed("change check", () =>
      flows.change(userId, runId, files.fileId("src/1.js")!, null),
    );
    expect(change?.affected.length).toBeGreaterThan(0);
    await createAnalysisService(api).deleteRepository(userId, repositoryId);
    // What PostgreSQL believes when a table was looked at while everything in it was deleted.
    await admin.query(
      `SELECT pg_restore_relation_stats('schemaname', 'public', 'relname', name::text,
         'relpages', (pg_relation_size(name::regclass) / 8192)::int, 'reltuples', 0::real)
       FROM unnest(ARRAY['relations', 'symbol_uses', 'insight_items', 'analysis_files']) AS name`,
    );
    let slowest = 0;
    await timed("delete", async () => {
      for (let left = await store.nextDeletion(); left; left = await store.nextDeletion()) {
        for (let more: boolean | "busy" = true; more;) {
          const start = performance.now();
          more = await store.deleteStep(left);
          slowest = Math.max(slowest, performance.now() - start);
        }
      }
    });
    times["slowest delete step"] = Math.round(slowest);
    console.info(`The largest result, in ms: ${JSON.stringify(times)}`);
    expect(times.publish).toBeLessThan(30_000);
    // The worker's statements end after 15 s.
    expect(slowest).toBeLessThan(5_000);
    for (const name of ["overview", "flow", "loose ends", "start here", "change check"]) {
      expect(times[name], name).toBeLessThan(5_000);
    }
  });
});
