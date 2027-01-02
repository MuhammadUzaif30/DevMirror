import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type OverviewFacts, presentOverview } from "../src/flows/present.js";
import { CodeStore, MAX_ALL_CODE_BYTES } from "../src/scanner/codestore.js";
import {
  FACT_LIMITS,
  FactCollector,
  MAX_ALL_FACT_BYTES,
  MAX_FACT_BYTES,
  fitFacts,
  rowsOf,
} from "../src/scanner/factcheck.js";
import type { FlowFact, FlowFacts, RouteFact } from "../src/scanner/facts.js";
import { SCAN_LIMITS } from "../src/scanner/limits.js";
import { MAX_FACT_LINE_BYTES, encodeFacts } from "../src/scanner/protocol.js";
import { traceCode } from "../src/scanner/tracing.js";
import { medislot } from "./flow-samples/medislot.js";
import { thumbify } from "./flow-samples/thumbify.js";
import { inputOf, traceApp } from "./flow-code.js";
import { linesOf } from "./flow-files.js";

function collect(facts: FlowFacts, lines = linesOf(facts)): FlowFacts | undefined {
  const collector = new FactCollector(lines);
  for (const { kind, row } of rowsOf(facts)) {
    if (!collector.add(kind, [JSON.parse(JSON.stringify(row))])) return undefined;
  }
  return collector.finish();
}

