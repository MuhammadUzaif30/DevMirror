import type {
  AnalysisGraphResponse,
  AnalysisNeighborsResponse,
  Confidence,
  GraphEdge,
  OutsideLink,
  RelationType,
} from "@devmirror/shared";

/** One box of the map, and one entry of the list. */
export interface MapNode {
  key: string;
  kind: "folder" | "file";
  /** Untrusted text from the repository, like `name`: show it with displayText only. */
  path: string;
  /** The path without the folder that is shown. */
  name: string;
  /** Files only. */
  id: string | undefined;
  /** Around a file: how many steps away this one is. */
  steps?: number;
  /** In a folder and below. */
  files: number;
  /** A folder of which only the name is known: `files` says nothing then. */
  isUncounted?: boolean;
  unresolved: number;
}

/** Everything between two boxes in one direction. */
export interface MapArrow {
  key: string;
  /** Keys of nodes: `source` uses `target`. */
  source: string;
  target: string;
  /** In the order of KINDS. */
  kinds: { kind: Kind; count: number }[];
  count: number;
  /** The lowest of all that it stands for. */
  confidence: Confidence;
}

export interface MapModel {
  nodes: MapNode[];
  arrows: MapArrow[];
}

/** The six stored types, in the words and groups that the page uses. */
export const KINDS = [
  { kind: "imports", label: "Imports", types: ["IMPORTS", "RE_EXPORTS"] },
  { kind: "calls", label: "Calls", types: ["CALLS"] },
  { kind: "extends", label: "Extends", types: ["EXTENDS", "IMPLEMENTS"] },
  { kind: "handles", label: "Handles routes", types: ["HANDLES"] },
] as const satisfies readonly { kind: string; label: string; types: readonly RelationType[] }[];
export type Kind = (typeof KINDS)[number]["kind"];

/** From the surest to the least sure. */
export const CONFIDENCE_ORDER = ["detected", "inferred", "uncertain"] as const;

export interface Filter {
  kinds: ReadonlySet<Kind>;
  confidences: ReadonlySet<Confidence>;
}

export const EVERYTHING: Filter = {
  kinds: new Set(KINDS.map(({ kind }) => kind)),
  confidences: new Set(CONFIDENCE_ORDER),
};

export const isEverything = ({ kinds, confidences }: Filter) =>
  kinds.size === KINDS.length && confidences.size === CONFIDENCE_ORDER.length;

const kindOf = (type: RelationType): Kind =>
  KINDS.find(({ types }) => (types as readonly RelationType[]).includes(type))?.kind ?? "imports";

/** What is left of combined relationships: nothing, or how many and how sure. */
export function filtered(
  { type, counts }: Pick<GraphEdge, "type" | "counts">,
  { kinds, confidences }: Filter,
): { kind: Kind; count: number; confidence: Confidence } | undefined {
  const kind = kindOf(type);
  const left = CONFIDENCE_ORDER.filter((one) => confidences.has(one) && counts[one] > 0);
  const confidence = left.at(-1);

  return kinds.has(kind) && confidence !== undefined
    ? { kind, count: left.reduce((sum, one) => sum + counts[one], 0), confidence }
    : undefined;
}

export const lowestOf = (a: Confidence, b: Confidence): Confidence =>
  CONFIDENCE_ORDER.indexOf(a) > CONFIDENCE_ORDER.indexOf(b) ? a : b;

export function toNodes({ nodes, within }: AnalysisGraphResponse): MapNode[] {
  return nodes.map((node) => ({
    key: node.path,
    kind: node.kind,
    path: node.path,
    name: within === "" ? node.path : node.path.slice(within.length + 1),
    id: node.kind === "file" ? node.id : undefined,
    files: node.kind === "folder" ? node.files : 1,
    unresolved: node.unresolved,
  }));
}

/** The files around one file, which has 0 steps. */
export function toNeighbors({ nodes }: AnalysisNeighborsResponse): MapNode[] {
  return nodes.map(({ id, path, depth, unresolved }) => ({
    key: path,
    kind: "file",
    path,
    name: path,
    id,
    steps: depth,
    files: 1,
    unresolved,
  }));
}

