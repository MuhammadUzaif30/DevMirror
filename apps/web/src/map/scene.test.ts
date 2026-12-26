import type { AnalysisSymbol, GraphEdge } from "@devmirror/shared";
import { describe, expect, it } from "vitest";
import { arrange, curvesOf, makeRoom } from "./arrange";
import { byFolder, pickHues } from "./hues";
import { MAX_DRAWN_ARROWS, MAX_DRAWN_NODES } from "./layout";
import { EVERYTHING, type Filter, type MapNode, toNodes } from "./model";
import { reachOf } from "./reach";
import { ringParts } from "./ring-parts";
import {
  HERE,
  type Scene,
  aroundScene,
  directLines,
  endsOf,
  endsText,
  folderScene,
  linesOf,
} from "./scene";
import { search } from "./search";
import { distance, isWithin, pointOn } from "./shape";
import { contentText } from "./words";
import { edge, file, fileId, folder, graph, outsideLink } from "./test-data";

const only = (change: Partial<Filter>): Filter => ({ ...EVERYTHING, ...change });

/** lib uses itself, the tests use lib, and everything goes through index.js. */
const files = [
  "index.js",
  "lib/a.js",
  "lib/b.js",
  "lib/c.js",
  "test/a.js",
  "test/b.js",
  "docs/x.md",
];
const at = (path: string) => files.indexOf(path);
const links: GraphEdge[] = [
  edge(at("index.js"), at("lib/a.js"), "IMPORTS", { detected: 1 }),
  edge(at("lib/a.js"), at("lib/b.js"), "IMPORTS", { detected: 1 }),
  edge(at("lib/a.js"), at("lib/b.js"), "CALLS", { inferred: 2 }),
  edge(at("test/a.js"), at("index.js"), "IMPORTS", { detected: 1 }),
  edge(at("test/b.js"), at("index.js"), "IMPORTS", { detected: 1 }),
];
const whole = graph({ level: "file", nodes: files.map((path, n) => file(path, n)), edges: links });
const top = graph({
  nodes: [folder("docs"), folder("lib", 3), folder("test", 2), file("index.js", 0)],
  edges: [edge(3, 1, "IMPORTS", { detected: 1 }), edge(2, 3, "IMPORTS", { detected: 2 })],
});
const sceneOf = (one = top, insides = [whole]) =>
  folderScene({ graph: one, insides, top: "", hues: pickHues(toNodes(top)), keep: [] });
const said = (lines: readonly { source: string; target: string; count: number }[]) =>
  lines.map(({ source, target, count }) => `${source} -> ${target}: ${count}`).sort();

