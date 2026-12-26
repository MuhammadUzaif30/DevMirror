import type { AnalysisGraphResponse, AnalysisRun, GraphEdge } from "@devmirror/shared";
import { count } from "../analysis-text";
import { type Hue, hueOf } from "./hues";
import { MAX_DRAWN_ARROWS, MAX_DRAWN_NODES, arrowLimit, drawnPart } from "./layout";
import {
  EVERYTHING,
  type Filter,
  LOADED_NODES,
  type Link,
  type MapArrow,
  type MapNode,
  combine,
  filtered,
  folderOf,
  graphUrl,
  nameOf,
  toArrows,
  toNodes,
} from "./model";

/** The files that DevMirror looks into for relationships. */
export const isCode = (path: string) => /\.[cm]?[jt]sx?$/i.test(path);

/** A file that is only a dot in its folder. */
export interface Dot {
  path: string;
  code: boolean;
}

/** One thing on the map that can be opened or selected. */
export interface Box {
  key: string;
  node: MapNode;
  /** An area with its contents in it, a small folder, or a file. */
  shape: "land" | "circle" | "disc";
  /** The key of the area that it lies in. */
  home: string | undefined;
  hue: Hue;
  /** How much connects it: what makes a file large. */
  weight: number;
  /** The files in a folder, if they are known. */
  dots: Dot[] | undefined;
  /** Not in the folder that is shown, but connected with it. */
  outside: boolean;
}

/** An area: a folder with an outline of its own. */
export interface Land {
  key: string;
  name: string;
  /** 0: not known. */
  files: number;
  unresolved: number;
  hue: Hue;
  outside: boolean;
}

export interface Scene {
  kind: "folder" | "around";
  /** The folder in which the first choice is: its folders have the colors. */
  top: string;
  boxes: Map<string, Box>;
  lands: Land[];
  /** A file next to the folders that connects them: it goes to the middle. */
  hub: string | undefined;
  /** Everything between two boxes, or parts of them, that is known. */
  links: Link[];
  /** Between the boxes of the folder itself, with all that is in them: also in the list. */
  own: { nodes: readonly MapNode[]; edges: readonly GraphEdge[] };
  /** The same with the boxes that are left out. */
  all: { nodes: readonly MapNode[]; edges: readonly GraphEdge[] };
  nodesLeftOut: number;
  /** Folders and files outside of the shown one that it is connected with. */
  outsideLeftOut: number;
  /** Relationships with the outside that the answer counts but does not list. */
  outsideNotLoaded: number;
  /** An answer about what is in the folders was cut off. */
  isInsideCut: boolean;
  /** Numbers of connections can be too low, for one of these reasons. */
  isPartial: boolean;
  /** The paths in `links` and `own` that are folders. */
  folders: ReadonlySet<string>;
}

/** The area of the folder that is shown. No path holds this character either. */
export const HERE = "\u0001here";
/** Folders and files around the one that is shown. */
const MAX_OUTSIDE = 8;
const MAX_ASKED_FOLDERS = 6;
/** Lines that the inside of folders leaves to the box that is looked at. */
const LOOKED_AT = 40;

const parentsOf = (path: string) => {
  const parents: string[] = [];
  for (let end = path.lastIndexOf("/"); end > 0; end = path.lastIndexOf("/", end - 1)) {
    parents.push(path.slice(0, end));
  }
  return parents;
};

const fileGraphUrl = (runId: string, within: string) =>
  `/api/v1/analysis/${runId}/graph?${new URLSearchParams({ level: "file", within })}`;

/**
 * What to ask for so that the folders of a map are not empty circles: every file of
 * the repository or of the folder if one answer can hold them, or else the direct
 * contents of the folders with the most relationships.
 */
