import { type AreaKey, type Journey, type Place, HANDLER, LOST } from "./journey";

/**
 * Where everything stands. The server is read like a text: from left to right, line by line.
 * Lines run between the rows, never through a shape, and the way back has a lane of its own.
 */

export interface Metrics {
  /** Of a shape. */
  w: number;
  h: number;
  /** Of a shape in the browser: its names are longer. */
  browserW: number;
  /** Between two shapes in a row. */
  gapX: number;
  /** Between two rows: the lanes run here. */
  gapY: number;
  columns: number;
}

export const DETAILED: Metrics = { w: 184, h: 44, browserW: 228, gapX: 28, gapY: 24, columns: 3 };
export const SIMPLE: Metrics = { w: 244, h: 62, browserW: 244, gapX: 28, gapY: 30, columns: 1 };

/** As many columns as make the picture largest: few are too high, many are too wide. */
export function columnsFor(journey: Journey, width: number, height: number): number {
  const sizeOf = (columns: number) => {
    const all = layoutOf(journey, { ...DETAILED, columns });
    const { gapY, h } = DETAILED;
    return Math.min(1.1, width / all.width, height / (HEAD + all.rows * (h + gapY)));
  };
  return [2, 3, 4, 5].reduce((best, one) => (sizeOf(one) > sizeOf(best) + 0.02 ? one : best));
}

/** Above the first row: the names of the areas. */
export const HEAD = 62;

/** Between the edge of an area and its shapes. */
export const PAD = 24;
/** Between two areas. */
const GUTTER = 84;
/** The lanes, seen from the row below them: there, back to the step that asked, and back home. */
const THERE = -18;
const AGAIN = -12;
const HOME = -6;
/** Next to each other in a row, the way back runs a little lower. */
const LOWER = 10;

export type LaneKind = "there" | "again" | "home";

export interface Cell {
  x: number;
  row: number;
  w: number;
  h: number;
}

export interface AreaBox {
  key: AreaKey;
  x: number;
  w: number;
}

/** A corner of a line: `dy` is from the top of its row. Rows move, so y is worked out late. */
export interface Corner {
  x: number;
  row: number;
  dy: number;
}

export interface Edge {
  key: string;
  from: string;
  to: string;
  isBack: boolean;
  corners: Corner[];
}

export interface FlowLayout {
  metrics: Metrics;
  cells: ReadonlyMap<string, Cell>;
  areas: readonly AreaBox[];
  rows: number;
  width: number;
}

const isLane = ({ area }: Place) => area === "database" || area === "outside";
const isLast = ({ kind }: Place) => kind === "answer" || kind === "screen" || kind === "handler";

export function layoutOf({ places }: Journey, metrics: Metrics): FlowLayout {
  const { browserW, columns, gapX, h, w } = metrics;
  const all = [...places.values()];
  const used = new Set(all.flatMap(({ area }) => area ?? []));
  const areas: AreaBox[] = [];
  let x = 0;
  for (const key of ["browser", "server", "database", "outside"] as const) {
    // The three stay, also if nothing is saved: that is something to learn, too.
    if (key === "outside" && !used.has(key)) continue;
    const inner =
      key === "browser" ? browserW : key === "server" ? columns * w + (columns - 1) * gapX : w;
    areas.push({ key, x, w: inner + 2 * PAD });
    x += inner + 2 * PAD + GUTTER;
  }
  const width = x - GUTTER;
  const left = (key: AreaKey) => (areas.find((area) => area.key === key)?.x ?? 0) + PAD;

  const cells = new Map<string, Cell>();
  let browserRow = 0;
  let row = 0;
  let column = 0;
  let before: "none" | "server" | "lane" = "none";
  for (const place of all) {
    const { area, key } = place;
    if (isLast(place) || area === null) continue;
    if (area === "browser") {
      cells.set(key, { x: left(area), row: browserRow, w: browserW, h });
      browserRow += 1;
    } else if (isLane(place)) {
      if (before === "lane") row += 1;
      cells.set(key, { x: left(area), row, w, h });
      before = "lane";
    } else {
      if (before === "lane" || column === columns) {
        row += 1;
        column = 0;
      }
      if (before === "lane") column = 0;
      cells.set(key, { x: left("server") + column * (w + gapX), row, w, h });
      column += 1;
      before = "server";
    }
  }
  const request = Math.max(0, browserRow - 1);
  // Halfway between the browser and the server: nobody's place.
  for (const { area, key } of all) {
    if (area !== null) continue;
    const middle = left("server") - PAD - GUTTER / 2;
    cells.set(key, { x: middle - 27, row: request, w: 54, h });
  }
  const last = Math.max(before === "none" ? 0 : row + 1, browserRow);
  let rows = Math.max(row + 1, browserRow);
  for (const place of all) {
    if (!isLast(place)) continue;
    rows = last + 1;
    const at = place.area === "browser" ? left("browser") : left("server");
    const shift = place.key === HANDLER && columns > 1 ? w + gapX : 0;
    cells.set(place.key, {
      x: at + shift,
      row: last,
      w: place.area === "browser" ? browserW : w,
      h,
    });
  }
  return { metrics, cells, areas, rows, width };
}

