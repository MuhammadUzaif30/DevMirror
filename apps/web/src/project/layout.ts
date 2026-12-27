import type { LandKey } from "./model";

/** A territory: its middle and its size. Its name stands above it. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Room for its name: above it, or left of it. */
  head?: number;
  side?: number;
}

/** Where territories may be. */
export interface Frame {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The room that a name needs above its territory. */
export const HEAD = 62;
/** Shared has it on the left: lines come from above. */
export const SIDE = 150;
const GAP = 22;
const ROW = ["pages", "api", "controllers", "services", "models"] as const;
/** Not quite in a line, like islands. */
const SWAY: Record<(typeof ROW)[number], number> = {
  pages: -16,
  api: 22,
  controllers: -26,
  services: 18,
  models: -10,
};

export const clamp = (value: number, least: number, most: number) =>
  Math.max(least, Math.min(most, value));

export function widthsFor({ left, right }: Frame, open: LandKey | undefined) {
  const width = right - left;
  const large = clamp(width * 0.31, 316, 460);
  const isRow = open !== undefined && open !== "shared";
  const rest = isRow ? (width - large - 4 * (width < 1150 ? 24 : 34)) / 4 : (width - 4 * 48) / 5;
  return { open: large, closed: clamp(rest, 104, 236) };
}

/** Each in its place, from left to right in the order of a request, Shared below. */
export function homes(
  frame: Frame,
  sizes: ReadonlyMap<LandKey, { w: number; h: number }>,
  isSharedOpen: boolean,
): Map<LandKey, Box> {
  const boxes = new Map<LandKey, Box>();
  const row = ROW.flatMap((key) => {
    const size = sizes.get(key);
    return size ? [{ key, ...size }] : [];
  });
  const shared = sizes.get("shared");
  const width = frame.right - frame.left;
  const total = row.reduce((sum, { w }) => sum + w, 0);
  const gap = row.length > 1 ? Math.min(90, (width - total) / (row.length - 1)) : 0;
  let x = frame.left + (width - total - gap * (row.length - 1)) / 2;
  const below = shared ? shared.h + 30 : 0;
  const middle = (frame.top + HEAD + frame.bottom - below) / 2;

  for (const { key, w, h } of row) {
    const lowest = frame.bottom - h / 2;
    const y = isSharedOpen ? frame.top + HEAD + h / 2 : middle + SWAY[key];
    boxes.set(key, { x: x + w / 2, y: clamp(y, frame.top + HEAD + h / 2, lowest), w, h });
    x += w + gap;
  }
  if (shared) {
    boxes.set("shared", {
      x: (frame.left + SIDE * 0.5 + frame.right) / 2,
      y: frame.bottom - shared.h / 2,
      ...shared,
      head: 0,
      side: SIDE,
    });
  }
  return boxes;
}

export function inside(frame: Frame, box: Box): Box {
  const { x, y, w, h, head = HEAD, side = 0 } = box;
  const [left, top] = [frame.left + side + w / 2, frame.top + head + h / 2];
  return {
    ...box,
    x: clamp(x, left, Math.max(left, frame.right - w / 2)),
    y: clamp(y, top, Math.max(top, frame.bottom - h / 2)),
  };
}

function pushApart<K>(boxes: ReadonlyMap<K, Box>, held: ReadonlySet<K>, frame: Frame): Map<K, Box> {
  const all = [...boxes].map(([key, box]) => ({
    key,
    isHeld: held.has(key),
    ...(held.has(key) ? box : inside(frame, box)),
  }));

  for (let round = 0; round < 120; round += 1) {
    let isMoved = false;
    for (let i = 0; i < all.length; i += 1) {
      for (let j = i + 1; j < all.length; j += 1) {
        const [a, b] = [all[i] as (typeof all)[number], all[j] as (typeof all)[number]];
        if (a.isHeld && b.isHeld) continue;
        // With their names.
        const [ah, bh, as, bs] = [a.head ?? HEAD, b.head ?? HEAD, a.side ?? 0, b.side ?? 0];
        const dx = b.x - bs / 2 - (a.x - as / 2);
        const dy = b.y - bh / 2 - (a.y - ah / 2);
        const ox = (a.w + as + b.w + bs) / 2 + GAP - Math.abs(dx);
        const oy = (a.h + ah + b.h + bh) / 2 + 10 - Math.abs(dy);
        if (ox <= 0.5 || oy <= 0.5) continue;
        isMoved = true;
        const share = a.isHeld ? 0 : b.isHeld ? 1 : 0.5;
        const [toRight, toBottom] = [dx < 0 ? -1 : 1, dy < 0 ? -1 : 1];
        // At the edge of the window there is no room: then they pass each other the other way.
        const isTight = (axis: "x" | "y", way: number, by: number) => {
          const free = (box: (typeof all)[number], to: number) => {
            if (box.isHeld) return 0;
            const far = inside(frame, { ...box, [axis]: to * 1e6 });
            return Math.max(0, (far[axis] - box[axis]) * to);
          };
          return free(a, -way) + free(b, way) < by - 0.5;
        };
        const [tightX, tightY] = [isTight("x", toRight, ox), isTight("y", toBottom, oy)];
        if (tightX === tightY ? ox < oy : tightY) {
          a.x -= ox * toRight * share;
          b.x += ox * toRight * (1 - share);
        } else {
          a.y -= oy * toBottom * share;
          b.y += oy * toBottom * (1 - share);
        }
      }
    }
    for (const box of all) if (!box.isHeld) Object.assign(box, inside(frame, box));
    if (!isMoved) break;
  }
  return new Map(all.map(({ key, x, y }) => [key, { ...(boxes.get(key) as Box), x, y }]));
}

const isFree = (boxes: ReadonlyMap<unknown, Box>) => {
  const all = [...boxes.values()].map(({ x, y, w, h, head = HEAD, side = 0 }) => ({
    left: x - w / 2 - side,
    right: x + w / 2,
    top: y - h / 2 - head,
    bottom: y + h / 2,
  }));
  return all.every((a, i) =>
    all
      .slice(i + 1)
      .every(
        (b) => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top,
      ),
  );
};

/**
 * Moves territories apart until none covers another. What is held stays where it is,
 * except where the others have no room to go to.
 */
export function makeRoom<K>(
  boxes: ReadonlyMap<K, Box>,
  held: ReadonlySet<K>,
  frame: Frame,
): Map<K, Box> {
  const moved = pushApart(boxes, held, frame);
  return held.size === 0 || isFree(moved) ? moved : pushApart(moved, new Set(), frame);
}

const GOLDEN_ANGLE = 2.39996;

export interface Dot {
  key: string;
  r: number;
  /** Where the user put it, in thousandths of the territory. */
  own: { x: number; y: number } | null;
}

/** Spreads the shapes of a closed territory evenly, the first one in the middle. */
export function spread(
  dots: readonly Dot[],
  w: number,
  h: number,
): Map<string, { x: number; y: number }> {
  const [a, b] = [w / 2 - 26, h / 2 - 26];
  const all = dots.map(({ key, r, own }, i) => {
    const far = dots.length === 1 ? 0 : Math.sqrt((i + 0.5) / dots.length);
    const angle = i * GOLDEN_ANGLE + 0.6;
    return own
      ? { key, r, isHeld: true, x: (own.x / 1000 - 0.5) * w, y: (own.y / 1000 - 0.5) * h }
      : { key, r, isHeld: false, x: Math.cos(angle) * a * far, y: Math.sin(angle) * b * far };
  });
  for (let round = 0; round < 40; round += 1) {
    for (let i = 0; i < all.length; i += 1) {
      for (let j = i + 1; j < all.length; j += 1) {
        const [one, two] = [all[i] as (typeof all)[number], all[j] as (typeof all)[number]];
        const dx = two.x - one.x || 0.1;
        const dy = two.y - one.y || 0.1;
        const far = Math.hypot(dx, dy);
        const lacking = one.r + two.r + 9 - far;
        if (lacking <= 0) continue;
        const share = one.isHeld ? (two.isHeld ? 0.5 : 0) : two.isHeld ? 1 : 0.5;
        one.x -= (dx / far) * lacking * share;
        one.y -= (dy / far) * lacking * share;
        two.x += (dx / far) * lacking * (1 - share);
        two.y += (dy / far) * lacking * (1 - share);
      }
    }
    for (const dot of all) {
      // Not over the edge.
      const over = Math.hypot(dot.x / (a + 6), dot.y / (b + 6));
      if (over > 1) {
        dot.x /= over;
        dot.y /= over;
      }
    }
  }
  return new Map(all.map(({ key, x, y }) => [key, { x, y }]));
}

/** In lines, for the shapes that are not named now. */
export function lineUp(keys: readonly string[], w: number): Map<string, { x: number; y: number }> {
  const inLine = Math.max(1, Math.floor((w - 60) / 13));
  const lines = Math.ceil(keys.length / inLine);
  return new Map(
    keys.map((key, i) => {
      const line = Math.floor(i / inLine);
      const n = line === lines - 1 ? keys.length - line * inLine : inLine;
      return [key, { x: ((i % inLine) - (n - 1) / 2) * 13, y: (line - (lines - 1) / 2) * 12 }];
    }),
  );
}
