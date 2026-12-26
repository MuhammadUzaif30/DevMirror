// The worker does not believe the scanner: what LinkCollector must refuse.
import { describe, expect, it } from "vitest";
import { SCAN_LIMITS } from "../src/scanner/limits.js";
import {
  MAX_RESULT_BYTES,
  MAX_RESULT_LINE_BYTES,
  MAX_SYMBOL_BYTES,
  encodeLinks,
} from "../src/scanner/protocol.js";
import { OUTCOMES } from "../src/scanner/references.js";
import {
  LINK_KINDS,
  type LinkKind,
  LinkCollector,
  MAX_LINK_BYTES,
  RELATION_BYTES,
  type RelationFact,
  ROUTE_BYTES,
  encodeRelation,
  encodeRoute,
} from "../src/scanner/relations.js";
import type { ScannedFile } from "../src/scanner/scan.js";
import type { ParseStatus } from "../src/scanner/symbols.js";

const scanned = (
  path: string,
  symbols: number,
  parse: ParseStatus | null = "parsed",
): ScannedFile => ({
  path,
  language: null,
  sha256: "0".repeat(64),
  size: 100,
  lines: path === "short.ts" ? 2 : 10,
  generated: false,
  parse,
  symbols: Array.from({ length: symbols }, (_, index) => ({
    kind: "function",
    name: `f${index}`,
    qualifiedName: `f${index}`,
    startLine: 1,
    endLine: 1,
    parent: null,
    exported: false,
  })),
});
/** Positions 0 to 3; the last two have no references. */
const FILES = [
  scanned("a.ts", 7),
  scanned("short.ts", 1),
  scanned("readme.md", 0, null),
  scanned("slow.ts", 0, "timed_out"),
];

const call: RelationFact = {
  type: "CALLS",
  file: 0,
  symbol: 1,
  target: { kind: "symbol", index: 1, symbol: 0 },
  method: "imported",
  confidence: "detected",
  group: null,
  typeOnly: false,
  startLine: 3,
  endLine: 9,
  count: 2,
};
const load: RelationFact = {
  ...call,
  type: "IMPORTS",
  symbol: null,
  target: { kind: "file", index: 2, symbol: null },
  method: "relative",
};
const handles: RelationFact = {
  ...call,
  type: "HANDLES",
  target: { kind: "route", index: 0, symbol: null },
  method: "express_route",
  startLine: 2,
  endLine: 2,
  count: 1,
};
const candidate = (symbol: number, group = 0): RelationFact => ({
  ...call,
  confidence: "uncertain",
  group,
  target: { kind: "symbol", index: 0, symbol },
});
/** In short.ts, which has two lines. */
const route = {
  framework: "express",
  method: "GET",
  path: "/x",
  complete: true,
  file: 1,
  startLine: 1,
  endLine: 2,
} as const;
const OUTCOME_ROWS = [
  [0, 0, {}],
  [1, 1, { call_limit: 3 }],
];

/** The first kind that is refused, or "finish", or undefined if all is well. */
function refused(
  {
    packages = ["left"],
    routes = [encodeRoute(route)],
    relations = [encodeRelation(call), encodeRelation(load), encodeRelation(handles)],
    outcomes = OUTCOME_ROWS,
  }: Partial<Record<LinkKind, unknown>> = {},
  limits = {},
  more = {},
): LinkKind | "finish" | undefined {
  const collector = new LinkCollector(FILES, { ...SCAN_LIMITS, ...limits });
  const all: Record<LinkKind, unknown> = { packages, routes, relations, outcomes };
  const count = (rows: unknown) => (rows as unknown[]).length;

  for (const kind of LINK_KINDS) {
    if (count(all[kind]) !== 0 && !collector.add(kind, all[kind])) return kind;
  }

  return collector.finish({
    packages: count(packages),
    routes: count(routes),
    relations: count(relations),
    ...more,
  })
    ? undefined
    : "finish";
}
const refusedRelations = (...relations: RelationFact[]) =>
  refused({ relations: relations.map(encodeRelation) });