const right = ({ x, w }: Cell) => x + w;

/** The corners of a line from one shape to another. */
export function route(layout: FlowLayout, from: string, to: string, lane: LaneKind): Corner[] {
  const isBack = lane !== "there";
  const BACK = lane === "again" ? AGAIN : HOME;
  const a = layout.cells.get(from);
  const b = layout.cells.get(to);
  if (!a || !b) return [];
  const middle = a.h / 2;
  const server = layout.areas.find(({ key }) => key === "server");
  const gutter = (server?.x ?? 0) - GUTTER / 2;
  const beside = gutter + (lane === "again" ? 22 : 32);
  const isStacked = a.x === b.x && Math.abs(b.row - a.row) === 1;

  if (a.row === b.row) {
    if (!isBack || right(b) <= a.x) {
      // Next to each other, and nothing stands between them.
      return right(a) <= b.x
        ? [
            { x: right(a), row: a.row, dy: middle },
            { x: b.x, row: b.row, dy: middle },
          ]
        : isNextTo(layout, b, a)
          ? [
              { x: a.x, row: a.row, dy: middle + LOWER },
              { x: right(b), row: b.row, dy: middle + LOWER },
            ]
          : under(a, b, BACK);
    }
    return under(a, b, BACK);
  }

  if (!isBack) {
    if (isStacked && b.row > a.row) {
      return [
        { x: a.x + 7, row: a.row, dy: a.h },
        { x: a.x + 7, row: b.row, dy: 0 },
      ];
    }
    // From the browser to the first check, beside the server.
    if (right(a) < gutter && b.x > gutter) {
      return [
        { x: right(a), row: a.row, dy: middle },
        { x: gutter + 12, row: a.row, dy: middle },
        { x: gutter + 12, row: b.row, dy: middle },
        { x: b.x, row: b.row, dy: middle },
      ];
    }
    return [
      { x: right(a), row: a.row, dy: middle },
      { x: right(a) + 13, row: a.row, dy: middle },
      { x: right(a) + 13, row: b.row, dy: THERE },
      { x: b.x - 13, row: b.row, dy: THERE },
      { x: b.x - 13, row: b.row, dy: middle },
      { x: b.x, row: b.row, dy: middle },
    ];
  }

  const out = right(a) - (lane === "home" ? 36 : 20);
  const into = right(b) - (lane === "home" ? 36 : 20);
  // Up to the step that asked.
  if (b.row < a.row) {
    const start = { x: out, row: a.row, dy: 0 };
    const end = { x: into, row: b.row, dy: b.h };
    return b.row === a.row - 1
      ? [start, { x: out, row: a.row, dy: BACK }, { x: into, row: a.row, dy: BACK }, end]
      : [
          start,
          { x: out, row: a.row, dy: BACK },
          { x: beside, row: a.row, dy: BACK },
          { x: beside, row: b.row + 1, dy: BACK },
          { x: into, row: b.row + 1, dy: BACK },
          end,
        ];
  }
  const start = { x: out, row: a.row, dy: a.h };
  const end = { x: into, row: b.row, dy: 0 };
  return b.row === a.row + 1
    ? [start, { x: out, row: b.row, dy: BACK }, { x: into, row: b.row, dy: BACK }, end]
    : [
        start,
        { x: out, row: a.row + 1, dy: BACK },
        { x: beside, row: a.row + 1, dy: BACK },
        { x: beside, row: b.row, dy: BACK },
        { x: into, row: b.row, dy: BACK },
        end,
      ];
}