export function insideUrls(run: AnalysisRun, graph: AnalysisGraphResponse): string[] {
  const nodes = toNodes(graph);
  const files = nodes.reduce((sum, node) => sum + node.files, 0);

  if (nodes.every(({ kind }) => kind === "file") && graph.within === "") return [];
  if ((run.summary?.files ?? Infinity) <= LOADED_NODES) return [fileGraphUrl(run.id, "")];
  if (files <= LOADED_NODES) return [fileGraphUrl(run.id, graph.within)];

  const weights = weigh(toArrows(nodes, graph.edges, EVERYTHING));
  return nodes
    .filter(({ kind, key }) => kind === "folder" && weights.has(key))
    .sort((a, b) => (weights.get(b.key) ?? 0) - (weights.get(a.key) ?? 0))
    .slice(0, MAX_ASKED_FOLDERS)
    .map(({ path }) => graphUrl(run.id, path));
}

function weigh(arrows: readonly Pick<MapArrow, "source" | "target" | "count">[]) {
  const weights = new Map<string, number>();
  for (const { source, target, count } of arrows) {
    weights.set(source, (weights.get(source) ?? 0) + count);
    weights.set(target, (weights.get(target) ?? 0) + count);
  }
  return weights;
}

/** The API lists the most frequent relationships with the outside, and counts all. */
const notListedOf = ({ outside: { total, links } }: AnalysisGraphResponse) =>
  Math.max(0, total - links.reduce((sum, { count: n }) => sum + n, 0));

/** What several answers say about the insides of folders. */
class Known {
  /** By folder: what is directly in it. */
  readonly #children = new Map<string, Map<string, MapNode>>();
  readonly #files = new Map<string, Dot[]>();
  readonly links: Link[] = [];
  /** Of files outside of what was asked for: the ID is all that is known. */
  readonly ids = new Map<string, string>();
  readonly folders = new Set<string>();
  outsideNotLoaded = 0;
  isInsideCut = false;
  isPartial: boolean;

  constructor(graph: AnalysisGraphResponse, insides: readonly AnalysisGraphResponse[]) {
    const asked = new Set(insides.map(({ within }) => within));
    this.isPartial = graph.truncated;
    for (const { key, kind } of toNodes(graph)) if (kind === "folder") this.folders.add(key);

    for (const inside of insides) {
      const nodes = toNodes(inside);
      for (const { key, kind } of nodes) if (kind === "folder") this.folders.add(key);
      this.isInsideCut ||= inside.truncated;
      const notListed = notListedOf(inside);
      if (inside.truncated || notListed > 0) this.isPartial = true;
      if (isBelow(graph.within, inside.within)) this.outsideNotLoaded = notListed;

      if (inside.level === "file") {
        // Cut off somewhere: then no folder is known to be complete.
        if (!inside.truncated || nodes.length < LOADED_NODES) {
          for (const node of nodes) this.#file(node, inside.within);
        }
      } else if (!inside.truncated) {
        this.#children.set(inside.within, new Map(nodes.map((node) => [node.key, node])));
      }

      for (const { source, target, type, counts } of inside.edges) {
        const from = nodes[source];
        const to = nodes[target];
        if (from && to) this.links.push({ source: from.key, target: to.key, type, counts });
      }

      for (const { node, path, fileId, direction, type, counts } of inside.outside.links) {
        const own = nodes[node];
        this.ids.set(path, fileId);
        // What two answers say is one relationship: once is enough. The shown folder
        // speaks for all of its own about the outside, and the user of two others.
        const isSaid =
          inside.within !== graph.within && isBelow(inside.within, graph.within)
            ? !isBelow(path, graph.within) ||
              (direction === "in" && parentsOf(path).some((one) => asked.has(one)))
            : false;
        if (!own || isSaid) continue;
        this.links.push(
          direction === "out"
            ? { source: own.key, target: path, type, counts }
            : { source: path, target: own.key, type, counts },
        );
      }
    }

    if (!insides.some(({ within }) => isBelow(graph.within, within))) {
      // Only what the folder itself says about the outside.
      const nodes = toNodes(graph);
      this.outsideNotLoaded = notListedOf(graph);
      if (this.outsideNotLoaded > 0) this.isPartial = true;
      for (const { node, path, fileId, direction, type, counts } of graph.outside.links) {
        const own = nodes[node];
        this.ids.set(path, fileId);
        if (!own) continue;
        this.links.push(
          direction === "out"
            ? { source: own.key, target: path, type, counts }
            : { source: path, target: own.key, type, counts },
        );
      }
    }
  }