describe("what the worker accepts", () => {
  it.each([
    ["thumbify", thumbify],
    ["medislot", medislot],
  ])("all facts of %s, unchanged", (_name, make) => {
    const facts = make();
    expect(collect(facts)).toEqual(facts);
    expect(fitFacts(facts, linesOf(facts))).toEqual(facts);
  });

  const base = traceApp(
    `import axios from "axios";
export default function App() { return <button onClick={() => axios.post("/api/a", { name: 1 }).catch((e) => alert(e.response.data.message))}>x</button>; }`,
    `import express from "express";
import mongoose from "mongoose";
const Item = mongoose.model("Item", new mongoose.Schema({ name: String }));
const app = express();
app.post("/api/a", async (req, res) => { await Item.create(req.body); res.status(400).json({ message: "No." }); });
app.listen(1);`,
  );
  const lines = linesOf(base);
  type Change = (facts: FlowFacts) => void;
  const route = (facts: FlowFacts) => facts.routes[0] as RouteFact;
  const flow = (facts: FlowFacts) => facts.flows[0] as FlowFact;
  const KEY = "sk_" + "live_" + "a1B2c3D4e5F6g7H8";

  it("has something to change in the cases below", () => {
    expect(collect(base, lines)).toEqual(base);
    expect(route(base).endings[0]?.messages).toEqual(["No."]);
    expect(flow(base).targets[0]?.screens).toHaveLength(route(base).endings.length);
    expect(base.models).toHaveLength(1);
  });

  it.each<[string, Change]>([
    [
      "a message of 201 characters",
      (f) => (route(f).endings[0]!.messages = ["No ".repeat(66) + "Not"]),
    ],
    ["a message with a line break", (f) => (route(f).endings[0]!.messages = ["a\nb"])],
    ["a message with hidden characters", (f) => (route(f).endings[0]!.messages = ["a\u202eb"])],
    ["a message that is a key", (f) => (route(f).endings[0]!.messages = [`Use ${KEY}`])],
    [
      "a message with a password",
      (f) => (route(f).endings[0]!.messages = ["mongodb://root:hunter2@db/x"]),
    ],
    [
      "a text on the page that is a key",
      (f) => {
        flow(f).targets[0]!.screens[0]!.effects = [
          { kind: "message", text: KEY, names: [], certain: true, place: null },
        ];
      },
    ],
    [
      "a text for an effect that has none",
      (f) => {
        flow(f).targets[0]!.screens[0]!.effects = [
          { kind: "update", text: "Hello", names: [], certain: true, place: null },
        ];
      },
    ],
    ["a role that is no name", (f) => (route(f).lock.role = "s3cret pass: 99")],
    ["a role that is a key", (f) => (route(f).lock.role = KEY)],
    ["a path with a key in it", (f) => (route(f).path = `/hook/${KEY}`)],
    ["a path that is too long", (f) => (route(f).path = "/" + "a".repeat(FACT_LIMITS.path))],
    ["a name with a control character", (f) => (flow(f).name = "a\u0000")],
    ["a name that is no text", (f) => (flow(f).name = 7 as unknown as string)],
    ["a field that is no name", (f) => (flow(f).fields = [""])],
    ["a file that was not scanned", (f) => (route(f).place = ["../etc/passwd", 1, 1])],
    ["a line after the end of the file", (f) => (route(f).place = [route(f).place[0], 1, 9_999])],
    ["lines in the wrong order", (f) => (route(f).place = [route(f).place[0], 3, 2])],
    ["a field that nobody knows", (f) => Object.assign(route(f), { source: "const a = 1" })],
    ["a field that is missing", (f) => delete (route(f) as Partial<RouteFact>).lock],
    ["a status that does not exist", (f) => (route(f).endings[0]!.status = 1_000)],
    ["a step that does not exist", (f) => (route(f).endings[0]!.steps = [99])],
    ["a kind of step that nobody knows", (f) => (route(f).steps[0]!.kind = "shell" as "check")],
    ["a route that does not exist", (f) => (flow(f).targets[0]!.route = "r000000000000")],
    ["a page that does not exist", (f) => (flow(f).starts[0]!.page = "p000000000000")],
    ["too few screens", (f) => (flow(f).targets[0]!.screens = [])],
    ["an app that does not exist", (f) => (flow(f).app = "a000000000000")],
    ["the same route twice", (f) => f.routes.push(structuredClone(route(f)))],
    ["the same role twice", (f) => f.roles.push(structuredClone(f.roles[0]!))],
    ["a role for a file that was not scanned", (f) => (f.roles[0]!.path = "nowhere.js")],
    [
      "a use of a file that was not scanned",
      (f) => (f.uses = [{ from: ["x.js", ""], to: ["y.js", ""] }]),
    ],
    [
      "a form on a page that does not exist",
      (f) => (f.forms = [{ page: "p000000000000", name: "Contact", place: route(f).place }]),
    ],
    ["a folder that does not exist", (f) => (f.project.apps[0]!.folder = "../..")],
    ["a total below what there is", (f) => (f.totals.routes = 0)],
    ["a model without a name", (f) => (f.models[0]!.name = "")],
    [
      "too many steps",
      (f) => {
        route(f).steps = Array(FACT_LIMITS.steps + 1).fill(route(f).steps[0]);
      },
    ],
  ])("refuses %s", (_name, change) => {
    const facts = structuredClone(base);
    change(facts);
    expect(collect(facts, lines)).toBeUndefined();
    // The tracer leaves the same thing out, and the rest is still accepted.
    const fitted = fitFacts(facts, lines);
    expect(collect(fitted, lines)).toBeDefined();
  });

  it("keeps a request whose other pages make it too long, and says that they were not followed", () => {
    const facts = structuredClone(base);
    const [target] = flow(facts).targets;
    const effect = { ...target!.screens[0]!.effects[0]!, text: "No ".repeat(60) };
    const screens = target!.screens.map(() => ({ effects: Array(8).fill(effect), gap: null }));
    const way = { starts: [0], screens, offline: { effects: [], gap: null } };
    target!.others = Array(FACT_LIMITS.starts).fill(way);
    expect(Buffer.byteLength(JSON.stringify(flow(facts)))).toBeGreaterThan(MAX_FACT_BYTES);

    const fitted = fitFacts(facts, lines);
    expect(collect(fitted, lines)).toEqual(fitted);
    const [kept] = flow(fitted).targets;
    expect(kept?.screens).toEqual(target?.screens);
    expect(kept?.others[0]).toEqual({
      starts: [0],
      screens: [],
      offline: { effects: [], gap: "limit_reached" },
    });
  });

  it("refuses other pages that do not fit to the answers", () => {
    const facts = structuredClone(base);
    const [target] = flow(facts).targets;
    const screens = [...target!.screens, target!.screens[0]!];
    target!.others = [{ starts: [0], screens, offline: target!.offline }];
    expect(collect(facts, lines)).toBeUndefined();
  });

  it("accepts a message of 200 characters", () => {
    const facts = structuredClone(base);
    route(facts).endings[0]!.messages = ["No ".repeat(66) + "No"];
    expect(collect(facts, lines)).toEqual(facts);
  });

  it("stops at the size of all facts together", () => {
    const collector = new FactCollector(lines);
    expect(collector.add("project", [base.project])).toBe(true);
    const large = structuredClone(route(base));
    const names = Array.from({ length: 30 }, (_, at) =>
      `${String(at).padStart(3, "0")}-`.repeat(24),
    );
    large.steps = Array.from({ length: 40 }, () => ({ ...large.steps[0]!, fields: names }));
    const size = JSON.stringify(large).length;
    expect(size).toBeLessThan(MAX_FACT_BYTES);
    let accepted = 0;
    const next = () => ({ ...large, key: `r${accepted.toString(16).padStart(12, "0")}` });
    while (accepted < 1_000 && collector.add("routes", [next()])) accepted += 1;
    expect(accepted).toBe(Math.floor((MAX_ALL_FACT_BYTES - 1_000) / size));
  });

  it("refuses kinds out of order, repeated or unknown, and an answer without an end", () => {
    const rows = [...rowsOf(base)];
    const add = (...kinds: [unknown, unknown][]) => {
      const collector = new FactCollector(lines);
      return kinds.map(([kind, row]) => collector.add(kind, [row])).at(-1);
    };
    const project = rows[0]!.row;
    const end = rows.at(-1)!.row;
    expect(add(["project", project])).toBe(true);
    expect(add(["project", project], ["project", project])).toBe(false);
    expect(add(["pages", base.pages[0]])).toBe(false);
    expect(add(["project", project], ["roles", base.roles[0]], ["pages", base.pages[0]])).toBe(
      false,
    );
    expect(add(["project", project], ["secrets", {}])).toBe(false);
    expect(add(["project", project], ["__proto__", {}])).toBe(false);
    expect(add(["project", project], ["end", end], ["end", end])).toBe(false);
    expect(new FactCollector(lines).finish()).toBeUndefined();
  });
});