/** Relationships of one type between two paths, as one answer of the API has them. */
export interface Link extends Pick<GraphEdge, "type" | "counts"> {
  source: string;
  target: string;
}

/** One arrow for each direction between two boxes, the strongest first. */
export function combine(links: readonly Link[], filter: Filter): MapArrow[] {
  const arrows = new Map<string, MapArrow>();

  for (const link of links) {
    const { source, target } = link;
    const left = filtered(link, filter);

    if (!left) continue;

    // No path holds this character: the scanner refuses such names.
    const key = `${source}\0${target}`;
    const arrow = arrows.get(key);

    if (!arrow) {
      arrows.set(key, {
        key,
        source,
        target,
        kinds: [{ kind: left.kind, count: left.count }],
        count: left.count,
        confidence: left.confidence,
      });
      continue;
    }

    const same = arrow.kinds.find(({ kind }) => kind === left.kind);
    if (same) same.count += left.count;
    else arrow.kinds.push({ kind: left.kind, count: left.count });
    arrow.count += left.count;
    arrow.confidence = lowestOf(arrow.confidence, left.confidence);
  }

  const order = (kind: Kind) => KINDS.findIndex((one) => one.kind === kind);

  for (const arrow of arrows.values()) {
    arrow.kinds.sort((a, b) => order(a.kind) - order(b.kind));
  }

  return [...arrows.values()].sort(
    (a, b) => b.count - a.count || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );
}

export const toArrows = (
  nodes: readonly MapNode[],
  edges: readonly GraphEdge[],
  filter: Filter,
): MapArrow[] =>
  combine(
    edges.flatMap(({ source, target, type, counts }) => {
      const from = nodes[source]?.key;
      const to = nodes[target]?.key;
      return from === undefined || to === undefined
        ? []
        : [{ source: from, target: to, type, counts }];
    }),
    filter,
  );

export const graphUrl = (runId: string, within: string) =>
  `/api/v1/analysis/${runId}/graph?${new URLSearchParams({ level: "folder", within })}`;

/** The API's limits for one answer: what `truncated` can be about. */
export const LOADED_NODES = 500;
export const LOADED_EDGES = 2_000;

export const wasCut = ({
  truncated,
  nodes,
  edges,
}: {
  truncated: boolean;
  nodes: readonly unknown[];
  edges: readonly unknown[];
}) => ({
  nodes: truncated && nodes.length >= LOADED_NODES,
  edges: truncated && edges.length >= LOADED_EDGES,
});

/** Files outside of the folder, each with what connects it to the boxes. */
export interface OutsideFile {
  fileId: string;
  path: string;
  uses: number;
  usedBy: number;
  confidence: Confidence;
}

export function outsideFiles(links: readonly OutsideLink[], filter: Filter): OutsideFile[] {
  const files = new Map<string, OutsideFile>();

  for (const link of links) {
    const left = filtered(link, filter);
    if (!left) continue;

    const file = files.get(link.fileId) ?? {
      fileId: link.fileId,
      path: link.path,
      uses: 0,
      usedBy: 0,
      confidence: left.confidence,
    };
    if (link.direction === "out") file.usedBy += left.count;
    else file.uses += left.count;
    file.confidence = lowestOf(file.confidence, left.confidence);
    files.set(link.fileId, file);
  }

  return [...files.values()].sort(
    (a, b) => b.uses + b.usedBy - (a.uses + a.usedBy) || (a.path < b.path ? -1 : 1),
  );
}

export const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));

/**
 * The folder to go on to if there is nothing to choose here: a single folder,
 * and no arrow that would say something about it.
 */
export function onlyFolder({ nodes, edges }: AnalysisGraphResponse): string | undefined {
  const folders = nodes.filter(({ kind }) => kind === "folder");
  return folders.length === 1 && edges.length === 0 ? folders[0]?.path : undefined;
}
