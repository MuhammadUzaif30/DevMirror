import { type AreaKey, type Journey, type Place, ANSWER, GAP, HANDLER, LOST } from "./journey";

/**
 * Where everything stands. The server is read like a text: from left to right, line by line.
 * Lines run between the rows, never through a shape, and the way back has a lane of its own.
 */

export interface Metrics {
  /** Of a shape. */
  w: number;
  h: number;
  /** Of a shape in an area with one column: a note has to fit into it. */
  browserW: number;
  /** Between two shapes in a row. */
  gapX: number;
  /** Between two rows: the lanes run here. */
  gapY: number;
  columns: number;
}

export const DETAILED: Metrics = { w: 184, h: 44, browserW: 252, gapX: 28, gapY: 24, columns: 3 };
export const SIMPLE: Metrics = { w: 244, h: 62, browserW: 268, gapX: 28, gapY: 30, columns: 1 };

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

interface Spot {
  row: number;
  /** Null: in an area of its own, next to the row of the step that asked. */
  column: number | null;
}

/** What a way costs. A row makes the picture smaller, a detour makes it hard to follow. */
const COST = { row: 3, across: 1, left: 0.25, blocked: 9 };

/**
 * Where the steps on the server stand, so that each one is next to the one before it. A row may
 * run from right to left. Before the database is asked, nothing stands on the right of the step
 * that asks, and what follows begins on that side.
 */
export function placeSteps(lanes: readonly boolean[], columns: number): Spot[] {
  type From = { column: number; way: -1 | 0 | 1 } | "start" | "lane";
  interface Plan {
    cost: number;
    spot?: { down: number; column: number | null };
    next?: Plan;
  }
  const known = new Map<string, Plan>();
  const plan = (at: number, from: From): Plan => {
    const isLaneNow = lanes[at];
    if (isLaneNow === undefined) return { cost: 0 };
    const key = `${at} ${typeof from === "string" ? from : `${from.column} ${from.way}`}`;
    const before = known.get(key);
    if (before) return before;
    let best: Plan = { cost: Infinity };
    const take = (cost: number, down: number, column: number | null, to: From) => {
      const next = plan(at + 1, to);
      if (cost + next.cost < best.cost - 0.001) {
        best = { cost: cost + next.cost, spot: { down, column }, next };
      }
    };
    const last = columns - 1;
    if (isLaneNow) {
      if (from === "lane") take(COST.row, 1, null, "lane");
      else if (from === "start") take(0, 0, null, "lane");
      else {
        const far = (last - from.column) * COST.across * 0.3;
        take(far + (from.way === -1 ? COST.blocked : 0), 0, null, "lane");
      }
    } else if (from === "start") {
      take(0, 0, 0, { column: 0, way: 0 });
    } else if (from === "lane") {
      for (let column = last; column >= 0; column -= 1) {
        take(COST.row + (last - column) * COST.across, 1, column, { column, way: 0 });
      }
    } else {
      const { column, way } = from;
      if (way !== -1 && column < last) take(0, 0, column + 1, { column: column + 1, way: 1 });
      take(COST.row, 1, column, { column, way: 0 });
      if (way !== 1 && column > 0) {
        take(COST.left, 0, column - 1, { column: column - 1, way: -1 });
      }
    }
    known.set(key, best);
    return best;
  };
  const spots: Spot[] = [];
  let row = 0;
  for (let one: Plan | undefined = plan(0, "start"); one?.spot; one = one.next) {
    row += one.spot.down;
    spots.push({ row, column: one.spot.column });
  }
  return spots;
}

/** More rows than this would make everything small. */
const ROWS = 7;

export function layoutOf({ closed, places, visits }: Journey, metrics: Metrics): FlowLayout {
  const { browserW, columns, gapX, h, w } = metrics;
  const all = [...places.values()];
  const used = new Set(all.flatMap(({ area }) => area ?? []));
  const areas: AreaBox[] = [];
  let x = 0;
  for (const key of ["browser", "server", "database", "outside"] as const) {
    // The three stay, also if nothing is saved: that is something to learn, too.
    if (key === "outside" && !used.has(key)) continue;
    // Behind a server that nobody can look into, nothing is known: not even that there is one.
    if (key === "database" && closed) continue;
    const inner = key === "server" && !closed ? columns * w + (columns - 1) * gapX : browserW;
    areas.push({ key, x, w: inner + 2 * PAD });
    x += inner + 2 * PAD + GUTTER;
  }
  const width = x - GUTTER;
  const left = (key: AreaKey) => (areas.find((area) => area.key === key)?.x ?? 0) + PAD;

  const cells = new Map<string, Cell>();
  let browserRow = 0;
  const behind: Place[] = [];
  for (const place of all) {
    if (isLast(place) || place.area === null) continue;
    if (place.area === "browser") {
      cells.set(place.key, { x: left("browser"), row: browserRow, w: browserW, h });
      browserRow += 1;
    } else behind.push(place);
  }
  const request = Math.max(0, browserRow - 1);
  const spots = placeSteps(behind.map(isLane), columns);
  const height = (spots.at(-1)?.row ?? -1) + 1;
  // The server begins next to the request, if there is room for that.
  const first = clampRow(ROWS - 1 - height, request);
  behind.forEach((place, at) => {
    const { column, row } = spots[at] as Spot;
    cells.set(place.key, {
      x: column === null ? left(place.area as AreaKey) : left("server") + column * (w + gapX),
      row: first + row,
      w: column === null ? browserW : w,
      h,
    });
  });
  const last = Math.max(height === 0 ? 0 : first + height, browserRow);
  let rows = Math.max(first + height, browserRow);

  // The answer stands below the step that gives it, if nothing is in between.
  const turn = visits.findIndex(({ fate }) => fate === "back");
  const giver = cells.get(visits[turn - 1]?.place ?? "");
  const isNear = giver !== undefined && giver.row === last - 1 && giver.x >= left("server");
  const most = columns - 1;
  const under = isNear ? Math.min(most, Math.round((giver.x - left("server")) / (w + gapX))) : 0;
  const hasHandler = places.has(HANDLER);
  // The error handler comes first: it is on the side from which the way comes.
  const answer = hasHandler ? Math.max(0, Math.min(under, most) - 1) : under;
  for (const place of all) {
    if (!isLast(place)) continue;
    rows = last + 1;
    const isInBrowser = place.area === "browser";
    const column = place.key === HANDLER ? Math.min(answer + 1, most) : answer;
    cells.set(place.key, {
      x: isInBrowser ? left("browser") : left("server") + column * (w + gapX),
      row: last,
      w: isInBrowser ? browserW : w,
      h,
    });
  }
  // Halfway between the browser and the server: nobody's place.
  for (const { area, key } of all) {
    if (area !== null) continue;
    const middle = left("server") - PAD - GUTTER / 2;
    const row = key === GAP && places.has(ANSWER) ? last : request;
    cells.set(key, { x: middle - 27, row, w: 54, h });
  }
  return { metrics, cells, areas, rows, width };
}