describe("what is on the map", () => {
  it("shows the files of connected folders in them, and draws what the list says", () => {
    const scene = sceneOf();
    expect(scene.lands.map(({ name }) => name).sort()).toEqual(["lib", "test"]);
    expect(scene.boxes.get("lib/a.js")?.home).toBe("lib");
    expect(scene.boxes.get("docs")?.shape).toBe("circle");
    expect(scene.hub).toBe("index.js");
    const { lines, ...leftOut } = linesOf(scene, EVERYTHING);
    // One line for test -> index.js in the list: a thread from each file here.
    expect(said(lines)).toEqual([
      "index.js -> lib/a.js: 1",
      "lib/a.js -> lib/b.js: 3",
      "test/a.js -> index.js: 1",
      "test/b.js -> index.js: 1",
    ]);
    expect(leftOut).toEqual({ leftOut: 0, insideLeftOut: 0, outsideLeftOut: 0 });
  });

  it("filters each line, and keeps the lowest confidence", () => {
    const scene = sceneOf();
    const inside = (filter: Filter) =>
      linesOf(scene, filter).lines.find(({ source }) => source === "lib/a.js");
    expect(inside(EVERYTHING)?.confidence).toBe("inferred");
    expect(inside(only({ confidences: new Set(["detected"] as const) }))).toMatchObject({
      count: 1,
      confidence: "detected",
    });
    expect(linesOf(scene, only({ kinds: new Set() })).lines).toEqual([]);
  });

  it("does without the insides of folders, if they could not be loaded", () => {
    expect(said(linesOf(sceneOf(top, []), EVERYTHING).lines)).toEqual([
      "index.js -> lib: 1",
      "test -> index.js: 2",
    ]);
  });

  it("draws one line, not threads, if the parts are not all of it", () => {
    const more = { ...top, edges: [edge(2, 3, "IMPORTS", { detected: 9 })] };
    expect(said(linesOf(sceneOf(more), EVERYTHING).lines)).toContain("test -> index.js: 9");
  });

  it("shows what a folder is connected with outside of it, by its ID if that is all", () => {
    const inside = graph({
      within: "lib",
      nodes: [file("lib/a.js", 1), file("lib/b.js", 2)],
      edges: [edge(0, 1, "IMPORTS", { detected: 1 })],
      outside: {
        total: 3,
        links: [
          outsideLink(0, "index.js", 9, "in", "IMPORTS", { detected: 1 }),
          outsideLink(1, "test/a.js", 8, "in", "CALLS", { uncertain: 2 }),
        ],
      },
    });
    const scene = sceneOf(inside, []);
    expect(scene.boxes.get("lib/a.js")?.home).toBe(HERE);
    expect(scene.boxes.get("index.js")).toMatchObject({ outside: true, node: { id: fileId(9) } });
    expect(said(linesOf(scene, EVERYTHING).lines)).toEqual([
      "index.js -> lib/a.js: 1",
      "lib/a.js -> lib/b.js: 1",
      "test -> lib/b.js: 2",
    ]);
  });

  it("says how much of the outside is left out", () => {
    const many = Array.from({ length: 11 }, (_, i) =>
      outsideLink(0, `f${i}/x.js`, i, "in", "IMPORTS", { detected: i + 1 }),
    );
    const scene = sceneOf(
      graph({ within: "lib", nodes: [file("lib/a.js", 1)], outside: { total: 66, links: many } }),
      [],
    );
    const outside = [...scene.boxes.values()].filter((box) => box.outside);
    expect(outside).toHaveLength(8);
    // The least connected ones.
    expect(outside.map(({ key }) => key)).not.toContain("f2");
    expect(scene.outsideLeftOut).toBe(3);
  });

  it("counts lines to the outside for which there is no room", () => {
    const nodes = Array.from({ length: 110 }, (_, i) => file(`lib/${i}.js`, i));
    const edges = nodes.flatMap((_, i) =>
      [1, 2, 3, 4].map((d) => edge(i, (i + d) % nodes.length, "CALLS", { detected: 1 })),
    );
    const outside = {
      total: 1,
      links: [outsideLink(0, "x/a.js", 1, "in", "CALLS", { detected: 1 })],
    };
    const { lines, ...leftOut } = linesOf(
      sceneOf(graph({ within: "lib", nodes, edges, outside }), []),
      EVERYTHING,
    );
    expect(lines).toHaveLength(MAX_DRAWN_ARROWS);
    expect(leftOut).toEqual({ leftOut: 140, insideLeftOut: 0, outsideLeftOut: 1 });
  });

  it("never draws more than the limits, and counts the rest", () => {
    const n = 60;
    const paths = [..."ab"].flatMap((one) => Array.from({ length: n }, (_, i) => `${one}/${i}.js`));
    const edges = paths.flatMap((_, i) =>
      [1, 2, 3, 4, 5, 6].map((d) => edge(i, (i + d) % paths.length, "CALLS", { detected: d })),
    );
    const big = graph({ level: "file", nodes: paths.map((path, i) => file(path, i)), edges });
    const both = graph({
      nodes: [folder("a", n), folder("b", n)],
      edges: [edge(0, 1, "CALLS", { detected: 91 }), edge(1, 0, "CALLS", { detected: 91 })],
    });
    const scene = sceneOf(both, [big]);
    const { lines, insideLeftOut } = linesOf(scene, EVERYTHING);
    expect(scene.boxes.size).toBeLessThanOrEqual(MAX_DRAWN_NODES);
    expect(lines.length).toBeLessThanOrEqual(MAX_DRAWN_ARROWS);
    // a was opened, b had no room any more. All links within a are drawn or counted.
    const inA = edges.filter(({ source, target }) => source < n && target < n).length;
    const inside = lines.filter((line) => line.inside).length;
    expect(inside + insideLeftOut).toBe(inA);
  });

  it("knows both ends of everything, for the count on each box", () => {
    const ends = endsOf(sceneOf(), EVERYTHING);
    expect([...(ends.get("index.js")?.usedBy ?? [])].sort()).toEqual(["test/a.js", "test/b.js"]);
    // What a folder does within itself does not count.
    expect([...(ends.get("lib")?.uses ?? [])]).toEqual([]);
    expect([...(ends.get("lib/b.js")?.usedBy ?? [])]).toEqual(["lib/a.js"]);
    expect(said(directLines(sceneOf(), "test", EVERYTHING))).toEqual(["test -> index.js: 2"]);
  });
});

