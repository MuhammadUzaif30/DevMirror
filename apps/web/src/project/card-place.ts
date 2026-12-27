import { type Frame, clamp } from "./layout";

interface Size {
  width: number;
  height: number;
}

interface Point {
  x: number;
  y: number;
}

/** What is on the map, as it is seen on the page. */
export interface Around {
  /** What could be affected: this is what the user wants to see. */
  affected: readonly Frame[];
  /** Everything else that would be a pity to cover. */
  others: readonly Frame[];
  /** Along the lines that turn red. */
  lines: readonly Point[];
  /** The shape that breaks. */
  from: Point;
}

/** To the edges of the map. */
export const EDGE = 8;
/** Between the card and what it must not cover. */
const AIR = 10;
const STEP = 16;

const shared = (a: Frame, b: Frame, air = 0) =>
  Math.max(0, Math.min(a.right, b.right + air) - Math.max(a.left, b.left - air)) *
  Math.max(0, Math.min(a.bottom, b.bottom + air) - Math.max(a.top, b.top - air));

/** All of the card stays on the map. */
export const inside = ({ x, y }: Point, card: Size, map: Size): Point => ({
  x: clamp(x, EDGE, Math.max(EDGE, map.width - card.width - EDGE)),
  y: clamp(y, EDGE, Math.max(EDGE, map.height - card.height - EDGE)),
});

/** Where the card hides the least. It is free if nothing affected is under it. */
export function spotFor(
  card: Size,
  map: Size,
  { affected, others, lines, from }: Around,
): Point & { isFree: boolean } {
  let best = { ...inside({ x: 0, y: 0 }, card, map), isFree: false };
  let least = Infinity;
  const last = inside({ x: Infinity, y: Infinity }, card, map);
  const steps = (to: number) => [
    ...Array.from({ length: Math.ceil((to - EDGE) / STEP) }, (_, i) => EDGE + i * STEP),
    to,
  ];
  for (const x of steps(last.x)) {
    for (const y of steps(last.y)) {
      const own = { left: x, top: y, right: x + card.width, bottom: y + card.height };
      const hidden = affected.reduce((sum, one) => sum + shared(own, one, AIR), 0);
      const cost =
        hidden * 50 +
        others.reduce((sum, one) => sum + shared(own, one), 0) +
        lines.filter(
          (one) => one.x > own.left && one.x < own.right && one.y > own.top && one.y < own.bottom,
        ).length *
          4000 +
        // Of two equal places, the nearer one.
        Math.hypot(x + card.width / 2 - from.x, y + card.height / 2 - from.y) * 10;
      if (cost >= least) continue;
      least = cost;
      best = { x, y, isFree: hidden === 0 };
    }
  }
  return best;
}