const clampRow = (row: number, most: number) => Math.max(0, Math.min(row, most));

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
  // One stands above the other: the line goes along the side that has the least to say.
  const isStacked = Math.abs(a.x + a.w / 2 - b.x - b.w / 2) < 2 && Math.abs(b.row - a.row) === 1;
  const isAtRight = a.x + a.w / 2 > (server ? server.x + server.w / 2 : 0) && a.x > gutter;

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
      const isLaneStep = server !== undefined && a.x > server.x + server.w;
      const x = isAtRight && !isLaneStep ? right(a) - 7 : a.x + 7;
      return [
        { x, row: a.row, dy: a.h },
        { x, row: b.row, dy: 0 },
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
    // Back to the left, such as from the database to the next step on the server.
    if (right(b) <= a.x && b.row === a.row + 1) return aroundLeft(a, b, THERE);
    return [
      { x: right(a), row: a.row, dy: middle },
      { x: right(a) + 13, row: a.row, dy: middle },
      { x: right(a) + 13, row: b.row, dy: THERE },
      { x: b.x - 13, row: b.row, dy: THERE },
      { x: b.x - 13, row: b.row, dy: middle },
      { x: b.x, row: b.row, dy: middle },
    ];
  }

  const near = lane === "home" ? 36 : 20;
  // From the sides that face each other: the shortest way.
  const isLeft = right(b) <= a.x;
  const isFurther = b.x >= right(a);
  const out = isLeft ? a.x + near : right(a) - near;
  const into = isFurther ? b.x + near : right(b) - near;
  if (isLeft && b.row === a.row + 1 && server && a.x > server.x + server.w) {
    return aroundLeft(a, b, BACK);
  }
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

/** Out at the left side, down beside the shape, and into the next row from above. */
const aroundLeft = (a: Cell, b: Cell, lane: number): Corner[] => {
  const beside = a.x - 13;
  const y = a.h / 2 + LOWER;
  return [
    { x: a.x, row: a.row, dy: y },
    { x: beside, row: a.row, dy: y },
    { x: beside, row: b.row, dy: lane },
    { x: right(b) - 20, row: b.row, dy: lane },
    { x: right(b) - 20, row: b.row, dy: 0 },
  ];
};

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

/** Of an area and of a line, a note keeps this away. */
const NOTE_AIR = 10;
/** Narrower than this, a note is hard to read. */
const NOTE_LEAST = 200;

/** Where a note may stand: in the area of its step, where no line runs down. */
export function noteSpace(
  { areas, cells }: FlowLayout,
  edges: readonly Edge[],
  { area, key }: Pick<Place, "area" | "key">,
): { from: number; to: number } {
  const cell = cells.get(key);
  // What is nobody's place is told where the user is.
  const own = areas.find((one) => one.key === (area ?? "browser"));
  if (!cell || !own) return { from: 0, to: 0 };
  const [least, most] = [own.x + NOTE_AIR, own.x + own.w - NOTE_AIR];
  const lines = crossings(edges, cell.row)
    .filter((x) => x > least - NOTE_AIR && x < most + NOTE_AIR)
    .sort((a, b) => a - b);
  const gaps = [least - NOTE_AIR, ...lines].map((from, at) => ({
    from: Math.max(least, from + NOTE_AIR),
    to: Math.min(most, (lines[at] ?? most + NOTE_AIR) - NOTE_AIR),
  }));
  const center = area === null ? (least + most) / 2 : cell.x + cell.w / 2;
  const far = ({ from, to }: { from: number; to: number }) =>
    Math.max(0, from - center, center - to);
  const wide = gaps.filter(({ from, to }) => to - from >= NOTE_LEAST);
  return wide.length > 0
    ? wide.reduce((best, one) => (far(one) < far(best) ? one : best))
    : gaps.reduce((best, one) => (one.to - one.from > best.to - best.from ? one : best));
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
