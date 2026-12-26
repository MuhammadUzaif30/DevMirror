// Every bound of linking one by one: each test fails when its bound is taken away.
import { describe, expect, it } from "vitest";
import { readConfigs } from "../src/scanner/configs.js";
import { SCAN_LIMITS } from "../src/scanner/limits.js";
import { Linker, linkDeadline } from "../src/scanner/link.js";
import { encodeLinks } from "../src/scanner/protocol.js";
import { type FileReferences, noReferences } from "../src/scanner/references.js";
import { MAX_LINK_BYTES } from "../src/scanner/relations.js";
import type { ScannedFile } from "../src/scanner/scan.js";
import { type Sources, graph, linkSources } from "./link-fixtures.js";

describe("the time to resolve", () => {
  /** One import, two parent classes, five calls, two routes of each framework. */
  const sources: Sources = {
    "package.json": '{ "dependencies": { "next": "15" } }\n',
    "app/route.ts": "export function GET() {}\nexport function POST() {}\n",
    "main.ts": `import { Router } from "express";
class Base {}
class One extends Base {}
class Two extends Base {}
function first() {}
function second() {}
first();
second();
const router = Router();
router.get("/a", first);
router.get("/b", second);
`,
  };

  it("whenever it runs out, each fact is either stored or counted", async () => {
    const left: Record<string, Set<number>> = {};
    let isOver = false;

    for (let asks = 0; !isOver; asks += 1) {
      let asked = 0;
      const { links } = await linkSources(sources, {}, () => (asked += 1) > asks);
      const lost = (reason: string) =>
        links.outcomes.reduce(
          (sum, outcome) => sum + ((outcome?.counts as Record<string, number>)?.[reason] ?? 0),
          0,
        );
      const stored = (type: string) =>
        links.relations.filter((relation) => relation.type === type).length;

      expect(stored("IMPORTS") + lost("import_timeout")).toBe(1);
      expect(stored("EXTENDS") + lost("heritage_timeout")).toBe(2);
      // `Router()` and the two `router.get()` are calls into Express as well, where
      // the two are one fact.
      const calls = links.relations
        .filter(({ type }) => type === "CALLS")
        .reduce((sum, relation) => sum + relation.count, 0);
      expect(calls + lost("call_timeout")).toBe(5);
      expect(links.routes.length + lost("route_timeout")).toBe(4);

      for (const reason of ["import", "heritage", "call", "route"]) {
        (left[reason] ??= new Set()).add(lost(`${reason}_timeout`));
      }

      isOver = asked <= asks;
    }

    // It is asked before every single one: each number of them can be left over.
    expect(
      Object.fromEntries(Object.entries(left).map(([k, set]) => [k, [...set].sort()])),
    ).toEqual({
      import: [0, 1],
      heritage: [0, 1, 2],
      call: [0, 2, 3, 4, 5],
      route: [0, 1, 2, 3, 4],
    });
  });

  it("is looked at before each mount and each package of the repository", async () => {
    const asks = async (more: Sources) => {
      let asked = 0;
      await linkSources(more, {}, () => {
        asked += 1;
        return false;
      });
      return asked;
    };
    const mounts = (count: number): Sources => ({
      "a.ts": `import { Router } from "express";\nconst a = Router();\nconst b = Router();\n${'a.use("/x", b);\n'.repeat(count)}`,
    });
    const members = (count: number): Sources =>
      Object.fromEntries(
        Array.from({ length: count }, (_, i) => [`p/${i}/package.json`, `{ "name": "n${i}" }`]),
      );
    expect((await asks(mounts(60))) - (await asks(mounts(10)))).toBe(50);
    expect((await asks(members(60))) - (await asks(members(10)))).toBe(50);
  });

  it("never lasts longer than the worker waits", () => {
    expect(linkDeadline(20_000, 30_000)).toBe(50_000);
    expect(linkDeadline(170_000, 30_000)).toBe(180_000);
  });
});

