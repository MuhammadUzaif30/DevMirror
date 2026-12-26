import { describe, expect, it } from "vitest";
import { formatAddress, mapRunId, parseAddress } from "./address";
import {
  MAX_DRAWN_ARROWS,
  MAX_DRAWN_NODES,
  drawnPart,
  layoutMap,
  middleOf,
  smoothPath,
} from "./layout";
import {
  EVERYTHING,
  type Filter,
  type MapArrow,
  type MapNode,
  onlyFolder,
  outsideFiles,
  toArrows,
  toNodes,
} from "./model";
import { RUN, edge, file, fileId, folder, graph, outsideLink } from "./test-data";
import { arrowText, confidenceText } from "./words";

const only = (change: Partial<Filter>): Filter => ({ ...EVERYTHING, ...change });
const drawn = (arrows: readonly MapArrow[]) =>
  arrows.map(
    (arrow) => `${arrow.source} -> ${arrow.target}: ${arrowText(arrow)}, ${arrow.confidence}`,
  );

describe("the address of the map", () => {
  it("keeps folder, view and file, whatever the folder is called", () => {
    for (const within of ["", "a/b", "a&view=list", "100% #1?", "caf\u00e9 \u202e", "+"]) {
      const address = {
        within,
        view: "list",
        file: fileId(1),
        around: { file: fileId(2), steps: 3 },
        source: { file: fileId(3), lines: { startLine: 4, endLine: 12 } },
      } as const;
      const url = new URL(formatAddress(RUN, address), "http://localhost");
      expect(mapRunId(url.pathname)).toBe(RUN);
      expect(parseAddress(url.search)).toEqual(address);
    }
  });

  it("tells the whole repository from a folder that was not chosen", () => {
    expect(formatAddress(RUN, parseAddress(""))).toBe(`/map/${RUN}`);
    expect(parseAddress("").within).toBeUndefined();
    expect(parseAddress("?in=").within).toBe("");
  });

  it("ignores what is not an ID or a view", () => {
    expect(mapRunId("/map/../api")).toBeUndefined();
    expect(mapRunId(`/map/${RUN}/x`)).toBeUndefined();
    expect(parseAddress("?file=../x&view=3d")).toEqual({
      within: undefined,
      view: "map",
      file: undefined,
      around: undefined,
      source: undefined,
    });
    const steps = (text: string) =>
      parseAddress(`?around=${fileId(1)}&steps=${text}`).around?.steps;
    expect(["", "0", "6", "1.5", "x", "5"].map(steps)).toEqual([1, 1, 1, 1, 1, 5]);
    const lines = (text: string) => parseAddress(`?source=${fileId(1)}&line=${text}`).source?.lines;
    expect(["", "0", "-1", "5-2", "1e3", "9".repeat(9), "2-", "<b>"].map(lines)).toEqual(
      Array(8).fill(undefined),
    );
    expect(lines("7")).toEqual({ startLine: 7, endLine: 7 });
    expect(parseAddress("?line=7&steps=2")).toMatchObject({ around: undefined, source: undefined });
  });
});

describe("boxes and arrows", () => {
  const result = graph({
    nodes: [folder("api", 3, 2), folder("web"), file("main.ts", 1)],
    edges: [
      edge(1, 0, "IMPORTS", { detected: 3 }),
      edge(1, 0, "RE_EXPORTS", { detected: 1 }),
      edge(1, 0, "CALLS", { detected: 5, inferred: 2, uncertain: 1 }),
      edge(0, 1, "CALLS", { inferred: 4 }),
      edge(2, 0, "HANDLES", { detected: 1 }),
      edge(2, 0, "EXTENDS", { uncertain: 1 }),
    ],
  });
  const nodes = toNodes(result);

  it("combines the same two boxes in one direction, with the lowest confidence", () => {
    expect(drawn(toArrows(nodes, result.edges, EVERYTHING))).toEqual([
      "web -> api: up to 4 imports, 8 calls, uncertain",
      "api -> web: 4 calls, inferred",
      "main.ts -> api: up to 1 base type, 1 handled route, uncertain",
    ]);
  });

  it("counts again after a filter instead of hiding whole arrows", () => {
    const sure = only({ confidences: new Set(["detected"] as const) });
    expect(drawn(toArrows(nodes, result.edges, sure))).toEqual([
      "web -> api: 4 imports, 5 calls, detected",
      "main.ts -> api: 1 handled route, detected",
    ]);
    const calls = only({ kinds: new Set(["calls"] as const) });
    expect(drawn(toArrows(nodes, result.edges, calls))).toEqual([
      "web -> api: up to 8 calls, uncertain",
      "api -> web: 4 calls, inferred",
    ]);
    expect(toArrows(nodes, result.edges, only({ kinds: new Set() }))).toEqual([]);
  });

  it("says that only a part is less sure", () => {
    expect(confidenceText({ confidence: "detected", count: 4 })).toBe("detected");
    expect(confidenceText({ confidence: "inferred", count: 1 })).toBe("inferred");
    expect(confidenceText({ confidence: "uncertain", count: 4 })).toBe("at least one uncertain");
  });

  it("names boxes without the folder around them", () => {
    const inside = graph({ within: "a/b", nodes: [folder("a/b/c", 2), file("a/b/d.ts", 1)] });
    expect(toNodes(inside).map(({ name, path }) => [name, path])).toEqual([
      ["c", "a/b/c"],
      ["d.ts", "a/b/d.ts"],
    ]);
  });

  it("goes past a single folder only if nothing is left out by that", () => {
    expect(onlyFolder(graph({ nodes: [folder("src")] }))).toBe("src");
    expect(onlyFolder(graph({ nodes: [folder("src"), file("a.ts", 1)] }))).toBe("src");
    expect(onlyFolder(graph({ nodes: [folder("a"), folder("b")] }))).toBeUndefined();
    expect(onlyFolder(graph({ nodes: [file("a.ts", 1)] }))).toBeUndefined();
    expect(
      onlyFolder(
        graph({
          nodes: [folder("src"), file("a.ts", 1)],
          edges: [edge(1, 0, "IMPORTS", { detected: 1 })],
        }),
      ),
    ).toBeUndefined();
  });

  it("combines links to the outside by file, and filters them too", () => {
    const links = [
      outsideLink(0, "x/one.ts", 1, "out", "IMPORTS", { detected: 1 }),
      outsideLink(1, "x/one.ts", 1, "out", "CALLS", { detected: 2, uncertain: 1 }),
      outsideLink(0, "x/two.ts", 2, "in", "IMPORTS", { detected: 9 }),
    ];
    expect(outsideFiles(links, EVERYTHING)).toEqual([
      { fileId: fileId(2), path: "x/two.ts", uses: 9, usedBy: 0, confidence: "detected" },
      { fileId: fileId(1), path: "x/one.ts", uses: 0, usedBy: 4, confidence: "uncertain" },
    ]);
    expect(outsideFiles(links, only({ kinds: new Set(["calls"] as const) }))).toEqual([
      { fileId: fileId(1), path: "x/one.ts", uses: 0, usedBy: 3, confidence: "uncertain" },
    ]);
  });
});