  #file(node: MapNode, top: string): void {
    let child = node;

    for (const folder of [...parentsOf(node.path), ""]) {
      if (!isBelow(folder, top)) break;
      const children = this.#children.get(folder) ?? new Map<string, MapNode>();
      const known = children.get(child.key);

      if (child === node) {
        children.set(node.key, { ...node, name: nameOf(node.path) });
      } else if (known) {
        known.files += 1;
        known.unresolved += node.unresolved;
      } else {
        children.set(child.key, { ...child, files: 1, unresolved: node.unresolved });
      }

      this.#children.set(folder, children);
      const files = this.#files.get(folder) ?? [];
      files.push({ path: node.path, code: isCode(node.path) });
      this.#files.set(folder, files);
      child = {
        key: folder,
        kind: "folder",
        path: folder,
        name: nameOf(folder),
        id: undefined,
        files: 0,
        unresolved: 0,
      };
    }
  }

  children(folder: string): MapNode[] | undefined {
    const children = this.#children.get(folder);
    return children && [...children.values()];
  }

  files(folder: string): Dot[] | undefined {
    return this.#files.get(folder);
  }
}

const isBelow = (path: string, folder: string) =>
  folder === "" || path === folder || path.startsWith(`${folder}/`);

/** The box that a path is in or is itself; undefined if it is not on the map. */
export function boxOf(boxes: ReadonlyMap<string, Box>, path: string): Box | undefined {
  const own = boxes.get(path);
  if (own) return own;
  for (const parent of parentsOf(path)) {
    const box = boxes.get(parent);
    if (box) return box;
  }
  return undefined;
}

/**
 * What is on the map of a folder. At the top, the contents of each large folder are
 * shown in it; further down it is the folder itself that is spread out, with what it
 * is connected to at its side. Never more boxes than the map may have.
 */
