import type { AffectedCode } from "./flows";
import { fileName } from "./model";

export const keyOf = ({ path, symbol }: AffectedCode) => `${path} ${symbol ?? ""}`;
export const nameOf = ({ path, symbol }: AffectedCode) => symbol ?? fileName(path);

/** The nearer part that the sentence names, if only one has this name. */
export function nearerOf(all: readonly AffectedCode[], one: AffectedCode) {
  const words = new Set(one.sentence.split(/[^\p{L}\p{N}_$]+/u));
  const named = all.filter(
    ({ distance, symbol }) => distance === one.distance - 1 && symbol !== null && words.has(symbol),
  );
  return named.length === 1 ? named[0] : undefined;
}

export interface Dot {
  key: string;
  one: AffectedCode;
  x: number;
  y: number;
  /** The nearer dot that it uses, if the sentence says it clearly. */
  from: string | undefined;
}

/**
 * The further, the less sure. What uses a dot stands behind it: every dot gets as much of the
 * circle as the parts that hang on it need.
 */
export function ringsOf(
  affected: readonly AffectedCode[],
  most: number,
): { dots: Dot[]; rings: number[] } {
  const count = Math.max(1, ...affected.map(({ distance }) => distance));
  const step = most / count;
  const children = new Map<string, AffectedCode[]>();
  const from = new Map<string, string>();
  for (const one of affected) {
    const nearer = one.distance > 1 ? nearerOf(affected, one) : undefined;
    const parent = nearer ? keyOf(nearer) : "";
    if (nearer) from.set(keyOf(one), parent);
    children.set(parent, [...(children.get(parent) ?? []), one]);
  }
  const weight = (one: AffectedCode): number =>
    Math.max(
      1,
      (children.get(keyOf(one)) ?? []).reduce((sum, child) => sum + weight(child), 0),
    );
  const dots: Dot[] = [];
  const put = (all: readonly AffectedCode[], start: number, size: number) => {
    const total = all.reduce((sum, one) => sum + weight(one), 0);
    let at = start;
    for (const one of all) {
      const own = (weight(one) / total) * size;
      const angle = at + own / 2;
      const radius = Math.max(1, one.distance) * step;
      dots.push({
        key: keyOf(one),
        one,
        x: Math.cos(angle) * radius,
        y: Math.sin(angle) * radius,
        from: from.get(keyOf(one)),
      });
      put(children.get(keyOf(one)) ?? [], at, own);
      at += own;
    }
  };
  put(children.get("") ?? [], -Math.PI / 2, 2 * Math.PI);
  return { dots, rings: Array.from({ length: count }, (_, i) => (i + 1) * step) };
}

/** Next to its dot, where it covers the fewest others. */
export function labelPlace(
  dot: Dot,
  width: number,
  dots: readonly Dot[],
  half: number,
): { x: number; y: number } {
  const beside = width / 2 + 20;
  const places = [
    { x: dot.x, y: dot.y + 32 },
    { x: dot.x, y: dot.y - 32 },
    { x: dot.x + beside, y: dot.y },
    { x: dot.x - beside, y: dot.y },
  ].map(({ x, y }) => ({
    x: Math.max(-half + width / 2 + 4, Math.min(half - width / 2 - 4, x)),
    y: Math.max(-half + 17, Math.min(half - 17, y)),
  }));
  const covers = (place: { x: number; y: number }) =>
    dots.filter(
      ({ x, y }) => Math.abs(x - place.x) < width / 2 + 9 && Math.abs(y - place.y) < 13 + 9,
    ).length + (Math.hypot(place.x, place.y) < 40 ? 1 : 0);
  return places.reduce((best, one) => (covers(one) < covers(best) ? one : best));
}