describe("links from an untrusted scanner", () => {
  it("accepts exact ones", () => {
    expect(refused()).toBeUndefined();
    expect(
      refusedRelations(candidate(0), candidate(1), candidate(2, 1), candidate(3, 1)),
    ).toBeUndefined();
    expect(refused({ packages: [], routes: [], relations: [] })).toBeUndefined();
  });

  it.each<[string, Partial<RelationFact>]>([
    ["a file that does not exist", { file: 4 }],
    ["a negative file", { file: -1 }],
    ["a file that is no code", { file: 2, symbol: null }],
    ["a file that was not parsed", { file: 3, symbol: null }],
    ["a symbol that does not exist", { symbol: 7 }],
    ["a fractional symbol", { symbol: 0.5 }],
    ["a target file that does not exist", { target: { kind: "symbol", index: 4, symbol: 0 } }],
    ["a target symbol that does not exist", { target: { kind: "symbol", index: 1, symbol: 1 } }],
    ["a symbol target without a symbol", { target: { kind: "symbol", index: 1, symbol: null } }],
    ["a file target with a symbol", { target: { kind: "file", index: 1, symbol: 0 } }],
    ["a target file outside", { target: { kind: "file", index: 4, symbol: null } }],
    [
      "a package that does not exist",
      { method: "package", target: { kind: "package", index: 1, symbol: null } },
    ],
    ["a call to a route", { target: { kind: "route", index: 0, symbol: null } }],
    ["a package found like a file", { target: { kind: "package", index: 0, symbol: null } }],
    ["a file found like a package", { method: "package" }],
    ["a call found like an import", { method: "relative" }],
    ["a rule that claims to be certain", { method: "instance" }],
    ["a call only for types", { typeOnly: true }],
    ["line 0", { startLine: 0 }],
    ["an end before the start", { startLine: 4, endLine: 3 }],
    ["a line after the file", { endLine: 11 }],
    ["no occurrence", { count: 0 }],
    ["more occurrences than bytes", { count: 101 }],
    ["a group without a choice", { group: 0 }],
    ["uncertain without a group", { confidence: "uncertain" }],
    ["an unknown type", { type: "READS" as never }],
    ["an unknown method", { method: "magic" as never }],
    ["an unknown confidence", { confidence: "certain" as never }],
    ["a class relation of the file", { type: "EXTENDS", symbol: null }],
    [
      "a class that extends a file",
      { type: "EXTENDS", target: { kind: "file", index: 1, symbol: null } },
    ],
  ])("refuses %s", (_name, change) => {
    expect(refusedRelations({ ...call, ...change })).toBe("relations");
  });

  it.each<[string, RelationFact[]]>([
    ["an import by a symbol", [{ ...load, symbol: 1 }]],
    ["an import of a symbol", [{ ...load, target: { kind: "symbol", index: 1, symbol: 0 } }]],
    ["the same relation twice", [call, { ...call, startLine: 1, count: 1 }]],
    ["a route that does not exist", [{ ...handles, target: { ...handles.target, index: 1 } }]],
    // Line 3 exists in the handler's file, but not in the route's.
    ["a route's line after its file", [{ ...handles, endLine: 3 }]],
    ["a route handled by a rule of names", [{ ...handles, method: "imported" }]],
    ["a group of one", [candidate(0), call]],
    ["a group of six", [0, 1, 2, 3, 4, 5].map((symbol) => candidate(symbol))],
    ["the same candidate twice", [candidate(0), candidate(0)]],
    [
      "the same candidate found in two ways",
      [candidate(0), { ...candidate(0), method: "reexport" }],
    ],
    ["candidates of different calls", [candidate(0), { ...candidate(1), symbol: 2 }]],
    ["candidates with different lines", [candidate(0), { ...candidate(1), endLine: 8 }]],
    ["candidates that occur differently often", [candidate(0), { ...candidate(1), count: 1 }]],
    ["a group that starts at 1", [candidate(0, 1), candidate(1, 1)]],
    ["a group that comes back", [candidate(0), candidate(1), call, candidate(2)]],
  ])("refuses %s", (_name, relations) => {
    expect(refusedRelations(...relations)).toBe("relations");
  });

  it("refuses a group of one at the very end", () => {
    expect(refusedRelations(call, candidate(0))).toBe("finish");
  });

  it.each<[string, Partial<Record<LinkKind, unknown>>, string]>([
    ["a package name with a path", { packages: ["left/deep"] }, "packages"],
    ["a package name with a line break", { packages: ["left\n"] }, "packages"],
    ["a package name that is too long", { packages: ["a".repeat(215)] }, "packages"],
    ["an unknown built-in", { packages: ["node:secret"] }, "packages"],
    ["a package twice", { packages: ["left", "left"] }, "packages"],
    ["a package that is no text", { packages: [5] }, "packages"],
    ["a route with a line break", { routes: [encodeRoute({ ...route, path: "/a\nb" })] }, "routes"],
    [
      "a route that is too long",
      { routes: [encodeRoute({ ...route, path: "/".repeat(257) })] },
      "routes",
    ],
    ["a route outside its file", { routes: [encodeRoute({ ...route, endLine: 3 })] }, "routes"],
    ["a route in a file without code", { routes: [encodeRoute({ ...route, file: 2 })] }, "routes"],
    [
      "an unknown framework",
      { routes: [encodeRoute({ ...route, framework: "x" as never })] },
      "routes",
    ],
    [
      "an unknown route method",
      { routes: [encodeRoute({ ...route, method: "TRACE" as never })] },
      "routes",
    ],
    ["a route with source text", { routes: [[...encodeRoute(route), "text"]] }, "routes"],
    [
      "a relation with source text",
      { relations: [[...encodeRelation(call), "text"]] },
      "relations",
    ],
    ["a relation that is no list", { relations: [{ length: 13 }] }, "relations"],
    ["a true instead of a 1", { relations: [encodeRelation(call).with(9, true)] }, "relations"],
    ["an outcome of a file without code", { outcomes: [...OUTCOME_ROWS, [2, 0, {}]] }, "outcomes"],
    ["an outcome twice", { outcomes: [...OUTCOME_ROWS, [0, 0, {}]] }, "outcomes"],
    ["an unknown outcome", { outcomes: [[0, 3, {}]] }, "outcomes"],
    ["an unknown reason", { outcomes: [[0, 0, { "my code": 1 }]] }, "outcomes"],
    ["a reason that never occurs", { outcomes: [[0, 0, { call_limit: 0 }]] }, "outcomes"],
    ["a reason more often than bytes", { outcomes: [[0, 0, { call_limit: 101 }]] }, "outcomes"],
    ["a missing outcome", { outcomes: [OUTCOME_ROWS[0]] }, "finish"],
  ])("refuses %s", (_name, links, where) => {
    expect(refused(links)).toBe(where);
  });

  it("counts against the limits again", () => {
    // Two relations and no route in the first file, one route in the second.
    const two = { relations: [encodeRelation(call), encodeRelation(load)] };
    expect(refused(two, { maxRelationsPerFile: 2 })).toBeUndefined();
    expect(refused(two, { maxRelationsPerFile: 1 })).toBe("relations");
    expect(refused(two, { maxRelations: 3 })).toBeUndefined();
    expect(refused(two, { maxRelations: 2 })).toBe("relations");
    expect(refused({ packages: ["a", "b", "c"], ...two }, { maxRelations: 2 })).toBe("packages");
  });

  it.each(["packages", "routes", "relations"])("compares the total of %s", (name) => {
    expect(refused({}, {}, { [name]: 9 })).toBe("finish");
  });

  it("refuses kinds out of order, empty and unknown ones", () => {
    const collector = new LinkCollector(FILES, SCAN_LIMITS);
    expect(collector.add("routes", [encodeRoute(route)])).toBe(true);
    expect(collector.add("packages", ["left"])).toBe(false);
    expect(collector.add("relations", [])).toBe(false);
    expect(collector.add("secrets", [1])).toBe(false);
    expect(collector.add("relations", "text")).toBe(false);
  });
});