describe("what is drawn", () => {
  const box = (n: number): MapNode => ({
    key: `n${n}`,
    kind: "file",
    path: `n${n}`,
    name: `n${n}`,
    id: undefined,
    files: 1,
    unresolved: 0,
  });
  const arrow = (a: number, b: number, count = 1): MapArrow => ({
    key: `${a}-${b}`,
    source: `n${a}`,
    target: `n${b}`,
    kinds: [{ kind: "calls", count }],
    count,
    confidence: "detected",
  });
  const boxes = (n: number) => Array.from({ length: n }, (_, i) => box(i));

  it("draws everything up to the limits, and says exactly what it leaves out", () => {
    const small = { nodes: boxes(MAX_DRAWN_NODES), arrows: [arrow(0, 1)] };
    expect(drawnPart(small)).toEqual({ ...small, nodesLeftOut: 0, arrowsLeftOut: 0 });

    // The last boxes are the connected ones: they must be among those that are kept.
    const n = MAX_DRAWN_NODES + 10;
    const large = drawnPart({ nodes: boxes(n), arrows: [arrow(n - 1, n - 2, 5), arrow(0, 1)] });
    expect(large.nodes).toHaveLength(MAX_DRAWN_NODES);
    expect(large.nodes.map(({ key }) => key)).toContain(`n${n - 1}`);
    expect(large.nodesLeftOut).toBe(10);
    expect(large.arrowsLeftOut).toBe(0);
  });

  it("keeps the strongest arrows, and none to a box that is not drawn", () => {
    const arrows: MapArrow[] = [];
    for (let a = 0; a < 40; a += 1) {
      for (let b = 0; b < 40; b += 1) if (a !== b) arrows.push(arrow(a, b));
    }
    // Three for each box, but never so few that a small map would be cut.
    const part = drawnPart({ nodes: boxes(40), arrows });
    expect(part.arrows).toEqual(arrows.slice(0, 120));
    expect(part.arrowsLeftOut).toBe(arrows.length - 120);
    const few = arrows.filter(
      ({ source, target }) => /^n[0-7]$/.test(source) && /^n[0-7]$/.test(target),
    );
    expect(few).toHaveLength(56);
    expect(drawnPart({ nodes: boxes(8), arrows: few }).arrowsLeftOut).toBe(0);
    expect(drawnPart({ nodes: boxes(MAX_DRAWN_NODES), arrows }).arrows).toHaveLength(
      MAX_DRAWN_ARROWS,
    );

    const star = Array.from({ length: MAX_DRAWN_NODES + 20 }, (_, i) => arrow(0, i + 1));
    const cut = drawnPart({ nodes: boxes(MAX_DRAWN_NODES + 21), arrows: star });
    const keys = new Set(cut.nodes.map(({ key }) => key));
    expect(cut.arrows.every(({ source, target }) => keys.has(source) && keys.has(target))).toBe(
      true,
    );
    expect(cut.arrows.length + cut.arrowsLeftOut).toBe(star.length);
  });

  it("gives every box a place of its own and every arrow a line, circles included", () => {
    const nodes = boxes(12);
    const arrows = [arrow(0, 1), arrow(1, 0), arrow(1, 2), arrow(2, 0), arrow(3, 4)];
    const { boxes: places, lines, apartFrom } = layoutMap(nodes, arrows);
    expect(places.size).toBe(12);
    expect(new Set([...places.values()].map(({ x, y }) => `${x},${y}`)).size).toBe(12);
    expect([...lines.keys()].sort()).toEqual(arrows.map(({ key }) => key).sort());
    expect(Math.min(...[5, 11].map((i) => places.get(`n${i}`)?.y ?? 0))).toBe(apartFrom);
    expect(layoutMap(boxes(3), []).apartFrom).toBeUndefined();
  });

  it("draws a line through all of its points", () => {
    const points = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 20 },
    ];
    expect(smoothPath(points)).toBe("M0.0,0.0Q10.0,0.0 10.0,10.0L10.0,20.0");
    expect(smoothPath(points.slice(0, 1))).toBe("");
    expect(middleOf(points)).toEqual({ x: 5, y: 0 });
  });
});