describe("what the map says about what it cannot show", () => {
  const n = 200;
  const many = Array.from({ length: n }, (_, i) => file(`f${i}.js`, i));
  const ring = many.map((_, i) => edge(i, (i + 1) % n, "CALLS", { detected: 1 }));

  it("counts the arrows of boxes that are left out", () => {
    for (const scene of [
      sceneOf(graph({ nodes: many, edges: ring }), []),
      aroundScene(toNodes(graph({ nodes: many })), ring, new Map(), "", []),
    ]) {
      const { lines, leftOut } = linesOf(scene, EVERYTHING);
      expect(scene.nodesLeftOut).toBe(n - MAX_DRAWN_NODES);
      expect(lines.length).toBeGreaterThan(0);
      expect(lines.length + leftOut).toBe(ring.length);
      expect(linesOf(scene, only({ kinds: new Set() })).leftOut).toBe(0);
    }
  });

  it("says how much of the outside was only counted, and that numbers are the least", () => {
    const inside = graph({
      within: "lib",
      nodes: [file("lib/a.js", 1)],
      outside: {
        total: 5_000,
        links: [outsideLink(0, "test/a.js", 8, "in", "CALLS", { detected: 100 })],
      },
    });
    const scene = sceneOf(inside, []);
    expect(scene.outsideNotLoaded).toBe(4_900);
    expect(endsText(scene, new Set(["test/a.js"]))).toBe("at least 1 file");
    expect(sceneOf().isPartial).toBe(false);
  });

  it("knows when what is in the folders was cut off", () => {
    expect(sceneOf().isInsideCut).toBe(false);
    const scene = sceneOf(top, [{ ...whole, truncated: true }]);
    expect(scene.isInsideCut).toBe(true);
    expect(endsText(scene, new Set(["index.js"]))).toBe("at least 1 file");
  });

  it("does not call folders files", () => {
    const scene = sceneOf(top, []);
    const usedBy = endsOf(scene, EVERYTHING).get("index.js")?.usedBy ?? new Set();
    expect(endsText(scene, usedBy)).toBe("1 folder");
    expect(endsText(scene, new Set(["lib", "index.js"]))).toBe("1 folder, 1 file");
    expect(endsText(sceneOf(), new Set(["test/a.js", "test/b.js"]))).toBe("2 files");
    expect(endsText(scene, new Set())).toBe("0 files");
  });

  it("does not say 0 files of a folder that it knows nothing about", () => {
    const inside = graph({
      within: "lib",
      nodes: [file("lib/a.js", 1)],
      outside: {
        total: 1,
        links: [outsideLink(0, "test/a.js", 8, "in", "CALLS", { detected: 1 })],
      },
    });
    const node = (tops?: Map<string, MapNode>) =>
      folderScene({
        graph: inside,
        insides: [],
        top: "",
        hues: new Map(),
        keep: [],
        ...(tops && { tops }),
      }).boxes.get("test")?.node;
    const unknown = node();
    expect(unknown && contentText(unknown)).toBe("number of files not loaded");
    const known = node(new Map(toNodes(top).map((one) => [one.path, one])));
    expect(known && contentText(known)).toBe("2 files");
  });

  it("does not put a box aside because its arrow is left out", () => {
    // 21 folders in a dense knot, and one with a single weak arrow.
    const nodes = Array.from({ length: 22 }, (_, i) => folder(`d${i}`, 2));
    const knot = nodes
      .slice(0, 21)
      .flatMap((_, i) => [1, 2, 3, 4].map((d) => edge(i, (i + d) % 21, "CALLS", { detected: 9 })));
    const scene = sceneOf(
      graph({ nodes, edges: [...knot, edge(21, 0, "IMPORTS", { detected: 1 })] }),
      [],
    );
    const { lines, leftOut } = linesOf(scene, EVERYTHING);
    expect(lines.some(({ source }) => source === "d21")).toBe(false);
    expect(leftOut).toBe(knot.length + 1 - lines.length);
    expect(arrange(scene, lines).aside).toBeUndefined();
  });

  it("tells folders apart that have the same color", () => {
    const all = ["a/1.js", "a/2.js", "b/1.js", "x.js"].map((path) => ({
      path,
      hue: "teal" as const,
    }));
    expect(byFolder(all).map(({ folder, count }) => [folder, count])).toEqual([
      ["a", 2],
      ["b", 1],
      ["", 1],
    ]);
  });
});