/** No other shape stands between the two. */
const isNextTo = ({ cells }: FlowLayout, one: Cell, two: Cell) =>
  ![...cells.values()].some(
    (cell) => cell.row === one.row && cell.x >= right(one) && right(cell) <= two.x,
  );

/** Below both, if something stands between them. */
const under = (a: Cell, b: Cell, lane: number): Corner[] => [
  { x: right(a) - 20, row: a.row, dy: a.h },
  { x: right(a) - 20, row: a.row + 1, dy: lane },
  { x: right(b) - 20, row: a.row + 1, dy: lane },
  { x: right(b) - 20, row: b.row, dy: b.h },
];

/** The lines of the whole story: the way that was taken, then what was never reached. */
export function edgesOf(journey: Journey, layout: FlowLayout): Edge[] {
  const { places, visits } = journey;
  const edges: Edge[] = [];
  const add = (key: string, from: string, to: string, lane: LaneKind) => {
    const corners = route(layout, from, to, lane);
    if (corners.length > 0) edges.push({ key, from, to, isBack: lane !== "there", corners });
  };
  visits.slice(1).forEach((visit, at) => {
    const before = visits[at];
    // Nothing comes back from a message that got lost.
    if (!before || before.fate === "lost") return;
    const lane = visit.isAgain ? "again" : visit.fate === "back" ? "home" : "there";
    add(visit.key, before.place, visit.place, lane);
  });
  // The steps in their order, as if all went well: dark, because they never ran.
  const steps = [...places.values()].filter(
    (place) => !isLast(place) && place.kind !== "lost" && place.kind !== "gap",
  );
  steps.slice(1).forEach((place, at) => {
    const before = steps[at];
    if (
      !before ||
      // A message that got lost leaves a break: no line goes past it.
      (before.kind === "request" && places.has(LOST)) ||
      edges.some(({ from, isBack, to }) => !isBack && from === before.key && to === place.key)
    )
      return;
    if (journey.never.has(place.key) || journey.never.has(before.key)) {
      add(`never:${place.key}`, before.key, place.key, "there");
    }
  });
  return edges;
}

/** Where the lines run down through the space under a row: no text may stand there. */
export function crossings(edges: readonly Edge[], row: number): number[] {
  const found: number[] = [];
  for (const { corners } of edges) {
    corners.slice(1).forEach((corner, at) => {
      const before = corners[at] as Corner;
      if (corner.x !== before.x) return;
      const [low, high] = before.row < corner.row ? [before, corner] : [corner, before];
      if (low.row <= row && high.row > row) found.push(corner.x);
    });
  }
  return found;
}

/** The place nearest to where it should be, clear of all that is in the way. */
export function freeX(
  wanted: number,
  w: number,
  taken: readonly (readonly [from: number, to: number])[],
  [least, most]: readonly [number, number],
  air = 10,
): number {
  const isClear = (x: number) =>
    taken.every(([from, to]) => to <= x - air + 0.01 || from >= x + w + air - 0.01);
  const inside = Math.max(least, Math.min(wanted, most - w));
  const free = [inside, ...taken.flatMap(([from, to]) => [to + air, from - air - w])].filter(
    (x) => x >= least - 0.5 && x + w <= most + 0.5 && isClear(x),
  );
  return (
    free.reduce<number | undefined>(
      (best, x) =>
        best === undefined || Math.abs(x - wanted) < Math.abs(best - wanted) ? x : best,
      undefined,
    ) ?? inside
  );
}