describe("the size of the answer", () => {
  it("the largest rows fit their allowance, and everything together the answer", () => {
    const { maxFiles, maxFileBytes, maxSymbolsPerFile, maxRelations } = SCAN_LIMITS;
    const largest = encodeRelation({
      ...call,
      method: "builtin",
      file: maxFiles - 1,
      symbol: maxSymbolsPerFile - 1,
      target: { kind: "symbol", index: maxFiles - 1, symbol: maxSymbolsPerFile - 1 },
      group: maxRelations - 1,
      startLine: maxFileBytes,
      endLine: maxFileBytes,
      count: maxFileBytes,
    });
    // One more for the comma.
    expect(JSON.stringify(largest).length + 1).toBeLessThanOrEqual(RELATION_BYTES);
    const longest = { ...route, method: "OPTIONS" as const, complete: false, file: maxFiles - 1 };
    const row = encodeRoute({
      ...longest,
      startLine: maxFileBytes,
      endLine: maxFileBytes,
      path: "",
    });
    expect(JSON.stringify(row).length + 1).toBeLessThanOrEqual(ROUTE_BYTES);

    const outcome = JSON.stringify([
      maxFiles - 1,
      1,
      Object.fromEntries(OUTCOMES.map((reason) => [reason, maxFileBytes])),
    ]);
    // One line for each file, with every character of its path escaped.
    const file = 2 * SCAN_LIMITS.maxPathBytes + 250;
    expect(MAX_SYMBOL_BYTES + MAX_LINK_BYTES + maxFiles * (file + outcome.length + 1)).toBeLessThan(
      MAX_RESULT_BYTES,
    );
    expect(maxRelations * RELATION_BYTES).toBeLessThan(MAX_LINK_BYTES);
  });

  it("lines stay below the longest line the worker reads", () => {
    const lines = [
      ...encodeLinks({
        packages: [],
        routes: Array(500).fill({ ...route, path: '"'.repeat(256) }),
        relations: Array(5_000).fill(call),
        outcomes: [],
      }),
    ];
    expect(lines.length).toBeGreaterThan(10);
    expect(Math.max(...lines.map((line) => Buffer.byteLength(line)))).toBeLessThan(
      MAX_RESULT_LINE_BYTES,
    );
  });
});