describe("what the tracer shortens", () => {
  const facts = medislot();
  const lines = linesOf(facts);

  it("drops what is above a limit and says so", () => {
    const route = facts.routes.find(({ steps }) => steps.length > 3) as RouteFact;
    const long = { ...route, steps: Array(500).fill(route.steps[0]) as RouteFact["steps"] };
    const fitted = fitFacts(
      { ...facts, routes: facts.routes.map((one) => (one === route ? long : one)) },
      lines,
    );
    expect(fitted.project.state).toBe("partial");
    expect(fitted.project.reasons).toEqual([{ code: "limit_reached", detail: "code" }]);
    expect(fitted.routes).toHaveLength(facts.routes.length);
    expect(collect(fitted, lines)).toBeDefined();
  });

  it("leaves out one fact that is too long, not the whole answer", () => {
    const flow = facts.flows[0] as FlowFact;
    const start = flow.starts[0] as FlowFact["starts"][number];
    const step = {
      ...start.steps[0]!,
      fields: Array.from({ length: 60 }, (_, at) => `${at}`.repeat(30)),
    };
    const huge = { ...flow, starts: Array(60).fill({ ...start, steps: Array(100).fill(step) }) };
    expect(JSON.stringify(huge).length).toBeGreaterThan(MAX_FACT_BYTES);
    const fitted = fitFacts({ ...facts, flows: [huge, ...facts.flows.slice(1)] }, lines);
    expect(fitted.flows).toHaveLength(facts.flows.length - 1);
    expect(fitted.totals.flows).toBe(facts.totals.flows);
    expect(fitted.project.reasons).toEqual([{ code: "limit_reached", detail: "flows" }]);
  });

  it("writes lines that the worker reads", () => {
    const all = [...encodeFacts(facts)];
    expect(Math.max(...all.map((line) => Buffer.byteLength(line)))).toBeLessThan(
      MAX_FACT_LINE_BYTES,
    );
    const collector = new FactCollector(lines);
    for (const line of all) {
      const { t, kind, rows } = JSON.parse(line);
      expect([t, collector.add(kind, rows)]).toEqual(["facts", true]);
    }
    expect(collector.finish()).toEqual(facts);
  });
});