export function folderScene({
  graph,
  insides,
  top,
  hues,
  keep,
  tops = new Map(),
}: {
  graph: AnalysisGraphResponse;
  insides: readonly AnalysisGraphResponse[];
  /** The folder in which the first choice is. */
  top: string;
  hues: ReadonlyMap<string, Hue>;
  keep: readonly (string | undefined)[];
  /** By path: the folders at the top, for how much is in those outside of the shown one. */
  tops?: ReadonlyMap<string, MapNode>;
}): Scene {
  const { within } = graph;
  const known = new Known(graph, insides);
  const all = toNodes(graph);
  const arrows = toArrows(all, graph.edges, EVERYTHING);
  const drawn = drawnPart({ nodes: all, arrows }, keep);
  const isTop = within === "" || within === top;
  // Of all arrows: a box is not without links because its arrow is left out.
  const weights = weigh(arrows);
  const boxes = new Map<string, Box>();
  const lands: Land[] = [];
  let outsideLeftOut = 0;
  const color = (path: string) => hueOf(hues, path, top);

  for (const node of drawn.nodes) {
    boxes.set(node.key, {
      key: node.key,
      node,
      shape: node.kind === "file" ? "disc" : isTop && weights.has(node.key) ? "land" : "circle",
      home: isTop ? undefined : HERE,
      hue: color(node.path),
      weight: weights.get(node.key) ?? 0,
      dots: node.kind === "folder" ? known.files(node.path) : undefined,
      outside: false,
    });
  }

  if (isTop) {
    for (const { key, node, hue, shape } of boxes.values()) {
      if (shape === "land") {
        const { name, files, unresolved } = node;
        lands.push({ key, name, files, unresolved, hue, outside: false });
      }
    }
  } else {
    lands.push({
      key: HERE,
      name: nameOf(within),
      files: all.reduce((sum, { files }) => sum + files, 0),
      unresolved: all.reduce((sum, { unresolved }) => sum + unresolved, 0),
      hue: color(within),
      outside: false,
    });
    outsideLeftOut = addOutside(boxes, lands, known, within, color, tops);
  }

  // Open folders while there is room, those with the most relationships first.
  const inner = new Map<string, number>();
  for (const { source, target, counts } of known.links) {
    const a = boxOf(boxes, source);
    if (a && a === boxOf(boxes, target)) {
      inner.set(a.key, (inner.get(a.key) ?? 0) + counts.detected + counts.inferred);
    }
  }
  const candidates = [...boxes.values()]
    .filter(({ node, outside }) => node.kind === "folder" && !outside)
    .filter(({ shape, key }) => (isTop ? shape === "land" : (inner.get(key) ?? 0) > 0))
    .sort((a, b) =>
      isTop
        ? b.weight - a.weight
        : (inner.get(b.key) ?? 0) - (inner.get(a.key) ?? 0) || b.node.files - a.node.files,
    );
  let opened = 0;

  for (const box of candidates) {
    const children = known.children(box.key);
    if (!children || boxes.size + children.length > MAX_DRAWN_NODES) continue;
    // Further down only one, and a small one: the names around it need the room.
    if (!isTop && (opened > 0 || children.length > 8 || children.length < 2)) continue;
    opened += 1;

    for (const node of children) {
      boxes.set(node.key, {
        key: node.key,
        node,
        shape: node.kind === "file" ? "disc" : "circle",
        home: box.key,
        hue: box.hue,
        weight: 0,
        dots: node.kind === "folder" ? known.files(node.path) : undefined,
        outside: false,
      });
    }
  }

  const links = known.links.flatMap((link) =>
    boxOf(boxes, link.source) && boxOf(boxes, link.target) ? [link] : [],
  );

  // A file is as large as it is connected, wherever the other end is.
  const sums = new Map<string, number>();
  for (const { source, target, counts } of links) {
    const n = counts.detected + counts.inferred + counts.uncertain;
    const a = boxOf(boxes, source);
    const b = boxOf(boxes, target);
    if (!a || !b || a === b) continue;
    sums.set(a.key, (sums.get(a.key) ?? 0) + n);
    sums.set(b.key, (sums.get(b.key) ?? 0) + n);
  }
  for (const [key, sum] of sums) {
    const box = boxes.get(key);
    if (box) box.weight = Math.max(box.weight, sum);
  }

  const hub = isTop
    ? [...boxes.values()]
        .filter(({ shape, home, weight }) => shape === "disc" && !home && weight > 0)
        .sort((a, b) => b.weight - a.weight)[0]
    : [...boxes.values()]
        .filter(({ shape, outside }) => shape === "disc" && outside)
        .sort((a, b) => b.weight - a.weight)[0];
  // In the middle is what connects the others: a folder can be that as well.
  const heaviest = Math.max(0, ...lands.map(({ key }) => boxes.get(key)?.weight ?? 0));
  const isHub = hub !== undefined && (!isTop || lands.length < 4 || hub.weight * 2 >= heaviest);
  if (isHub) hub.hue = "hub";

  return {
    kind: "folder",
    top,
    boxes,
    lands,
    hub: isHub ? hub.key : undefined,
    links,
    own: { nodes: drawn.nodes, edges: keyed(graph, drawn.nodes) },
    all: { nodes: all, edges: graph.edges },
    nodesLeftOut: drawn.nodesLeftOut,
    outsideLeftOut,
    outsideNotLoaded: known.outsideNotLoaded,
    isInsideCut: known.isInsideCut,
    isPartial: known.isPartial,
    folders: known.folders,
  };
}

/** The edges between the boxes that are left, by their new positions. */
function keyed(graph: AnalysisGraphResponse, nodes: readonly MapNode[]): GraphEdge[] {
  const position = new Map(nodes.map(({ key }, index) => [key, index]));
  return graph.edges.flatMap((edge) => {
    const source = position.get(graph.nodes[edge.source]?.path ?? "");
    const target = position.get(graph.nodes[edge.target]?.path ?? "");
    return source === undefined || target === undefined ? [] : [{ ...edge, source, target }];
  });
}

