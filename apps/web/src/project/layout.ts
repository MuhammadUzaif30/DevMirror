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
/** Shared UI has it on the left: lines come from above. */
export const SIDE = 150;
const GAP = 22;
const ROW = ["pages", "api", "server", "checks", "controllers", "services", "models"] as const;
/** Not quite in a line, like islands. */
const SWAY: Record<(typeof ROW)[number], number> = {
  pages: -16,
  api: 20,
  server: -14,
  checks: -24,
  controllers: 16,
  services: -20,
  models: 12,
};

export const clamp = (value: number, least: number, most: number) =>
  Math.max(least, Math.min(most, value));

/** How much of the width one of them may have, by how many stand in the row. */
const SHARES = [0.4, 0.4, 0.29, 0.25, 0.195, 0.165];

/**
 * On a very large screen they grow, too: otherwise they are lost in it. A project with fewer
 * kinds of parts has larger territories, and not an empty half of the window.
 */
export const widthFor = ({ left, right }: Frame, inRow = 6) => {
  const width = right - left;
  const n = Math.max(1, inRow);
  return clamp((width - (n - 1) * 44) / n, 104, Math.max(236, width * (SHARES[n] ?? 0.135)));
};

/** Each in its place, from left to right in the order of a request, Shared UI below. */
export function homes(
  frame: Frame,
  sizes: ReadonlyMap<LandKey, { w: number; h: number }>,
): Map<LandKey, Box> {
  const boxes = new Map<LandKey, Box>();
  const row = ROW.flatMap((key) => {
    const size = sizes.get(key);
    return size ? [{ key, ...size }] : [];
  });
  const shared = sizes.get("shared");
  const width = frame.right - frame.left;
  const total = row.reduce((sum, { w }) => sum + w, 0);
  const gap =
    row.length > 1
      ? Math.min(
          row.length < 6 ? Math.max(90, width * 0.115) : 90,
          (width - total) / (row.length - 1),
        )
      : 0;
  let x = frame.left + (width - total - gap * (row.length - 1)) / 2;
  const below = shared ? shared.h + 30 : 0;
  const middle = (frame.top + HEAD + frame.bottom - below) / 2;

  for (const { key, w, h } of row) {
    const lowest = frame.bottom - h / 2;
    boxes.set(key, {
      x: x + w / 2,
      y: clamp(middle + SWAY[key], frame.top + HEAD + h / 2, lowest),
      w,
      h,
    });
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

/** Above the open territory, and above the small ones next to it. */
export const OPEN_HEAD = 44;
const SMALL_HEAD = 28;

/**
 * One territory open: it covers most of the window. What comes before it in a request is
 * on its left, what comes after it on its right, so that the lines still tell the story.
 */
export function around(frame: Frame, lands: readonly LandKey[], open: LandKey): Map<LandKey, Box> {
  const row: LandKey[] = lands.filter((land) => land !== "shared");
  const at = open === "shared" ? Math.ceil(row.length / 2) : row.indexOf(open);
  const before = row.slice(0, at);
  const after = row.slice(open === "shared" ? at : at + 1);
  if (open !== "shared" && lands.includes("shared")) {
    (before.length < after.length ? before : after).push("shared");
  }
  const width = frame.right - frame.left;
  // In a narrow window they need a larger share: their names have to be readable.
  const small = clamp(Math.max(width * 0.125, Math.min(168, width * 0.17)), 128, 230);
  const gap = clamp(width * 0.032, 34, 64);
  const boxes = new Map<LandKey, Box>();
  const column = (keys: readonly LandKey[], x: number) => {
    const each = (frame.bottom - frame.top) / Math.max(1, keys.length);
    const h = clamp(each - SMALL_HEAD - 14, 54, 190);
    keys.forEach((key, i) => {
      const y = frame.top + each * (i + 0.5) + SMALL_HEAD / 2;
      boxes.set(key, { x, y, w: small, h, head: SMALL_HEAD });
    });
  };
  column(before, frame.left + small / 2);
  column(after, frame.right - small / 2);
  const left = frame.left + (before.length > 0 ? small + gap : 0);
  const right = frame.right - (after.length > 0 ? small + gap : 0);
  const h = Math.max(120, frame.bottom - frame.top - OPEN_HEAD);
  boxes.set(open, {
    x: (left + right) / 2,
    y: frame.bottom - h / 2,
    w: right - left,
    h,
    head: OPEN_HEAD,
  });
  return boxes;
}

/** All of them, with their names. */
export function boundsOf(boxes: Iterable<Box>): Frame | undefined {
  let all: Frame | undefined;
  for (const { x, y, w, h, head = HEAD, side = 0 } of boxes) {
    const own = {
      left: x - w / 2 - side,
      top: y - h / 2 - head,
      right: x + w / 2,
      bottom: y + h / 2,
    };
    all = all
      ? {
          left: Math.min(all.left, own.left),
          top: Math.min(all.top, own.top),
          right: Math.max(all.right, own.right),
          bottom: Math.max(all.bottom, own.bottom),
        }
      : own;
  }
  return all;
}

/**
 * Moves territories apart until none covers another. What is held stays where it is. There
 * is no edge: the map goes on in every direction.
 */
export function makeRoom<K>(boxes: ReadonlyMap<K, Box>, held?: K): Map<K, Box> {
  const all = [...boxes].map(([key, box]) => ({ key, ...box }));

  for (let round = 0; round < 80; round += 1) {
    let isMoved = false;
    for (let i = 0; i < all.length; i += 1) {
      for (let j = i + 1; j < all.length; j += 1) {
        const [a, b] = [all[i] as (typeof all)[number], all[j] as (typeof all)[number]];
        // With their names.
        const [ah, bh, as, bs] = [a.head ?? HEAD, b.head ?? HEAD, a.side ?? 0, b.side ?? 0];
        const dx = b.x - bs / 2 - (a.x - as / 2);
        const dy = b.y - bh / 2 - (a.y - ah / 2);
        const ox = (a.w + as + b.w + bs) / 2 + GAP - Math.abs(dx);
        const oy = (a.h + ah + b.h + bh) / 2 + 10 - Math.abs(dy);
        if (ox <= 0.5 || oy <= 0.5) continue;
        isMoved = true;
        const share = a.key === held ? 0 : b.key === held ? 1 : 0.5;
        if (ox < oy) {
          const way = dx < 0 ? -ox : ox;
          a.x -= way * share;
          b.x += way * (1 - share);
        } else {
          const way = dy < 0 ? -oy : oy;
          a.y -= way * share;
          b.y += way * (1 - share);
        }
      }
    }
    if (!isMoved) break;
  }
  return new Map(all.map(({ key, x, y }) => [key, { ...(boxes.get(key) as Box), x, y }]));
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