describe("the tracer process", { timeout: 60_000 }, () => {
  const folder = mkdtempSync(join(tmpdir(), "devmirror-tracer-"));
  afterAll(() => rmSync(folder, { recursive: true }));

  const SOURCES = {
    "package.json": JSON.stringify({ dependencies: { express: "5" } }),
    "index.js": `import express from "express";
const app = express();
app.get("/api/a", (req, res) => res.json({}));
app.listen(1);`,
  };
  function stored(sources: Record<string, string>): CodeStore {
    const store = new CodeStore(SCAN_LIMITS);
    const input = inputOf(sources);
    for (const [path, source] of Object.entries(sources)) {
      store.contents(path, Buffer.from(source));
      const code = input.code(path);
      store.file(
        path,
        source.split("\n").length,
        code ? Buffer.from(JSON.stringify(code)) : undefined,
      );
    }
    return store;
  }
  const program = (code: string) => {
    const path = join(folder, `${Math.random()}.mjs`);
    writeFileSync(path, code);
    return path;
  };
  const TSX = ["--import", "tsx"];
  const UNFINISHED = [{ code: "limit_reached", detail: "trace" }];

  it("traces what was kept", async () => {
    const facts = await traceCode(stored(SOURCES), { maxMs: 30_000, execArgv: TSX });
    expect(facts.routes.map(({ method, path }) => `${method} ${path}`)).toEqual(["GET /api/a"]);
    expect(facts.project.state).toBe("ready");
  });

  it.each([
    ["dies", "process.exit(1)"],
    ["says nothing", "setInterval(() => {}, 1000)"],
    ["says something else", `process.stdout.write("hello\\n"); setInterval(() => {}, 1000)`],
    [
      "sends facts about files that do not exist",
      `process.stdout.write(JSON.stringify([["project", [{ state: "ready", reasons: [], evidence: [{ technology: "x", place: ["/etc/passwd", 1, 1] }], apps: [] }]], ["end", [{ untraced: 0, totals: { pages: 0, routes: 0, models: 0, flows: 0, roles: 0 } }]]]) + "\\n"); setInterval(() => {}, 1000)`,
    ],
    [
      "sends too much",
      `const big = "x".repeat(1e6); setInterval(() => { for (let at = 0; at < 20; at += 1) process.stdout.write(big); }, 1)`,
    ],
  ])("the scan goes on if it %s", async (_name, code) => {
    const facts = await traceCode(stored(SOURCES), { maxMs: 1, path: program(code), execArgv: [] });
    expect(facts.project.reasons).toEqual(UNFINISHED);
    expect(facts.routes).toEqual([]);
  });

  it("has too little memory", async () => {
    const large = { ...SOURCES, "a.js": `const a = [${"[1],".repeat(200_000)}];` };
    const trace = (heapMb?: number) =>
      traceCode(stored(large), { maxMs: 20_000, execArgv: TSX, ...(heapMb && { heapMb }) });
    expect((await trace(30)).project.reasons).toEqual(UNFINISHED);
    // With the usual memory the same repository is no problem.
    expect((await trace()).routes).toHaveLength(1);
  });

  it.each([["timed_out"], ["not_parsed"]] as const)(
    "never says that there is nothing if there was no time to read the files: %s",
    async (parse) => {
      const store = stored({ "package.json": `{"dependencies":{"express":"5","react":"19"}}` });
      for (const path of ["server.js", "src/App.jsx"]) store.file(path, 3, undefined, parse);
      const facts = await traceCode(store, { maxMs: 20_000, execArgv: TSX });
      expect(facts.project).toMatchObject({
        state: "partial",
        reasons: [{ code: "limit_reached", detail: "time" }],
      });
      const shown = JSON.stringify(
        presentOverview({ analysisId: "1", commitSha: "2" }, facts as OverviewFacts, (one) => one),
      );
      expect(shown).toContain("The time for tracing flows was over");
      expect(shown).not.toContain("found no React pages");
    },
  );

  it("shows what was read if there was no time for one file", async () => {
    const store = stored(SOURCES);
    store.file("slow.js", 3, undefined, "timed_out");
    const facts = await traceCode(store, { maxMs: 20_000, execArgv: TSX });
    expect(facts.routes).toHaveLength(1);
    expect(facts.project.reasons).toContainEqual({ code: "limit_reached", detail: "time" });
  });

  it("is complete if a file is only too deep or was generated", async () => {
    const store = stored(SOURCES);
    store.file("deep.js", 3, undefined, "too_complex");
    store.file("bundle.js", 3, undefined, "skipped");
    const facts = await traceCode(store, { maxMs: 20_000, execArgv: TSX });
    expect(facts.project.reasons).toEqual([]);
  });

  it("tells what it has when its time is over", async () => {
    const loop = `import express from "express";
const app = express();
${Array.from({ length: 400 }, (_, at) => `app.get("/api/${at}", (req, res) => { for (const a of req.body.a) for (const b of a) for (const c of b) if (c) res.json({ c }); });`).join("\n")}
app.listen(1);`;
    const started = performance.now();
    const facts = await traceCode(stored({ ...SOURCES, "index.js": loop }), {
      maxMs: 60,
      execArgv: TSX,
    });
    expect(performance.now() - started).toBeLessThan(6_000);
    expect(facts.project.reasons).toContainEqual({ code: "limit_reached", detail: "code" });
  });

  it("keeps code up to a limit for the whole repository", () => {
    const store = new CodeStore(SCAN_LIMITS);
    const half = Buffer.alloc(MAX_ALL_CODE_BYTES / 2 + 1);
    store.file("a.js", 1, half);
    store.file("b.js", 1, half);
    store.file("c.md", 1, undefined);
    expect([[...store.code.keys()], store.sources, store.isCut]).toEqual([
      ["a.js"],
      ["a.js", "b.js"],
      true,
    ]);
  });
});