describe("the arrangement", () => {
  const overlaps = (scene: Scene) => {
    const placed = arrange(scene, linesOf(scene, EVERYTHING).lines);
    const rounds = [...scene.boxes.values()]
      .filter(({ shape }) => shape !== "land")
      .map(({ key }) => ({ key, ...(placed.boxes.get(key) ?? { x: NaN, y: NaN, r: NaN }) }));
    return rounds.flatMap((a, i) =>
      rounds
        .slice(i + 1)
        .flatMap((b) => (distance(a, b) >= a.r + b.r ? [] : [`${a.key} ${b.key}`])),
    );
  };
  const nodes = Array.from({ length: MAX_DRAWN_NODES }, (_, i) => file(`f${i}.js`, i));
  const ring = nodes.map((_, i) => edge(i, (i * 7 + 1) % nodes.length, "CALLS", { detected: 1 }));

  it("gives every box a place of its own", () => {
    expect(overlaps(sceneOf())).toEqual([]);
    expect(overlaps(sceneOf(graph({ nodes, edges: ring }), []))).toEqual([]);
    const around = toNodes(graph({ nodes })).map((node, i) => ({
      ...node,
      steps: i === 0 ? 0 : 1,
    }));
    expect(overlaps(aroundScene(around, ring, new Map(), "", []))).toEqual([]);
  });

  it("is the same every time", () => {
    const place = () => {
      const scene = sceneOf();
      return [...arrange(scene, linesOf(scene, EVERYTHING).lines).boxes];
    };
    expect(place()).toEqual(place());
  });

  it("keeps the files of a folder within its outline", () => {
    const scene = sceneOf();
    const { boxes, outlines } = arrange(scene, linesOf(scene, EVERYTHING).lines);
    for (const { key, home } of scene.boxes.values()) {
      const outline = home === undefined ? undefined : outlines.get(home);
      const place = boxes.get(key);
      if (home === undefined) continue;
      expect(outline && place && isWithin(outline, place)).toBe(true);
    }
  });

  it("gives every line a curve from one end to the other, circles included", () => {
    const back = [...links, edge(at("lib/b.js"), at("lib/a.js"), "CALLS", { detected: 1 })];
    const scene = sceneOf(top, [{ ...whole, edges: back }]);
    const { lines } = linesOf(scene, EVERYTHING);
    const placed = arrange(scene, lines);
    const curves = curvesOf(scene, placed, lines);
    expect([...curves.keys()].sort()).toEqual(lines.map(({ key }) => key).sort());
    for (const { key, source, target } of lines) {
      const curve = curves.get(key);
      const [a, b] = [placed.boxes.get(source), placed.boxes.get(target)];
      if (!curve || !a || !b) throw new Error(`No curve for ${key}`);
      expect(distance(curve.from, a)).toBeLessThan(a.r + 12);
      expect(distance(curve.to, b)).toBeLessThan(b.r + 12);
    }
    // There and back are two lines that one can tell apart.
    const [there, again] = ["lib/a.js\0lib/b.js", "lib/b.js\0lib/a.js"].map((key) =>
      curves.get(key),
    );
    if (!there || !again) throw new Error("A line is missing");
    expect(distance(pointOn(there, 0.5), pointOn(again, 0.5))).toBeGreaterThan(3);
  });

  it("moves everything out of the way of the opened file, and nothing far away", () => {
    const scene = sceneOf(graph({ nodes, edges: ring }), []);
    const placed = arrange(scene, linesOf(scene, EVERYTHING).lines);
    // Many boxes are closer than this before.
    const r = 200;
    const near = [...placed.boxes].filter(
      ([key, place]) => key !== "f0.js" && distance(placed.boxes.get("f0.js") ?? place, place) < r,
    );
    expect(near.length).toBeGreaterThan(3);
    const moved = makeRoom(placed, "f0.js", r);
    const center = placed.boxes.get("f0.js");
    if (!center) throw new Error("No place");
    let still = 0;
    for (const [key, place] of moved.boxes) {
      if (key === "f0.js") continue;
      expect(distance(center, place)).toBeGreaterThan(r);
      if (place === placed.boxes.get(key)) still += 1;
    }
    expect(moved.boxes.get("f0.js")).toMatchObject({ x: center.x, y: center.y, r });
    expect(still).toBeGreaterThan(0);
  });
});