/** Adds the nearest folders and files outside of the shown one. How many are left out? */
function addOutside(
  boxes: Map<string, Box>,
  lands: Land[],
  known: Known,
  within: string,
  color: (path: string) => Hue,
  tops: ReadonlyMap<string, MapNode>,
): number {
  const own = within.split("/");
  const found = new Map<string, { weight: number; isFile: boolean; path: string }>();

  for (const { source, target, counts } of known.links) {
    const isFrom = isBelow(source, within);
    if (isFrom === isBelow(target, within)) continue;
    const other = isFrom ? target : source;
    const parts = other.split("/");
    let same = 0;
    while (same < own.length && parts[same] === own[same]) same += 1;
    const path = parts.slice(0, same + 1).join("/");
    const one = found.get(path) ?? { weight: 0, isFile: path === other, path };
    one.weight += counts.detected + counts.inferred + counts.uncertain;
    found.set(path, one);
  }

  const room = Math.min(MAX_OUTSIDE, MAX_DRAWN_NODES - boxes.size);
  const nearest = [...found.values()].sort((a, b) => b.weight - a.weight).slice(0, room);

  for (const { path, isFile, weight } of nearest) {
    const node = known.children(folderOf(path))?.find(({ key }) => key === path) ?? tops.get(path);
    const files = known.files(path);
    boxes.set(path, {
      key: path,
      node: node ?? {
        key: path,
        kind: isFile ? "file" : "folder",
        path,
        name: nameOf(path),
        id: known.ids.get(path),
        files: isFile ? 1 : (files?.length ?? 0),
        ...(!isFile && files === undefined && { isUncounted: true }),
        unresolved: 0,
      },
      shape: isFile ? "disc" : "land",
      home: undefined,
      hue: color(path),
      weight,
      dots: files,
      outside: true,
    });
    if (!isFile) {
      lands.push({
        key: path,
        name: nameOf(path),
        files: node?.files ?? files?.length ?? 0,
        unresolved: node?.unresolved ?? 0,
        hue: color(path),
        outside: true,
      });
    }
  }

  return found.size - nearest.length;
}

/** The files around one file. */
export function aroundScene(
  nodes: readonly MapNode[],
  edges: readonly GraphEdge[],
  hues: ReadonlyMap<string, Hue>,
  top: string,
  keep: readonly (string | undefined)[],
  isCut = false,
): Scene {
  const arrows = toArrows(nodes, edges, EVERYTHING);
  const drawn = drawnPart({ nodes: [...nodes], arrows }, keep);
  const weights = weigh(arrows);
  const position = new Map(drawn.nodes.map(({ key }, index) => [key, index]));

  return {
    kind: "around",
    top,
    boxes: new Map(
      drawn.nodes.map((node) => [
        node.key,
        {
          key: node.key,
          node,
          shape: "disc",
          home: undefined,
          hue: folderOf(node.path) === "" ? "hub" : hueOf(hues, node.path, top),
          weight: weights.get(node.key) ?? 0,
          dots: undefined,
          outside: false,
        },
      ]),
    ),
    lands: [],
    hub: drawn.nodes.find(({ steps }) => steps === 0)?.key,
    links: [],
    own: {
      nodes: drawn.nodes,
      edges: edges.flatMap((edge) => {
        const source = position.get(nodes[edge.source]?.key ?? "");
        const target = position.get(nodes[edge.target]?.key ?? "");
        return source === undefined || target === undefined ? [] : [{ ...edge, source, target }];
      }),
    },
    all: { nodes, edges },
    nodesLeftOut: drawn.nodesLeftOut,
    outsideLeftOut: 0,
    outsideNotLoaded: 0,
    isInsideCut: false,
    isPartial: isCut,
    folders: new Set(),
  };
}

/** One line of the map. Its ends are boxes, or the area that is shown. */
export interface Line extends MapArrow {
  /** Between two boxes of the same area. */
  inside: boolean;
}

export interface Lines {
  lines: Line[];
  /** Of the arrows in the list, also those of boxes that are left out. */
  leftOut: number;
  /** Within the folders that are open on the map. */
  insideLeftOut: number;
  /** From or to what lies outside of the shown folder. */
  outsideLeftOut: number;
}

