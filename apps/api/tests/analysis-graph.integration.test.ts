// The queries of the graph and "Analyze again" on the real, migrated Compose
// database: the API's side as devmirror_api, the worker's as devmirror_worker.
// Runs in the db-roles container (CI smoke step 02).
import { randomBytes, randomUUID } from "node:crypto";
import type { AnalysisRelation } from "@devmirror/shared";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ENGINE_VERSION } from "../src/analysis/config.js";
import { createDeleter } from "../src/analysis/deleter.js";
import { type GraphService, createGraphService } from "../src/analysis/graph.js";
import { type AnalysisService, createAnalysisService } from "../src/analysis/service.js";
import { type AnalysisStore, type ClaimedRun, createAnalysisStore } from "../src/analysis/store.js";
import { API_QUERY_LIMITS, WORKER_QUERY_LIMITS } from "../src/config/timeouts.js";
import type { ScanResult } from "../src/scanner/client.js";
import { createSourceStore } from "../src/source/store.js";
import { createAdminPool, createRolePool } from "./db-privileges-helpers.js";
import { type Sources, linkSources } from "./link-fixtures.js";

const shouldRun = process.env.DEVMIRROR_RUN_DB_PRIVILEGES === "1";
const SHA = "a".repeat(40);
const NOBODY = "00000000-0000-4000-8000-000000000000";

const SOURCES: Sources = {
  "package.json": '{ "dependencies": { "express": "4" } }\n',
  "main.ts": `import { save } from "./src/store";
import { helper } from "./src/util/helper";
save(); save();
helper();
`,
  "src/store.ts": `import express from "express";
import { helper } from "./util/helper";
import type { Shape } from "./util/helper";
export function save() { helper(); }
const app = express();
app.get("/items", save);
app.post("/items", wrap(save));
`,
  "src/util/helper.ts": `import { save } from "../store";
export interface Shape {}
export class Made implements Shape { run() { save(); } }
export function helper() {}
`,
  "src2/other.ts": 'import "../main";\n',
  "alone.ts": "export const x = 1;\n",
};