describe("what is kept in memory", () => {
  const configs = (count: number, exports: unknown) =>
    readConfigs(
      new Map(
        Array.from({ length: count }, (_, i) => [
          `p${i}/package.json`,
          Buffer.from(JSON.stringify({ name: `p${i}`, exports })),
        ]),
      ),
    );
  const kept = ({ packages }: ReturnType<typeof readConfigs>) =>
    [...packages.values()].reduce(
      (sum, { exports = [] }) =>
        sum + exports.reduce((all, { targets }) => all + 1 + targets.length, 0),
      0,
    );

  it("nothing of an `exports` that names no file", () => {
    const found = configs(1, Array(80_000).fill({}));
    expect(found.packages.get("p0")?.exports).toEqual([
      { prefix: ".", suffix: undefined, targets: [] },
    ]);
  });

  it("a bounded part of each `exports`, and of all configurations together", () => {
    const entries = (count: number, target: unknown) =>
      Object.fromEntries(Array.from({ length: count }, (_, i) => [`./e${i}`, target]));
    expect(kept(configs(1, entries(3_000, "./x.js")))).toBe(2_000);
    expect(kept(configs(1, { ".": Array(500).fill("./x.js") }))).toBeLessThan(100);
    // Lists of lists would multiply.
    expect(kept(configs(1, { ".": Array(60).fill(Array(60).fill("./x.js")) }))).toBeLessThan(100);
    expect(kept(configs(1, { ".": { a: { b: { c: { d: "./x.js" } } } } }))).toBe(2);
    expect(kept(configs(1, { ".": { a: { b: { c: { d: { e: { f: "./x.js" } } } } } } }))).toBe(1);
    const all = kept(configs(80, entries(1_000, "./x.js")));
    expect(all).toBeGreaterThan(90_000);
    expect(all).toBeLessThanOrEqual(100_000);
  });

  it("the same bound for dependencies and for `paths`", () => {
    const names = Object.fromEntries(Array.from({ length: 2_000 }, (_, i) => [`d${i}`, "1"]));
    const paths = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`p${i}`, ["./x"]]));
    const count = 600;
    const found = readConfigs(
      new Map(
        Array.from({ length: count }, (_, i): [string, Buffer][] => [
          [`p${i}/package.json`, Buffer.from(JSON.stringify({ name: "p", dependencies: names }))],
          [`p${i}/tsconfig.json`, Buffer.from(JSON.stringify({ compilerOptions: { paths } }))],
        ]).flat(),
      ),
    );
    const dependencies = [...found.packages.values()].map((json) => json.dependencies.size);
    expect(dependencies[0]).toBeGreaterThan(100);
    expect(dependencies.reduce((sum, size) => sum + size, 0)).toBeLessThanOrEqual(100_000);
    // Nothing is left for the others.
    expect(found.pathsFor("p0")?.patterns).toEqual([]);
  });

  const scanned = (path: string, size = 900_000): ScannedFile => ({
    path,
    language: null,
    sha256: "0".repeat(64),
    size,
    lines: 9_000,
    generated: false,
    parse: "parsed",
    symbols: [],
  });

  it("the references of all files together: the rest of the files is marked", () => {
    const linker = new Linker(SCAN_LIMITS);
    const large: FileReferences = {
      ...noReferences(),
      modules: Array.from({ length: 950 }, (_, i) => `./${"m".repeat(1_000)}${i}`),
    };
    for (let i = 0; i < 25; i += 1) linker.file(scanned(`f${i}.ts`), large);
    linker.file(scanned("last.ts"), noReferences());
    const statuses = linker.link(() => false).outcomes.map((outcome) => outcome?.status);
    const fitting = statuses.indexOf("limit_reached");
    expect(fitting).toBeGreaterThan(15);
    expect(statuses).toEqual([
      ...Array(fitting).fill("resolved"),
      ...Array(25 - fitting).fill("limit_reached"),
      // Small enough for what is left.
      "resolved",
    ]);
  });

  it("the answer: routes with long paths end at its bytes, not at their number", () => {
    const linker = new Linker(SCAN_LIMITS);
    const files = 35;
    const each = 1_500;

    for (let i = 0; i < files; i += 1) {
      linker.file(scanned(`f${i}.ts`), {
        ...noReferences(),
        routers: [{ name: "app", application: true }],
        routes: Array.from({ length: each }, (_, line) => ({
          router: 0,
          method: "GET" as const,
          path: `/${"p".repeat(245)}${line}`,
          from: null,
          handler: "unknown" as const,
          startLine: line + 1,
          endLine: line + 1,
        })),
      });
    }

    const links = linker.link(() => false);
    const bytes = [...encodeLinks(links)].reduce((sum, line) => sum + line.length, 0);
    expect(links.routes.length).toBeLessThan(files * each);
    expect(links.outcomes.at(-1)).toMatchObject({ status: "limit_reached" });
    expect(bytes).toBeGreaterThan(MAX_LINK_BYTES * 0.8);
    expect(bytes).toBeLessThan(MAX_LINK_BYTES * 1.1);
  });
});

describe("how far something is followed", () => {
  const router = (count: number) =>
    `import express, { Router } from "express";\nconst app = express();\n${Array.from({ length: count }, (_, i) => `const r${i} = Router();\n`).join("")}`;

  it("routers mounted on routers: a path is complete only if all of it is known", async () => {
    const nested = (count: number) =>
      graph({
        "a.ts": `${router(count)}app.use("/s", r0);\n${Array.from({ length: count - 1 }, (_, i) => `r${i}.use("/s", r${i + 1});\n`).join("")}r${count - 1}.get("/end", () => {});\n`,
      });
    const path = (route = "") => route.split(" ")[2];
    expect((await nested(10)).routes.map(path)).toEqual([`${"/s".repeat(10)}/end`]);
    expect((await nested(40)).routes.map(path)).toEqual([expect.stringMatching(/^…/)]);
  });

  it("a router mounted more than five times: five paths, none of them complete", async () => {
    const mounted = async (count: number) =>
      (
        await graph({
          "a.ts": `${router(1)}${Array.from({ length: count }, (_, i) => `app.use("/m${i}", r0);\n`).join("")}r0.get("/x", () => {});\n`,
        })
      ).routes.map((route) => route.split(" ")[2]);
    expect(await mounted(5)).toEqual(["/m0/x", "/m1/x", "/m2/x", "/m3/x", "/m4/x"]);
    expect(await mounted(6)).toEqual(["…/m0/x", "…/m1/x", "…/m2/x", "…/m3/x", "…/m4/x"]);
  });

  it("classes above classes", async () => {
    const found = async (count: number) =>
      (
        await graph({
          "a.ts": `class C0 { top() {} }\n${Array.from({ length: count }, (_, i) => `class C${i + 1} extends C${i} {}\n`).join("")}class Last extends C${count} { run() { super.top(); } }\n`,
        })
      ).edges.filter((edge) => edge.startsWith("CALLS")).length;
    // Counted as not found, never a guess, once it is too far.
    expect([await found(1), await found(30), await found(1_000)]).toEqual([1, 1, 0]);
  });
});