/** The boxes around a box, from the box itself to the outermost area. */
function chainOf(boxes: Scene["boxes"], key: string): string[] {
  const chain = [key];
  for (let home = boxes.get(key)?.home; home !== undefined; home = boxes.get(home)?.home) {
    chain.push(home);
  }
  return chain;
}

/** What a line leads from and to, seen from the smallest area that has both ends in it. */
export function anchorsOf(scene: Scene, source: string, target: string): [string, string] {
  const a = chainOf(scene.boxes, source);
  const b = chainOf(scene.boxes, target);
  while (a.length > 1 && b.length > 1 && a.at(-1) === b.at(-1)) {
    a.pop();
    b.pop();
  }
  return [a.at(-1) ?? source, b.at(-1) ?? target];
}

/** Everything that is known between two boxes, one by one. */
function partsOf({ boxes, links }: Scene, filter: Filter, only?: string): MapArrow[] {
  const keyFor = (path: string) => boxOf(boxes, path)?.key ?? path;
  return combine(
    links.flatMap((link) => {
      const source = keyFor(link.source);
      const target = keyFor(link.target);
      return source !== target && (only === undefined || source === only || target === only)
        ? [{ ...link, source, target }]
        : [];
    }),
    filter,
  );
}

/**
 * The lines for a filter, at most as many as the map may have. Between two folders
 * there is one line, as in the list. It is split into threads if all of them come
 * from or lead to one thing, and if they are known to be all of it.
 */
export function linesOf(scene: Scene, filter: Filter): Lines {
  const { boxes, own } = scene;
  const base = toArrows(own.nodes, own.edges, filter);
  const total =
    scene.nodesLeftOut === 0
      ? base.length
      : toArrows(scene.all.nodes, scene.all.edges, filter).length;
  const kept = base.slice(0, arrowLimit(own.nodes.length));
  /** By the pair that they connect. */
  const bundles = new Map<string, { ends: [string, string]; parts: MapArrow[] }>();
  const inside: Line[] = [];

  for (const part of partsOf(scene, filter)) {
    const ends = anchorsOf(scene, part.source, part.target);
    const home = boxes.get(part.source)?.home;
    const isWhole = ends[0] === part.source && ends[1] === part.target;

    if (isWhole && home !== undefined && home !== HERE) {
      inside.push({ ...part, inside: true });
      continue;
    }

    const key = ends.join("\0");
    const bundle = bundles.get(key) ?? { ends, parts: [] };
    bundle.parts.push(part);
    bundles.set(key, bundle);
  }

  const lines: Line[] = [];
  let room = MAX_DRAWN_ARROWS - kept.length;

  /** The threads of a bundle, if they can take the place of one line. */
  const threads = (key: string, count: number | undefined): Line[] | undefined => {
    const { parts = [] } = bundles.get(key) ?? {};
    const isFan =
      parts.length <= 3 ||
      new Set(parts.map(({ source }) => source)).size === 1 ||
      new Set(parts.map(({ target }) => target)).size === 1;
    const sum = parts.reduce((all, one) => all + one.count, 0);

    if (parts.length === 0 || !isFan || parts.length - 1 > room) return undefined;
    if (count !== undefined && count !== sum) return undefined;
    room -= parts.length - 1;
    return parts.map((one) => ({ ...one, inside: false }));
  };

  for (const arrow of kept) {
    const isInside = boxes.get(arrow.source)?.home !== undefined;
    lines.push(...(threads(arrow.key, arrow.count) ?? [{ ...arrow, inside: isInside }]));
  }

  // From and to what lies outside of the shown folder: the list has it as text.
  const said = new Set(base.map(({ key }) => key));
  let outsideLeftOut = 0;
  for (const [key, { ends, parts }] of bundles) {
    const isOutside = ends.some((one) => boxes.get(one)?.outside);
    if (said.has(key) || !isOutside) continue;
    if (room <= 0) {
      outsideLeftOut += 1;
      continue;
    }
    room -= 1;
    lines.push(...(threads(key, undefined) ?? [{ ...merged(ends, parts), inside: false }]));
  }

  // Inside of open folders: the strongest first, as many as are left. Some room stays
  // for what the reader looks at.
  const insideKept = inside.slice(0, Math.max(0, room - LOOKED_AT));
  lines.push(...insideKept);

  return {
    lines,
    leftOut: total - kept.length,
    insideLeftOut: inside.length - insideKept.length,
    outsideLeftOut,
  };
}