describe.skipIf(!shouldRun)("analysis graph", { timeout: 60_000 }, () => {
  let admin: Pool;
  let api: Pool;
  let worker: Pool;
  let service: AnalysisService;
  let graph: GraphService;
  let store: AnalysisStore;
  let result: ScanResult;
  let userId: string;
  const users: string[] = [];

  beforeAll(async () => {
    admin = createAdminPool();
    api = createRolePool("api", API_QUERY_LIMITS);
    worker = createRolePool("worker", WORKER_QUERY_LIMITS);
    service = createAnalysisService(api);
    graph = createGraphService(api);
    store = createAnalysisStore(worker);
    result = await linkSources(SOURCES);
  });

  afterAll(async () => {
    await admin.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [users]);
    await Promise.allSettled([admin.end(), api.end(), worker.end()]);
  });

  async function newUser(): Promise<string> {
    const id = randomUUID();
    users.push(id);
    await api.query("INSERT INTO users (id, display_name) VALUES ($1, 'Test')", [id]);
    return id;
  }

  let gitHubId = 0;
  beforeEach(async () => {
    userId = await newUser();
    gitHubId = randomBytes(5).readUIntBE(0, 5) + 1;
  });

  /** Submits, or uses the given run, up to the point where the scan would start. */
  async function confirmed(user: string, runId?: string, commitSha = SHA): Promise<ClaimedRun> {
    const id =
      runId ??
      ((await service.submit(user, "fake/repository")) as { kind: "created"; id: string }).id;
    const run = (await store.claim(id))!;
    await store.confirmRepository(
      run,
      { gitHubId, fullName: "Fake/Repository", defaultBranch: "main", commitSha },
      ENGINE_VERSION,
    );
    return run;
  }

  async function published(data = result, user = userId, commitSha = SHA): Promise<string> {
    const run = await confirmed(user, undefined, commitSha);
    expect(await store.publish(run, data)).toBe(true);
    return run.runId;
  }

  async function fileId(runId: string, path: string, user = userId): Promise<string> {
    return (await service.files(user, runId, 1)).find((file) => file.path === path)!.id;
  }

  /** Edges as "from -> to TYPE xcount confidence", with paths instead of positions. */
  const drawn = ({
    nodes,
    edges,
  }: {
    nodes: { path: string }[];
    edges: { source: number; target: number; type: string; count: number; confidence: string }[];
  }) =>
    edges
      .map(
        ({ source, target, type, count, confidence }) =>
          `${nodes[source]?.path} -> ${nodes[target]?.path} ${type} x${count} ${confidence}`,
      )
      .sort();

  const line = ({ type, source, target, evidence, count, method, confidence }: AnalysisRelation) =>
    [
      type,
      `${source.path}${source.symbol ? `#${source.symbol.qualifiedName}` : ""}`,
      "->",
      target.kind === "file"
        ? `${target.path}${target.symbol ? `#${target.symbol.qualifiedName}` : ""}`
        : target.kind === "package"
          ? `<${target.name}>`
          : `${target.method} ${target.path}`,
      `${method} ${confidence} x${count} at ${evidence.path}:${evidence.startLine}-${evidence.endLine}`,
    ].join(" ");

  describe("the graph", () => {
    it("folders: the direct children, with everything below them", async () => {
      const runId = await published();
      const root = (await graph.graph(userId, runId, "folder", ""))!;
      expect(root).toMatchObject({ commitSha: SHA, truncated: false });
      expect(root.nodes).toEqual([
        { kind: "file", path: "alone.ts", id: await fileId(runId, "alone.ts"), unresolved: 0 },
        { kind: "file", path: "main.ts", id: await fileId(runId, "main.ts"), unresolved: 0 },
        {
          kind: "file",
          path: "package.json",
          id: await fileId(runId, "package.json"),
          unresolved: 0,
        },
        // The handler of "POST /items" is the result of wrap(), which nothing declares.
        { kind: "folder", path: "src", files: 2, unresolved: 2 },
        { kind: "folder", path: "src2", files: 1, unresolved: 0 },
      ]);
      expect(root.outside).toEqual({ total: 0, links: [] });
      expect(drawn(root)).toEqual([
        "main.ts -> src CALLS x2 detected",
        "main.ts -> src IMPORTS x2 detected",
        "src2 -> main.ts IMPORTS x1 detected",
      ]);

      // Not "src2", although its name starts the same.
      const src = (await graph.graph(userId, runId, "folder", "src"))!;
      expect(src.nodes.map(({ path }) => path)).toEqual(["src/store.ts", "src/util"]);
      expect(drawn(src)).toEqual([
        "src/store.ts -> src/util CALLS x1 detected",
        "src/store.ts -> src/util IMPORTS x2 detected",
        "src/util -> src/store.ts CALLS x1 detected",
        "src/util -> src/store.ts IMPORTS x1 detected",
      ]);
    });

    it("what a folder has to do with files outside of it, and no other folder's", async () => {
      const runId = await published();
      const outside = async (level: "folder" | "file", within: string) => {
        const { nodes, outside } = (await graph.graph(userId, runId, level, within))!;
        const ids = await Promise.all(outside.links.map(({ path }) => fileId(runId, path)));
        expect(outside.links.map((link) => link.fileId)).toEqual(ids);
        for (const { counts, count, confidence } of outside.links) {
          expect(counts).toEqual({ detected: 0, inferred: 0, uncertain: 0, [confidence]: count });
        }
        return [
          outside.total,
          ...outside.links.map(
            ({ node, path, direction, type, count, confidence }) =>
              `${nodes[node]?.path} ${direction} ${path} ${type} x${count} ${confidence}`,
          ),
        ];
      };
      const fromMain = (helper: string) => [
        4,
        "src/store.ts in main.ts CALLS x1 detected",
        `${helper} in main.ts CALLS x1 detected`,
        "src/store.ts in main.ts IMPORTS x1 detected",
        `${helper} in main.ts IMPORTS x1 detected`,
      ];
      expect(await outside("file", "src")).toEqual(fromMain("src/util/helper.ts"));
      expect(await outside("folder", "src")).toEqual(fromMain("src/util"));
      // Both directions; what is in "src" but not in "src/util" is outside of it.
      expect(await outside("file", "src/util")).toEqual([
        7,
        "src/util/helper.ts in src/store.ts IMPORTS x2 detected",
        "src/util/helper.ts in main.ts CALLS x1 detected",
        "src/util/helper.ts in main.ts IMPORTS x1 detected",
        "src/util/helper.ts in src/store.ts CALLS x1 detected",
        "src/util/helper.ts out src/store.ts CALLS x1 detected",
        "src/util/helper.ts out src/store.ts IMPORTS x1 detected",
      ]);
    });

    it("lists at most 100 links that lead outside, but counts all", async () => {
      const runId = await published(
        await linkSources({
          "in/all.ts": Array.from({ length: 101 }, (_, i) => `import "../x/${i}";\n`).join(""),
          ...Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`x/${i}.ts`, "\n"])),
        }),
      );
      const { outside } = (await graph.graph(userId, runId, "folder", "in"))!;
      expect([outside.total, outside.links.length]).toEqual([101, 100]);

      // More nodes than are shown: only links of those that are.
      const many = await published(
        await linkSources({
          "main.ts": "export const x = 1;\n",
          ...Object.fromEntries(
            Array.from({ length: 502 }, (_, i) => [
              `in/f${String(i).padStart(3, "0")}.ts`,
              i < 499 ? "\n" : 'import "../main";\n',
            ]),
          ),
        }),
        userId,
        "b".repeat(40),
      );
      const cut = (await graph.graph(userId, many, "file", "in"))!;
      expect([cut.nodes.length, cut.truncated, cut.outside.total]).toEqual([500, true, 1]);
      expect(cut.outside.links.map(({ node }) => cut.nodes[node]?.path)).toEqual(["in/f499.ts"]);
    });

    it("counts what was not resolved, without the functions of the platform", async () => {
      const runId = await published();
      const set = (path: string, counts: object) =>
        admin.query(
          "UPDATE analysis_files SET reference_counts = $3 WHERE analysis_id = $1 AND path = $2",
          [runId, path, counts],
        );
      await set("src/store.ts", { call_member: 3, import_not_found: 1, call_builtin: 50 });
      await set("src/util/helper.ts", { route_path: 2, heritage_builtin: 9 });
      const unresolved = ({ nodes }: { nodes: { path: string; unresolved: number }[] }) =>
        nodes.filter((node) => node.unresolved > 0).map((node) => [node.path, node.unresolved]);
      expect(unresolved((await graph.graph(userId, runId, "folder", ""))!)).toEqual([["src", 6]]);
      const files = [
        ["src/store.ts", 4],
        ["src/util/helper.ts", 2],
      ];
      expect(unresolved((await graph.graph(userId, runId, "file", ""))!)).toEqual(files);
      const near = await graph.neighbors(userId, runId, await fileId(runId, "src/store.ts"), 1);
      expect(unresolved(near!)).toEqual(files);
    });

    it("files: all of them below a folder; an unknown folder is not empty but missing", async () => {
      const runId = await published();
      const all = (await graph.graph(userId, runId, "file", ""))!;
      expect(all.nodes).toHaveLength(6);
      expect(drawn(all)).toContain("main.ts -> src/util/helper.ts CALLS x1 detected");
      expect(drawn(all)).toHaveLength(9);
      const below = (await graph.graph(userId, runId, "file", "src"))!;
      expect(below.nodes.map(({ path }) => path)).toEqual(["src/store.ts", "src/util/helper.ts"]);

      for (const folder of ["sr", "src/", "SRC", "main.ts", "s%", "___"]) {
        expect(await graph.graph(userId, runId, "file", folder)).toBeUndefined();
      }
    });

    it("a combined edge has the lowest confidence of its parts", async () => {
      const runId = await published(
        await linkSources({
          "a.ts": `import { Made } from "./b";
const made = new Made();
made.run();
`,
          "b.ts": "export class Made { run() {} }\n",
          "c.ts": 'import { twin } from "./all";\ntwin();\n',
          "all.ts": 'export * from "./d/one";\nexport * from "./d/two";\n',
          "d/one.ts": "export function twin() {}\n",
          "d/two.ts": "export function twin() {}\n",
        }),
      );
      const root = (await graph.graph(userId, runId, "folder", ""))!;
      const edges = drawn(root);
      expect(edges).toContain("a.ts -> b.ts CALLS x2 inferred");
      expect(
        root.edges
          .filter(({ type }) => type === "CALLS")
          .map(({ counts }) => counts)
          .sort((a, b) => b.detected - a.detected),
      ).toEqual([
        { detected: 1, inferred: 1, uncertain: 0 },
        { detected: 0, inferred: 0, uncertain: 2 },
      ]);
      expect(edges).toContain("c.ts -> d CALLS x2 uncertain");
    });

    it("shows at most 500 nodes and 2,000 edges, and says so", async () => {
      const count = 501;
      const many = (files: number, imports: number) =>
        linkSources(
          Object.fromEntries(
            Array.from({ length: files }, (_, i) => [
              `f${String(i).padStart(3, "0")}.ts`,
              Array.from(
                { length: imports },
                (_, k) => `import "./f${String((i + k + 1) % files).padStart(3, "0")}";\n`,
              ).join(""),
            ]),
          ),
        );
      const exact = await published(await many(500, 4));
      const full = (await graph.graph(userId, exact, "file", ""))!;
      expect([full.nodes.length, full.edges.length, full.truncated]).toEqual([500, 2_000, false]);

      const nodes = await published(await many(count, 1), userId, "b".repeat(40));
      const cut = (await graph.graph(userId, nodes, "file", ""))!;
      expect([cut.nodes.length, cut.truncated]).toEqual([500, true]);
      expect(cut.edges.every(({ source, target }) => source < 500 && target < 500)).toBe(true);

      const edges = await published(await many(500, 5), userId, "c".repeat(40));
      const most = (await graph.graph(userId, edges, "file", ""))!;
      expect([most.nodes.length, most.edges.length, most.truncated]).toEqual([500, 2_000, true]);

      // The same for the surroundings of a file: everything is reachable from it.
      const start = await fileId(edges, "f000.ts");
      const near = (await graph.neighbors(userId, edges, start, 5))!;
      expect(near).toMatchObject({ truncated: false });
      expect(near.nodes).toHaveLength(51);
      const star = await published(
        await linkSources({
          "all.ts": Array.from({ length: count }, (_, i) => `import "./x/${i}";\n`).join(""),
          ...Object.fromEntries(Array.from({ length: count }, (_, i) => [`x/${i}.ts`, "\n"])),
        }),
        userId,
        "d".repeat(40),
      );
      const around = (await graph.neighbors(userId, star, await fileId(star, "all.ts"), 1))!;
      expect([around.nodes.length, around.edges.length, around.truncated]).toEqual([
        500,
        499,
        true,
      ]);
    });
  });

  describe("the relations of a file or symbol", () => {
    const query = { of: "file", direction: "out", types: [], page: 1 } as const;

    it("what a file uses, with evidence", async () => {
      const runId = await published();
      const id = await fileId(runId, "src/store.ts");
      const found = (await graph.relations(userId, runId, { ...query, id }))!;
      expect(found).toMatchObject({ commitSha: SHA, total: 7 });
      expect(found.relations.map(line).sort()).toEqual([
        "CALLS src/store.ts -> <express> package detected x2 at src/store.ts:6-6",
        "CALLS src/store.ts#app -> <express> package detected x1 at src/store.ts:5-5",
        "CALLS src/store.ts#save -> src/util/helper.ts#helper imported detected x1 at src/store.ts:4-4",
        "HANDLES src/store.ts#save -> GET /items express_route detected x1 at src/store.ts:6-6",
        "IMPORTS src/store.ts -> <express> package detected x1 at src/store.ts:1-1",
        "IMPORTS src/store.ts -> src/util/helper.ts relative detected x1 at src/store.ts:2-2",
        "IMPORTS src/store.ts -> src/util/helper.ts relative detected x1 at src/store.ts:3-3",
      ]);
    });

    it("names the file that the evidence is in: for a handled route, the route's", async () => {
      const runId = await published(
        await linkSources({
          "app.ts":
            'import express from "express";\nimport { list } from "./items";\nconst app = express();\napp.get("/items", list);\n',
          "items.ts": "\n\n\n\n\n\nexport function list() {}\n",
        }),
        userId,
        "e".repeat(40),
      );
      const [app, items] = [await fileId(runId, "app.ts"), await fileId(runId, "items.ts")];
      const handled = (await graph.relations(userId, runId, {
        ...query,
        id: items,
        types: ["HANDLES"],
      }))!;
      expect(handled.relations).toMatchObject([
        {
          type: "HANDLES",
          source: { fileId: items, symbol: { qualifiedName: "list" } },
          evidence: { fileId: app, path: "app.ts", startLine: 4, endLine: 4 },
        },
      ]);
      const imports = (await graph.relations(userId, runId, {
        ...query,
        id: app,
        types: ["IMPORTS"],
      }))!;
      expect(imports.relations.map(({ evidence }) => evidence.fileId)).toEqual([app, app]);
    });

    it("who uses it: by type, by symbol, never by a name alone", async () => {
      const runId = await published();
      const id = await fileId(runId, "src/util/helper.ts");
      const used = (await graph.relations(userId, runId, {
        ...query,
        id,
        direction: "in",
        types: ["IMPORTS", "RE_EXPORTS"],
      }))!;
      expect(used.total).toBe(3);
      expect(used.relations.map(line).sort()).toEqual([
        "IMPORTS main.ts -> src/util/helper.ts relative detected x1 at main.ts:2-2",
        "IMPORTS src/store.ts -> src/util/helper.ts relative detected x1 at src/store.ts:2-2",
        "IMPORTS src/store.ts -> src/util/helper.ts relative detected x1 at src/store.ts:3-3",
      ]);
      expect(used.relations.filter(({ typeOnly }) => typeOnly)).toHaveLength(1);

      const symbols = (await service.symbols(userId, runId, id, 1))!.symbols;
      const of = async (name: string, direction: "in" | "out") =>
        (await graph.relations(userId, runId, {
          of: "symbol",
          id: symbols.find(({ qualifiedName }) => qualifiedName === name)!.id,
          direction,
          types: [],
          page: 1,
        }))!.relations.map(line);
      expect(await of("helper", "in")).toEqual([
        "CALLS main.ts -> src/util/helper.ts#helper imported detected x1 at main.ts:4-4",
        "CALLS src/store.ts#save -> src/util/helper.ts#helper imported detected x1 at src/store.ts:4-4",
      ]);
      expect(await of("helper", "out")).toEqual([]);
      expect(await of("Made.run", "out")).toEqual([
        "CALLS src/util/helper.ts#Made.run -> src/store.ts#save imported detected x1 at src/util/helper.ts:3-3",
      ]);
      expect(await of("Made", "out")).toEqual([
        "IMPLEMENTS src/util/helper.ts#Made -> src/util/helper.ts#Shape local detected x1 at src/util/helper.ts:3-3",
      ]);
    });

    it("pages of 100, in a fixed order", async () => {
      const runId = await published(
        await linkSources({
          "main.ts": Array.from({ length: 205 }, (_, i) => `import "./x/${i}";\n`).join(""),
          ...Object.fromEntries(Array.from({ length: 205 }, (_, i) => [`x/${i}.ts`, "\n"])),
        }),
      );
      const id = await fileId(runId, "main.ts");
      const pages = await Promise.all(
        [1, 2, 3, 4].map(
          async (page) => (await graph.relations(userId, runId, { ...query, id, page }))!,
        ),
      );
      expect(pages.map(({ relations }) => relations.length)).toEqual([100, 100, 5, 0]);
      expect(pages.every(({ total }) => total === 205)).toBe(true);
      expect(
        pages.flatMap(({ relations }) => relations.map(({ evidence }) => evidence.startLine)),
      ).toEqual(Array.from({ length: 205 }, (_, i) => i + 1));
    });
  });

  it("neighbors: by distance, in both directions, and circles end", async () => {
    const runId = await published(
      await linkSources({
        "a.ts": 'import "./b";\n',
        "b.ts": 'import "./c";\n',
        "c.ts": 'import "./a";\nimport "./d";\n',
        "d.ts": 'import "./e";\n',
        "e.ts": "\n",
        "user.ts": 'import "./a";\n',
        "alone.ts": "\n",
      }),
    );
    const id = await fileId(runId, "a.ts");
    const near = async (depth: number) => (await graph.neighbors(userId, runId, id, depth))!;
    const at = async (depth: number) =>
      (await near(depth)).nodes.map((node) => `${node.path} ${node.depth}`);
    expect(await at(1)).toEqual(["a.ts 0", "b.ts 1", "c.ts 1", "user.ts 1"]);
    expect(await at(2)).toEqual(["a.ts 0", "b.ts 1", "c.ts 1", "user.ts 1", "d.ts 2"]);
    expect(await at(5)).toEqual(["a.ts 0", "b.ts 1", "c.ts 1", "user.ts 1", "d.ts 2", "e.ts 3"]);
    expect(drawn(await near(1))).toEqual([
      "a.ts -> b.ts IMPORTS x1 detected",
      "b.ts -> c.ts IMPORTS x1 detected",
      "c.ts -> a.ts IMPORTS x1 detected",
      "user.ts -> a.ts IMPORTS x1 detected",
    ]);
    const alone = await graph.neighbors(userId, runId, await fileId(runId, "alone.ts"), 5);
    expect(alone).toMatchObject({ edges: [], truncated: false });
    expect(alone?.nodes).toHaveLength(1);
  });

  it("a handler in another file leads to the file that registers its route", async () => {
    const runId = await published(
      await linkSources({
        "handlers.ts": "export function list() {}\n",
        "routes.ts": `import express from "express";
import { list } from "./handlers";
const app = express();
app.get("/list", list);
`,
      }),
    );
    const edges = [
      "handlers.ts -> routes.ts HANDLES x1 detected",
      "routes.ts -> handlers.ts IMPORTS x1 detected",
    ];
    expect(drawn((await graph.graph(userId, runId, "file", ""))!)).toEqual(edges);
    // Only by the route, in both directions.
    await admin.query("DELETE FROM relations WHERE analysis_id = $1 AND type = 'IMPORTS'", [runId]);
    for (const path of ["handlers.ts", "routes.ts"]) {
      const near = (await graph.neighbors(userId, runId, await fileId(runId, path), 1))!;
      expect(near.nodes).toHaveLength(2);
      expect(drawn(near)).toEqual([edges[0]]);
    }
  });

  it("routes with their handlers, and those without one", async () => {
    const runId = await published();
    const found = (await graph.routes(userId, runId, 1))!;
    expect(found).toMatchObject({ commitSha: SHA, total: 2 });
    expect(found.routes).toMatchObject([
      {
        framework: "express",
        method: "GET",
        path: "/items",
        complete: true,
        evidence: { path: "src/store.ts", startLine: 6, endLine: 6 },
        handlers: [
          { path: "src/store.ts", confidence: "detected", symbol: { qualifiedName: "save" } },
        ],
      },
      { method: "POST", path: "/items", handlers: [] },
    ]);
    expect((await graph.routes(userId, runId, 2))!.routes).toEqual([]);

    // Of one file: its own only, and nothing for a file of another run.
    const registers = await fileId(runId, "src/store.ts");
    expect(await graph.routes(userId, runId, 1, registers)).toEqual(found);
    const silent = (await service.files(userId, runId, 1)).find(({ id }) => id !== registers)!;
    expect(await graph.routes(userId, runId, 1, silent.id)).toMatchObject({ total: 0, routes: [] });
    const other = await published(result, userId, "b".repeat(40));
    expect(await graph.routes(userId, other, 1, registers)).toMatchObject({ total: 0, routes: [] });
  });

  it("every query is for one user and one run, and ends with a delete", async () => {
    const runId = await published();
    const other = await published(result, userId, "b".repeat(40));
    const stranger = await newUser();
    const theirs = await published(result, stranger);
    const symbolOf = async (user: string, run: string) =>
      (await service.symbols(user, run, await fileId(run, "src/store.ts", user), 1))!.symbols[0]!
        .id;
    /** Each query, asked by `user` about `run`, for a file and symbol of `of`. */
    const answers = async (user: string, run: string, file: string, symbol: string) =>
      Promise.all([
        graph.graph(user, run, "folder", ""),
        graph.graph(user, run, "file", "src"),
        graph.routes(user, run, 1),
        graph.neighbors(user, run, file, 5),
        ...(["in", "out"] as const).flatMap((direction) => [
          graph.relations(user, run, { of: "file", id: file, direction, types: [], page: 1 }),
          graph.relations(user, run, { of: "symbol", id: symbol, direction, types: [], page: 1 }),
        ]),
      ]);
    const file = await fileId(runId, "src/store.ts");
    const symbol = await symbolOf(userId, runId);
    const none = Array(8).fill(undefined);

    // Control: the owner gets an answer to each.
    expect((await answers(userId, runId, file, symbol)).every(Boolean)).toBe(true);
    expect(await answers(stranger, runId, file, symbol)).toEqual(none);
    expect(await answers(userId, theirs, file, symbol)).toEqual(none);
    expect(await answers(userId, NOBODY, file, symbol)).toEqual(none);
    // Files and symbols of the same user's other run, and of somebody else's.
    expect((await answers(userId, other, file, symbol)).slice(3)).toEqual(none.slice(3));
    const foreign = [
      await fileId(theirs, "src/store.ts", stranger),
      await symbolOf(stranger, theirs),
    ];
    expect((await answers(userId, runId, foreign[0]!, foreign[1]!)).slice(3)).toEqual(
      none.slice(3),
    );
    // Nothing of the other runs is counted: they hold the same repository.
    const own = await answers(userId, runId, file, symbol);
    expect(own[2]).toMatchObject({ total: 2, routes: { length: 2 } });
    expect(own[3]).toMatchObject({ nodes: { length: 4 } });

    const repositoryId = (await service.get(userId, runId))!.repositoryId!;
    expect(await service.deleteRepository(userId, repositoryId)).toBe("deleting");
    expect(await answers(userId, runId, file, symbol)).toEqual(none);
    expect((await answers(stranger, theirs, foreign[0]!, foreign[1]!)).every(Boolean)).toBe(true);
  });

  it("a source file: only of a visible result of its user, for the API and for the worker", async () => {
    const source = createSourceStore(worker);
    /** What the API and the worker find, each by its own query and database role. */
    const both = (user: string, run: string, file: string) =>
      Promise.all([
        service.file(user, run, file),
        source.file({ userId: user, runId: run, fileId: file }),
      ]);
    const none = [undefined, undefined];
    const runId = await published();
    const theirs = await published(result, await newUser());
    const other = await published(result, userId, "b".repeat(40));
    const file = await fileId(runId, "src/store.ts");
    const hash = result.files.find(({ path }) => path === "src/store.ts")!.sha256;

    const found = [
      { path: "src/store.ts", commitSha: SHA, repository: "Fake/Repository" },
      {
        repositoryId: (await service.get(userId, runId))!.repositoryId,
        gitHubId: String(gitHubId),
        fullName: "Fake/Repository",
        commitSha: SHA,
        path: "src/store.ts",
        contentHash: hash,
      },
    ];
    expect(await both(userId, runId, file)).toEqual(found);
    // A run that only shows another one's result leads to the same file.
    const reusing = await confirmed(userId);
    expect(await store.reuse(reusing)).toBe(true);
    expect(await both(userId, reusing.runId, file)).toEqual(found);

    const [stranger] = users.slice(-1);
    expect(await both(stranger!, runId, file)).toEqual(none);
    expect(await both(userId, theirs, file)).toEqual(none);
    expect(await both(userId, NOBODY, file)).toEqual(none);
    expect(await both(userId, runId, NOBODY)).toEqual(none);
    // A file of the same user's other run, and of the same path in somebody else's.
    expect(await both(userId, runId, await fileId(other, "src/store.ts"))).toEqual(none);
    const foreign = await fileId(theirs, "src/store.ts", stranger);
    expect(await both(userId, runId, foreign)).toEqual(none);
    expect((await both(stranger!, theirs, foreign)).every(Boolean)).toBe(true);
    // Not finished.
    const running = await confirmed(userId, undefined, "c".repeat(40));
    expect(await both(userId, running.runId, file)).toEqual(none);
    await store.fail(running, "INTERNAL_ERROR");

    const { repositoryId } = (await service.get(userId, runId))!;
    expect(await service.deleteRepository(userId, repositoryId!)).toBe("deleting");
    expect(await both(userId, runId, file)).toEqual(none);
    expect(await both(userId, reusing.runId, file)).toEqual(none);
    expect((await both(stranger!, theirs, foreign)).every(Boolean)).toBe(true);
  });

  it("routes are in byte order, not in the order of a language", async () => {
    // The latter took seconds for 40,000 long paths that start the same.
    const paths = Array.from({ length: 100 }, (_, i) => `/a${String(i).padStart(2, "0")}`);
    const runId = await published();
    await admin.query(
      `INSERT INTO routes (analysis_id, file_id, framework, method, path, is_complete, start_line, end_line)
       SELECT $1, $2, 'express', 'GET', path, true, 1, 1 FROM unnest($3::text[]) AS path`,
      [runId, await fileId(runId, "src/store.ts"), [...paths, "/B"]],
    );
    // In a dictionary "/B" follows them, on the next page.
    const page = async (number: number) =>
      (await graph.routes(userId, runId, number))!.routes.map(({ path }) => path);
    expect(await page(1)).toEqual(["/B", ...paths.slice(0, 99)]);
    expect(await page(2)).toEqual(["/a99", "/items", "/items"]);
  });

  it("the settings of a graph query stay in its transaction", async () => {
    const runId = await published();
    const own = createRolePool("api", API_QUERY_LIMITS);
    const settings = async () =>
      (
        await own.query(
          `SELECT current_setting('enable_nestloop') AS nested, current_setting('enable_seqscan') AS whole,
                  pg_backend_pid() AS connection`,
        )
      ).rows[0] as { connection: number };

    try {
      const before = await settings();
      expect(before).toMatchObject({ nested: "on", whole: "on" });
      const single = createGraphService(own);
      expect(await single.graph(userId, runId, "file", "")).toBeDefined();
      expect(await settings()).toEqual(before);
      await expect(single.neighbors(userId, runId, "no ID", 1)).rejects.toThrow();
      expect(await settings()).toEqual(before);
    } finally {
      await own.end();
    }
  });

  it("a reused run shows the graph of the run it reuses", async () => {
    const runId = await published();
    const again = await confirmed(userId);
    expect(await store.reuse(again)).toBe(true);
    const first = await graph.graph(userId, runId, "file", "");
    expect(first?.edges.length).toBeGreaterThan(0);
    expect(await graph.graph(userId, again.runId, "file", "")).toEqual(first);
  });

  describe("analyze again", () => {
    const limited = (): ScanResult => ({
      ...result,
      parse: { ...result.parse, files: { ...result.parse.files, timed_out: 1 } },
    });
    const started = async (runId: string, user = userId) => {
      const again = await service.again(user, runId);
      expect(again.kind).toBe("created");
      return (again as { id: string }).id;
    };
    const stored = async (runId: string) =>
      (
        await admin.query(
          `SELECT (SELECT count(*)::int FROM relations WHERE analysis_id = $1) AS relations,
                  (SELECT count(*)::int FROM analysis_files WHERE analysis_id = $1) AS files`,
          [runId],
        )
      ).rows[0];

    it("is offered only where a limit left something out", async () => {
      const complete = await published();
      expect((await service.get(userId, complete))!.retryable).toBe(false);
      expect(await service.again(userId, complete)).toEqual({ kind: "complete" });
      const partial = await published(limited(), userId, "b".repeat(40));
      expect((await service.get(userId, partial))!.retryable).toBe(true);
      // A result of an earlier version: the commit may have a newer one already.
      await admin.query("UPDATE analysis_runs SET engine_version = 'scan-2' WHERE id = $1", [
        partial,
      ]);
      expect((await service.get(userId, partial))!.retryable).toBe(false);
      expect(await service.again(userId, partial)).toEqual({ kind: "complete" });
      expect(await service.again(await newUser(), partial)).toEqual({ kind: "missing" });
      expect(await service.again(userId, NOBODY)).toEqual({ kind: "missing" });
    });

    it("replaces the result at once, for every run that shows it, and the old one is deleted", async () => {
      const old = await published(limited());
      const reusing = await confirmed(userId);
      expect(await store.reuse(reusing)).toBe(true);
      // Through the run that only shows it.
      const again = await started(reusing.runId);
      expect(await service.again(userId, old)).toEqual({ kind: "existing", id: again });
      expect(await service.submit(userId, "fake/other")).toEqual({ kind: "busy" });

      const run = await confirmed(userId, again);
      expect(run.replaces).toEqual({ commitSha: SHA, branch: "main" });
      // Nothing of a run that is not finished.
      expect(await graph.graph(userId, again, "file", "")).toBeUndefined();
      // Until the very end, the old result is there.
      expect((await service.get(userId, old))!.retryable).toBe(true);
      expect(await graph.graph(userId, old, "file", "")).toBeDefined();
      expect(await store.publish(run, result)).toBe(true);

      expect(await service.get(userId, old)).toBeUndefined();
      expect(await graph.graph(userId, old, "file", "")).toBeUndefined();
      expect(await service.again(userId, old)).toEqual({ kind: "missing" });
      expect((await service.list(userId)).map(({ id }) => id).sort()).toEqual(
        [again, reusing.runId].sort(),
      );
      const shown = (await service.get(userId, reusing.runId))!;
      expect(shown).toMatchObject({ reused: true, resultId: again, retryable: false });
      expect(await graph.graph(userId, reusing.runId, "file", "")).toEqual(
        await graph.graph(userId, again, "file", ""),
      );

      // Submitting the commit once more finds the new result, not the old one.
      const later = await confirmed(userId);
      expect(await store.reuse(later)).toBe(true);
      const kept = await admin.query("SELECT reused_run_id FROM analysis_runs WHERE id = $1", [
        later.runId,
      ]);
      expect(kept.rows).toEqual([{ reused_run_id: again }]);

      const lines: string[] = [];
      const log = (text: string) => void lines.push(text);
      await createDeleter({ store, log: { info: log, error: log } }).runOnce();
      expect(lines).toContain(`DevMirror worker: analysis ${old}: deleted.`);
      expect(await stored(old)).toEqual({ relations: 0, files: 0 });
      expect((await stored(again)).relations).toBe(result.links.relations.length);
      expect(await service.list(userId)).toHaveLength(3);
      const usage = await admin.query(
        "SELECT sum(units_consumed)::int AS used FROM usage_records WHERE user_id = $1",
        [userId],
      );
      expect(usage.rows).toEqual([{ used: 4 }]);
    });

    it.each(["cancelled", "failed", "taken over by another worker"])(
      "%s: the old result stays as it was",
      async (what) => {
        const old = await published(limited());
        const before = await stored(old);
        const run = await confirmed(userId, await started(old));

        if (what === "cancelled") {
          expect(await service.cancel(userId, run.runId)).toBe("requested");
          expect(await store.publish(run, result)).toBe(false);
          await store.fail(run, "INTERRUPTED");
        } else if (what === "failed") {
          const broken = { ...result, links: { ...result.links, relations: [{}] } };
          await expect(store.publish(run, broken as never)).rejects.toThrow();
          await store.fail(run, "SCANNER_FAILED");
        } else {
          await store.claim(run.runId);
          expect(await store.publish(run, result)).toBe(false);
        }

        expect(await stored(old)).toEqual(before);
        expect((await service.get(userId, old))!).toMatchObject({
          status: "COMPLETED",
          retryable: true,
        });
        expect(await store.deleteStep({ kind: "analysis", id: old })).toBe(false);
        expect(await stored(old)).toEqual(before);
      },
    );

    it("a submit for the latest commit is not answered with it, nor is a cancelled one", async () => {
      const old = await published(limited());
      const again = await started(old);
      expect(await service.submit(userId, "fake/repository")).toEqual({ kind: "busy" });
      await confirmed(userId, again);
      expect(await service.cancel(userId, again)).toBe("requested");
      expect(await service.again(userId, old)).toEqual({ kind: "busy" });
    });

    it.each([1, 2])(
      "asked once more while it is published (after statement %i): no second one",
      async (statement) => {
        const old = await published(limited());
        const run = await confirmed(userId, await started(old));
        let asked = 0;
        const hooked = {
          async connect() {
            const client = await api.connect();
            const query = async (sql: string, values?: unknown[]) => {
              const answer = await client.query(sql, values);
              // Between two statements, which see the database at different times.
              if (/^\s*(SELECT id|WITH)/.test(sql) && (asked += 1) === statement) {
                expect(await store.publish(run, result)).toBe(true);
              }
              return answer;
            };
            return { query, release: (error?: Error) => client.release(error) };
          },
        } as unknown as Pool;
        const answer = await createAnalysisService(hooked).again(userId, old);
        expect(asked).toBe(2);
        expect(answer).toEqual(
          statement === 1 ? { kind: "missing" } : { kind: "existing", id: run.runId },
        );
        expect(await service.list(userId)).toHaveLength(1);
      },
    );

    it("a run with nothing left to replace ends, and does not stay active", async () => {
      const old = await published(limited());
      const run = await confirmed(userId, await started(old));
      await admin.query("UPDATE analysis_runs SET superseded_at = now() WHERE id = $1", [old]);
      await expect(store.publish(run, result)).rejects.toMatchObject({ code: "INTERRUPTED" });
      expect((await stored(run.runId)).files).toBe(0);
    });

    it("does not end in another repository, and does not move the latest commit back", async () => {
      const old = await published(limited());
      const newest = "e".repeat(40);
      await published(result, userId, newest);
      const own = gitHubId;
      const again = await started(old);
      gitHubId = own + 1;
      await expect(confirmed(userId, again)).rejects.toMatchObject({ code: "REPOSITORY_MOVED" });
      const strange = await admin.query("SELECT 1 FROM repositories WHERE github_repo_id = $1", [
        gitHubId,
      ]);
      expect(strange.rowCount).toBe(0);
      gitHubId = own;
      const run = (await store.claim(again))!;
      await store.confirmRepository(
        run,
        { gitHubId, fullName: "Fake/Repository", defaultBranch: "next", commitSha: SHA },
        ENGINE_VERSION,
      );
      // The branch on which that commit was found, not today's default one.
      expect((await service.get(userId, again))!.branch).toBe("main");
      const repository = await admin.query(
        "SELECT last_commit_sha FROM repositories WHERE github_repo_id = $1",
        [own],
      );
      expect(repository.rows).toEqual([{ last_commit_sha: newest }]);
    });

    it("counts toward the daily 10, and nothing is deleted meanwhile", async () => {
      const old = await published(limited());
      const repositoryId = (await service.get(userId, old))!.repositoryId!;
      const again = await started(old);
      expect(await service.deleteRepository(userId, repositoryId)).toBe("active");
      await admin.query(
        `UPDATE analysis_runs SET status = 'CANCELLED', completed_at = now() WHERE id = $1`,
        [again],
      );
      await admin.query(
        `INSERT INTO usage_records (user_id, operation_type, units_consumed)
         SELECT $1, 'analysis', 1 FROM generate_series(1, 8)`,
        [userId],
      );
      expect((await service.again(userId, old)).kind).toBe("quota");
    });

    it("the database refuses to replace a run of another user", async () => {
      const theirs = await published(limited(), await newUser());
      await expect(
        api.query(
          "INSERT INTO analysis_runs (user_id, requested_name, replaces_run_id) VALUES ($1, 'a/b', $2)",
          [userId, theirs],
        ),
      ).rejects.toMatchObject({ code: "23503" });
    });
  });
});