describe("what a change reaches", () => {
  const paths = ["a", "b", "c", "d", "e"];

  it("follows imports backwards, by the shortest way, and ends in circles too", () => {
    const edges = [
      edge(1, 0, "IMPORTS", { detected: 1 }),
      edge(2, 1, "RE_EXPORTS", { detected: 1 }),
      edge(2, 0, "IMPORTS", { detected: 1 }),
      edge(3, 2, "IMPORTS", { detected: 1 }),
      edge(0, 3, "IMPORTS", { detected: 1 }),
      // A call alone is no import.
      edge(4, 0, "CALLS", { detected: 1 }),
    ];
    expect([...reachOf(paths, edges, "a")]).toEqual([
      ["a", 0],
      ["b", 1],
      ["c", 1],
      ["d", 2],
    ]);
    expect([...reachOf(paths, [], "a")]).toEqual([["a", 0]]);
  });
});

describe("finding a file", () => {
  const all = [
    "src/app/router.ts",
    "router/index.ts",
    "src/Router.ts",
    "test/my-router.ts",
    "router.ts.md",
  ].map((path, n) => ({ id: fileId(n), path }));
  const found = (text: string) => search(all, text).map(({ path }) => path);

  it("has the exact name first, then names, then paths", () => {
    expect(found("Router.ts")).toEqual([
      "src/Router.ts",
      "src/app/router.ts",
      "router.ts.md",
      "test/my-router.ts",
    ]);
    expect(found("router").at(-1)).toBe("router/index.ts");
  });

  it("needs all words, in any order, and finds nothing for nothing", () => {
    expect(found("ts app")).toEqual(["src/app/router.ts"]);
    expect(found("  ")).toEqual([]);
    expect(found(".*")).toEqual([]);
  });
});

describe("the ring of a file", () => {
  const symbol = (name: string, kind: AnalysisSymbol["kind"], startLine: number, endLine: number) =>
    ({ id: name, name, qualifiedName: name, kind, startLine, endLine }) as AnalysisSymbol;

  it("has a part for each symbol, longer for more code, without overlaps", () => {
    const parts = ringParts([
      symbol("short", "function", 1, 2),
      symbol("long", "function", 3, 90),
      symbol("value", "constant" as AnalysisSymbol["kind"], 91, 91),
    ]);
    expect(parts.map((part) => part.symbol.id)).toEqual(["short", "long", "value"]);
    const size = parts.map(({ start, end }) => end - start);
    expect(size[1]).toBeGreaterThan(size[0] ?? Infinity);
    const inOrder = [...parts].sort((a, b) => a.start - b.start);
    for (const [index, part] of inOrder.entries()) {
      const next = inOrder[index + 1];
      if (next) expect(part.end).toBeLessThanOrEqual(next.start + 1e-9);
    }
    expect((inOrder.at(-1)?.end ?? 0) - (inOrder[0]?.start ?? 0)).toBeLessThan(2 * Math.PI);
  });

  it("shows a class as its methods, and has a limit", () => {
    const parts = ringParts([symbol("A", "class", 1, 9), symbol("A.b", "method", 2, 4)]);
    expect(parts.map((part) => part.symbol.id)).toEqual(["A.b"]);
    const many = Array.from({ length: 80 }, (_, i) => symbol(`f${i}`, "function", i, i));
    expect(ringParts(many)).toHaveLength(60);
    expect(ringParts([])).toEqual([]);
  });
});

describe("the colors of folders", () => {
  it("are the same for usual names, and different for the largest folders", () => {
    const hues = pickHues(
      toNodes(
        graph({ nodes: [folder("x", 9), folder("test", 3), folder("lib", 5), folder("y", 1)] }),
      ),
    );
    expect(hues.get("test")).toBe("blue");
    expect(hues.get("lib")).toBe("coral");
    expect(new Set(hues.values()).size).toBe(4);
  });
});