/** Several arrows as one between two areas. */
function merged([source, target]: [string, string], bundle: readonly MapArrow[]): MapArrow {
  const kinds = new Map<MapArrow["kinds"][number]["kind"], number>();
  for (const { kinds: some } of bundle) {
    for (const { kind, count } of some) kinds.set(kind, (kinds.get(kind) ?? 0) + count);
  }
  const has = (one: MapArrow["confidence"]) => bundle.some(({ confidence }) => confidence === one);
  return {
    key: `${source}\0${target}`,
    source,
    target,
    kinds: [...kinds].map(([kind, count]) => ({ kind, count })),
    count: bundle.reduce((sum, { count }) => sum + count, 0),
    confidence: has("uncertain") ? "uncertain" : has("inferred") ? "inferred" : "detected",
  };
}

/**
 * Everything that one box is connected with, also what the map draws as one line.
 * Without a box: everything that is known between any two.
 */
export function directLines(scene: Scene, key: string | undefined, filter: Filter): MapArrow[] {
  const { nodes, edges } = scene.own;
  const own = toArrows(nodes, edges, filter).filter(
    ({ source, target }) => key === undefined || source === key || target === key,
  );
  const parts = partsOf(scene, filter, key);
  const said = new Set(own.map((one) => one.key));
  // What is known in parts is not said once more as a whole.
  const whole = new Set(
    parts.map(({ source, target }) => anchorsOf(scene, source, target).join("\0")),
  );
  return [
    ...own.filter((one) => !whole.has(one.key) || parts.some((part) => part.key === one.key)),
    ...parts.filter((one) => !said.has(one.key)),
  ];
}

export interface Ends {
  /** Paths of files, or of folders if no more is known. */
  uses: Set<string>;
  usedBy: Set<string>;
}

/** By box: everything outside of it that it uses or that uses it, on this map. */
export function endsOf(scene: Scene, filter: Filter): Map<string, Ends> {
  const all = new Map<string, Ends>([...scene.boxes.keys()].map((key) => [key, noEnds()]));
  const add = (source: string, target: string) => {
    for (const box of chainFor(scene, source)) {
      if (box !== target && !isBelow(target, box)) all.get(box)?.uses.add(target);
    }
    for (const box of chainFor(scene, target)) {
      if (box !== source && !isBelow(source, box)) all.get(box)?.usedBy.add(source);
    }
  };

  for (const link of scene.links) if (filtered(link, filter)) add(link.source, link.target);
  // What only the folder itself says.
  const known = new Set(
    scene.links.map(
      ({ source, target }) =>
        `${chainFor(scene, source).at(-1) ?? ""}\0${chainFor(scene, target).at(-1) ?? ""}`,
    ),
  );
  for (const { source, target, key } of toArrows(scene.own.nodes, scene.own.edges, filter)) {
    if (!known.has(key)) add(source, target);
  }
  return all;
}

/** For a number of "uses" or "used by": "3 files", "2 folders, 1 file": it is not always known which files of a folder. */
export function endsText({ folders, isPartial }: Scene, ends: ReadonlySet<string>): string {
  if (ends.size === 0 && isPartial) return "none of the loaded files";
  const some = [...ends].filter((path) => folders.has(path)).length;
  const files = ends.size - some;
  const text = [
    ...(some > 0 ? [count(some, "folder")] : []),
    ...(files > 0 || some === 0 ? [count(files, "file")] : []),
  ].join(", ");
  return isPartial ? `at least ${text}` : text;
}

const noEnds = (): Ends => ({ uses: new Set(), usedBy: new Set() });

/** The box of a path and the boxes around it, without the area that is shown. */
function chainFor({ boxes }: Scene, path: string): string[] {
  const box = boxOf(boxes, path);
  return box ? chainOf(boxes, box.key).filter((key) => key !== HERE) : [];
}
