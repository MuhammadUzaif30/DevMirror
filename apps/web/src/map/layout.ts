import dagre from "@dagrejs/dagre";
import type { MapArrow, MapModel, MapNode } from "./model";

export const BOX_WIDTH = 216;
export const BOX_HEIGHT = 56;
const GAP = 20;
const ROOMY_ARROWS = 24;

export interface Point {
  x: number;
  y: number;
}

export interface MapLayout {
  /** The top left corner of each box. */
  boxes: Map<string, Point>;
  /** From the border of one box to that of the other, by the key of the arrow. */
  lines: Map<string, Point[]>;
  /** Where the boxes without arrows start, if there are both. */
  apartFrom: number | undefined;
}

/** What is drawn of a model; the list always has all of it. */
export interface Drawn extends MapModel {
  nodesLeftOut: number;
  arrowsLeftOut: number;
}

/**
 * More is neither quick nor readable: 500 boxes with 2,000 arrows take seconds to
 * arrange, and the result is 40,000 pixels high.
 */
export const MAX_DRAWN_NODES = 120;
export const MAX_DRAWN_ARROWS = 300;
/** Where nearly everything uses everything, all arrows together would only be a knot. */
const ARROWS_PER_BOX = 3;
const ALWAYS_DRAWN_ARROWS = 60;

const arrowLimit = (boxes: number) =>
  Math.min(MAX_DRAWN_ARROWS, Math.max(ALWAYS_DRAWN_ARROWS, boxes * ARROWS_PER_BOX));

/**
 * The boxes with the most relationships, in their usual order, and the strongest
 * arrows. The boxes `keep` are never left out.
 */
export function drawnPart(
  { nodes, arrows }: MapModel,
  keep: readonly (string | undefined)[] = [],
): Drawn {
  let shown: readonly MapNode[] = nodes;

  if (nodes.length > MAX_DRAWN_NODES) {
    const weight = new Map<string, number>();

    for (const { source, target, count } of arrows) {
      weight.set(source, (weight.get(source) ?? 0) + count);
      weight.set(target, (weight.get(target) ?? 0) + count);
    }

    for (const key of keep) if (key !== undefined) weight.set(key, Infinity);

    const kept = new Set(
      [...nodes]
        .sort((a, b) => (weight.get(b.key) ?? 0) - (weight.get(a.key) ?? 0))
        .slice(0, MAX_DRAWN_NODES),
    );
    shown = nodes.filter((node) => kept.has(node));
  }

  const keys = new Set(shown.map(({ key }) => key));
  const between = arrows.filter(({ source, target }) => keys.has(source) && keys.has(target));
  const kept = between.slice(0, arrowLimit(shown.length));

  return {
    nodes: [...shown],
    arrows: kept,
    nodesLeftOut: nodes.length - shown.length,
    arrowsLeftOut: arrows.length - kept.length,
  };
}

/** From left to right along the arrows; boxes without arrows stand below, in rows. */
export function layoutMap(nodes: readonly MapNode[], arrows: readonly MapArrow[]): MapLayout {
  const boxes = new Map<string, Point>();
  const lines = new Map<string, Point[]>();
  const connected = new Set(arrows.flatMap(({ source, target }) => [source, target]));
  let height = 0;
  let width = 0;

  if (connected.size > 0) {
    const graph = new dagre.graphlib.Graph();
    // This ranker takes a quarter of the time of the default one for large graphs.
    // Between a few boxes there is room for the text on an arrow.
    const ranksep = arrows.length <= ROOMY_ARROWS ? 136 : 72;
    graph.setGraph({ rankdir: "LR", nodesep: GAP, edgesep: 7, ranksep, ranker: "tight-tree" });
    graph.setDefaultEdgeLabel(() => ({}));

    for (const { key } of nodes) {
      if (connected.has(key)) graph.setNode(key, { width: BOX_WIDTH, height: BOX_HEIGHT });
    }

    for (const { source, target } of arrows) graph.setEdge(source, target);

    dagre.layout(graph);

    for (const key of connected) {
      const { x, y } = graph.node(key) as Point;
      boxes.set(key, { x: x - BOX_WIDTH / 2, y: y - BOX_HEIGHT / 2 });
      height = Math.max(height, y + BOX_HEIGHT / 2);
      width = Math.max(width, x + BOX_WIDTH / 2);
    }

    for (const { key, source, target } of arrows) {
      lines.set(key, (graph.edge(source, target) as { points: Point[] }).points);
    }
  }

  const apart = nodes.filter(({ key }) => !connected.has(key));
  const top = height === 0 ? 0 : height + 88;
  const columns = Math.max(
    3,
    Math.floor((width + GAP) / (BOX_WIDTH + GAP)),
    Math.ceil(Math.sqrt(apart.length / 2)),
  );

  apart.forEach(({ key }, index) =>
    boxes.set(key, {
      x: (index % columns) * (BOX_WIDTH + GAP),
      y: top + Math.floor(index / columns) * (BOX_HEIGHT + GAP),
    }),
  );

  return { boxes, lines, apartFrom: height > 0 && apart.length > 0 ? top : undefined };
}

const at = ({ x, y }: Point) => `${x.toFixed(1)},${y.toFixed(1)}`;
const middle = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/** The points as a smooth SVG path that starts and ends exactly in the first and last one. */
export function smoothPath(points: readonly Point[]): string {
  const [first, ...rest] = points;
  const last = rest.at(-1);

  if (!first || !last) {
    return "";
  }

  let path = `M${at(first)}`;

  for (let i = 0; i < rest.length - 1; i += 1) {
    const corner = rest[i] as Point;
    path += `Q${at(corner)} ${at(middle(corner, rest[i + 1] as Point))}`;
  }

  return `${path}L${at(last)}`;
}

/** A point on that path, about half way. */
export function middleOf(points: readonly Point[]): Point {
  const index = Math.max(1, Math.floor(points.length / 2));
  const before = points[index - 1] ?? { x: 0, y: 0 };
  const after = points[index] ?? before;
  return middle(before, after);
}
