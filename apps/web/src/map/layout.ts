import type { MapModel, MapNode } from "./model";

/** What is drawn of a model; the list always has all of it. */
export interface Drawn extends MapModel {
  nodesLeftOut: number;
  arrowsLeftOut: number;
}

/** More is neither quick nor readable. */
export const MAX_DRAWN_NODES = 120;
export const MAX_DRAWN_ARROWS = 300;
/** Where nearly everything uses everything, all arrows together would only be a knot. */
const ARROWS_PER_BOX = 3;
const ALWAYS_DRAWN_ARROWS = 60;

/** How many arrows between the boxes of one folder. */
export const arrowLimit = (boxes: number) =>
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