describe("hostile code", { timeout: 60_000 }, () => {
  let slowest = 0;
  const trace = (web: string, api?: string) => {
    const started = performance.now();
    const facts = traceApp(web, api);
    slowest = Math.max(slowest, performance.now() - started);
    return facts;
  };
  beforeAll(() => {
    slowest = 0;
  });

  it.each([
    ["a component that shows itself", "export default function App() { return <App />; }"],
    [
      "components that show each other",
      "const A = () => <B />; const B = () => <><A /><A /></>; export default A;",
    ],
    ["a loop without an end", "export default function App() { while (true) {} return <p />; }"],
    [
      "a function that calls itself twice",
      "const f = (n) => f(n + 1) + f(n + 2); export default function App() { f(0); return <p />; }",
    ],
    [
      "lists of lists",
      "export default function App() { let a = [1]; for (let i = 0; i < 60; i += 1) a = [a, a, ...a]; return <p>{a}</p>; }",
    ],
    [
      "a text that doubles",
      `export default function App() { let a = "x"; for (let i = 0; i < 60; i += 1) a = a + a; return <button onClick={() => fetch(a)}>x</button>; }`,
    ],
    [
      "names of the language itself",
      `const __proto__ = { toString: 1 }; export default function App() { const a = {}; a["__proto__"] = 1; a.constructor.prototype.x = 1; return <p>{a.hasOwnProperty}</p>; }`,
    ],
    [
      "effects that change what they depend on",
      `import { useEffect, useState } from "react"; export default function App() { const [a, set] = useState(0); useEffect(() => set(a + 1), [a]); return <p>{a}</p>; }`,
    ],
  ])("ends with %s", (_name, code) => {
    expect(trace(code).project.apps).toHaveLength(1);
    expect(Object.hasOwn(Object.prototype, "x")).toBe(false);
  });

  it("ends with many branches on the way to an answer", () => {
    const many = Array.from({ length: 40 }, (_, at) => `if (req.body.a${at}) x += ${at};`).join(
      "\n",
    );
    const facts = trace(
      "export default function App() { return <p />; }",
      `import express from "express"; const app = express();
app.post("/a", (req, res) => { let x = 0; ${many} res.json({ x }); }); app.listen(1);`,
    );
    expect(facts.routes[0]?.endings.map(({ status }) => status)).toContain(200);
  });

  it("took no more than some seconds for any of them", () => {
    expect(slowest).toBeLessThan(15_000);
  });
});
