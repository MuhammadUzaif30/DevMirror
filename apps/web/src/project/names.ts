/** Where a text is, on the page: its middle and its size. */
export interface Area {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface NameInput {
  key: string;
  /** Its dot. */
  x: number;
  y: number;
  r: number;
  /** The size of the text. */
  w: number;
  h: number;
  /** The territory of the dot: the name stays in it, if it can. */
  home?: Area;
}

export interface Name extends Area {
  /** Which of the places around the dot it has. */
  spot: number;
  /** So far away that a thin line leads to its dot. */
  isFar: boolean;
}

/** With more connections than these, names would only be a mess. */
export const FEW = 14;
/** Between two texts. */
const AIR = 3;

/** Around the dot: right and left by this part, down and up by that. */
const WAYS = [
  [0, 1],
  [0, -1],
  [1, 0],
  [-1, 0],
  [1, 1],
  [-1, 1],
  [1, -1],
  [-1, -1],
  [0.4, 1],
  [-0.4, 1],
  [0.4, -1],
  [-0.4, -1],
] as const;
const STEPS = [0, 13, 27, 42, 60];

export const touches = (a: Area, b: Area, air = 0) =>
  Math.abs(a.x - b.x) < (a.w + b.w) / 2 + air && Math.abs(a.y - b.y) < (a.h + b.h) / 2 + air;

const isInside = (a: Area, b: Area) =>
  Math.abs(a.x - b.x) <= (b.w - a.w) / 2 && Math.abs(a.y - b.y) <= (b.h - a.h) / 2;

function placeAt({ x, y, r, w, h }: NameInput, spot: number): Area {
  const [dx, dy] = WAYS[spot % WAYS.length] as (typeof WAYS)[number];
  const step = STEPS[Math.floor(spot / WAYS.length)] ?? 0;
  const isCorner = Math.abs(dx) === 1 && dy !== 0;
  const near = isCorner ? r * 0.7 + 1 : r + 5;
  return {
    x: x + (Math.abs(dx) === 1 ? dx * (near + step + w / 2) : dx * w),
    y: y + dy * (near + (isCorner ? step * 0.7 : step) + h / 2),
    w,
    h,
  };
}

/** From the edge of a dot to a text. */
const gapTo = (name: Area, x: number, y: number, r: number) =>
  Math.hypot(
    Math.max(0, Math.abs(name.x - x) - name.w / 2),
    Math.max(0, Math.abs(name.y - y) - name.h / 2),
  ) - r;
/** Another dot as near as this would look as if the name were its own. */
const CLEAR = 4;
const isUnclear = (name: Area, { x, y, r }: NameInput, others: readonly Area[]) => {
  const own = gapTo(name, x, y, r) + CLEAR;
  return others.some((other) => gapTo(name, other.x, other.y, other.w / 2) < own);
};

/** Points on the way from a dot to its name. */
const wayTo = ({ x, y }: NameInput, name: Area): Area[] =>
  [0.3, 0.45, 0.6, 0.75].map((part) => ({
    x: x + (name.x - x) * part,
    y: y + (name.y - y) * part,
    w: 1,
    h: 1,
  }));

/**
 * A place for every name, next to its dot, where it covers no other text and no dot that
 * lights up. `quiet` are the other dots: better not on them, but it does no harm.
 * Undefined if there is no room for all of them: some names without the others would only
 * raise questions.
 */
export function placeNames(
  names: readonly NameInput[],
  blocked: readonly Area[],
  quiet: readonly Area[],
  window: Area,
  before: ReadonlyMap<string, Name> = new Map(),
): Map<string, Name> | undefined {
  const dots = names.map(({ key, x, y, r }) => ({ key, x, y, w: 2 * r, h: 2 * r }));
  let order = names;

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const placed = new Map<string, Name>();
    const ways: Area[] = [];
    let failed: NameInput | undefined;

    for (const name of order) {
      let best: Name | undefined;
      let least = Infinity;
      for (let spot = 0; spot < WAYS.length * STEPS.length; spot += 1) {
        const step = Math.floor(spot / WAYS.length);
        // It stays where it was, unless another place is clearly better.
        const kept = before.get(name.key)?.spot === spot ? -2.5 : 0;
        const cost = step * 3 + (spot % WAYS.length) * 0.12 + kept;
        if (cost >= least) continue;
        const area = placeAt(name, spot);
        if (!isInside(area, window)) continue;
        if (blocked.some((one) => touches(area, one, AIR))) continue;
        if (dots.some((one) => one.key !== name.key && touches(area, one, 1))) continue;
        if (ways.some((one) => touches(area, one, 1))) continue;
        const others = [...placed.values()];
        if (others.some((one) => touches(area, one, AIR))) continue;
        const isFar = step > 1;
        if (isFar && wayTo(name, area).some((one) => others.some((other) => touches(one, other))))
          continue;
        const total =
          cost +
          quiet.filter((one) => touches(area, one)).length * 0.8 +
          (isUnclear(
            area,
            name,
            dots.filter(({ key }) => key !== name.key),
          )
            ? 3
            : 0) +
          (name.home && !isInside(area, name.home) ? 5 : 0);
        if (total >= least) continue;
        least = total;
        best = { ...area, spot, isFar };
      }
      if (!best) {
        failed = name;
        break;
      }
      placed.set(name.key, best);
      if (best.isFar) ways.push(...wayTo(name, best));
    }
    if (!failed) return placed;
    // The one without a place chooses first the next time.
    if (order[0] === failed) return undefined;
    order = [failed, ...order.filter((one) => one !== failed)];
  }
  return undefined;
}

/**
 * For names that are always there, the most important one first. Here, one without a good place
 * is left out: nobody asked for it, and pointing at its dot shows it. The next one of its
 * territory has a chance then. All of them stay inside of their territory, and each is clearly
 * nearer to its own dot than to any other.
 */
export function placeSome(
  names: readonly (NameInput & { land: string })[],
  blocked: readonly Area[],
  /** All of them, also those without a name: none is covered. */
  dots: readonly (Area & { key: string })[],
  window: Area,
  /** How many in one territory, and in all. */
  most: { land: number; all: number },
  before: ReadonlyMap<string, number> = new Map(),
): Map<string, Name> {
  const placed = new Map<string, Name>();
  const counts = new Map<string, number>();
  for (const name of names) {
    const others = dots.filter(({ key }) => key !== name.key);
    const count = counts.get(name.land) ?? 0;
    if (placed.size >= most.all) break;
    if (count >= most.land) continue;
    let best: Name | undefined;
    let least = Infinity;
    for (let spot = 0; spot < WAYS.length * 2; spot += 1) {
      const step = Math.floor(spot / WAYS.length);
      const kept = before.get(name.key) === spot ? -2.5 : 0;
      const cost = step * 3 + (spot % WAYS.length) * 0.12 + kept;
      if (cost >= least) continue;
      const area = placeAt(name, spot);
      if (!isInside(area, window) || (name.home && !isInside(area, name.home))) continue;
      if (blocked.some((one) => touches(area, one, AIR))) continue;
      if (others.some((one) => touches(area, one, 1)) || isUnclear(area, name, others)) continue;
      if ([...placed.values()].some((one) => touches(area, one, AIR * 2))) continue;
      least = cost;
      best = { ...area, spot, isFar: false };
    }
    if (!best) continue;
    placed.set(name.key, best);
    counts.set(name.land, count + 1);
  }
  return placed;
}
