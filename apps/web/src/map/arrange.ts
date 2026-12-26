import dagre from "@dagrejs/dagre";
import { HERE, type Box, type Land, type Line, type Scene, anchorsOf } from "./scene";
import {
  type Body,
  type Curve,
  type Outline,
  type Point,
  type Round,
  angleOf,
  arc,
  between,
  distance,
  isWithin,
  outlineOf,
  pointOn,
  polar,
  reachAt,
  settle,
  sunflower,
} from "./shape";
import { areaText, asideText } from "./words";

/** The name of files that start alike and stand together: no box, only a word. */
export interface Group extends Point {
  text: string;
  home: string;
}

export interface Placed {
  boxes: Map<string, Round>;
  /** By the key of an area, or of a small folder that is open. */
  outlines: Map<string, Outline>;
  /** Where the name of each area starts. */
  names: Map<string, Point & { align: "start" | "middle" | "end" }>;
  groups: Group[];
  /** What nothing connects to, in a corner of its own. */
  aside: (Point & { keys: string[] }) | undefined;
  /** Circles around the start of a neighborhood. */
  steps: { center: Point; radii: number[] } | undefined;
  bounds: { x: number; y: number; width: number; height: number };
}

/** Text keeps its size on the screen, so its width is a guess that is good enough. */
const widthOf = (text: string, size = 12.5) => Math.min(text.length, 24) * size * 0.56;
/** So many files in an area can have a line to each other that one can follow. */
const MAX_IN_FLOW = 28;
const MIN_IN_GROUP = 5;
const MAX_DOTS = 90;
const HUB_RADIUS = 22;

const circleRadius = (files: number, isLarge: boolean) =>
  isLarge
    ? Math.min(110, Math.sqrt(files) * 10 + 11)
    : files === 1
      ? 9
      : Math.min(62, Math.sqrt(files) * 7.7 + 4);

/** Where the dots of a folder are, in a circle around 0, 0. */
export const dotsIn = (files: number, r: number): Point[] =>
  sunflower(Math.min(files, MAX_DOTS), files === 1 ? 0 : Math.max(0, r - 5));

const landRadius = (files: number) => 16 + Math.sqrt(Math.min(files, MAX_DOTS)) * 8.6;

/** "req" for "req.get.js", if there are enough of them. */
function prefixesOf(boxes: readonly Box[]): Map<string, Box[]> {
  const groups = new Map<string, Box[]>();

  for (const box of boxes) {
    const stem = box.node.name.replace(/\.[^.]+$/, "");
    const [, prefix = stem] = /^(.+?)[.\-_]/.exec(stem) ?? [];
    groups.set(prefix, [...(groups.get(prefix) ?? []), box]);
  }

  for (const [prefix, files] of groups) if (files.length < MIN_IN_GROUP) groups.delete(prefix);
  return groups;
}

/** The separator that most names of a group have after their prefix. */
const signOf = (prefix: string, files: readonly Box[]) =>
  files.map(({ node }) => node.name.charAt(prefix.length)).find((one) => /[.\-_]/.test(one)) ?? ".";

interface Inner {
  places: Map<string, Round>;
  groups: Omit<Group, "home">[];
  /** What the outline has to go around, names included. */
  rounds: Round[];
}

/** From left to right along the lines, for a few files that use each other. */
function inFlow(
  boxes: readonly Box[],
  lines: readonly Line[],
  radius: (box: Box) => number,
): Inner {
  const graph = new dagre.graphlib.Graph();
  graph.setGraph({ rankdir: "LR", nodesep: 26, edgesep: 12, ranksep: 58, ranker: "tight-tree" });
  graph.setDefaultEdgeLabel(() => ({}));

  for (const box of boxes) {
    const r = radius(box);
    graph.setNode(box.key, {
      width: Math.max(2 * r + 24, widthOf(box.node.name, 13.5)),
      height: 2 * r + 42,
    });
  }

  for (const { source, target } of lines) graph.setEdge(source, target);
  dagre.layout(graph);

  // Its order from left to right, but closer: it leaves whole rows free for lines.
  const bodies = boxes.map((box, index) => {
    const { x, y, width, height } = graph.node(box.key) as Point & {
      width: number;
      height: number;
    };
    // A little out of line: rows and columns would look like a table.
    return { x, y: y + Math.sin(index * 2.4) * 14, w: width / 2, h: height / 2 };
  });
  const { width = 0, height = 0 } = graph.graph() as { width?: number; height?: number };
  settle(bodies, {
    center: { x: width / 2, y: height / 2 },
    pull: { x: 0.006, y: 0.05 },
    gap: 20,
    rounds: 200,
  });

  const places = new Map<string, Round>();
  const rounds: Round[] = [];

  boxes.forEach((box, index) => {
    const { x, y } = bodies[index] ?? { x: 0, y: 0 };
    const r = radius(box);
    const place = { x, y: y - 10, r };
    places.set(box.key, place);
    rounds.push({ ...place, r: r + 20 });
    rounds.push({ x: place.x, y: place.y + r + 20, r: Math.min(40, widthOf(box.node.name) / 2) });
  });

  // The area is also around the lines in it.
  for (const { source, target } of lines) {
    const a = places.get(source);
    const b = places.get(target);
    if (!a || !b) continue;
    for (const part of [0.25, 0.5, 0.75]) rounds.push({ ...between(a, b, part), r: 26 });
  }

  return { places, groups: [], rounds };
}

/** Folders and files as close to each other as their names allow. */
function inPack(
  boxes: readonly Box[],
  { radius, isNamed, wide }: { radius: (box: Box) => number; isNamed: boolean; wide: number },
): Inner {
  const places = new Map<string, Round>();
  const groups: Omit<Group, "home">[] = [];
  const rounds: Round[] = [];
  const files = boxes.filter(({ shape }) => shape === "disc");
  const named = isNamed && files.length <= 44;
  const prefixes = named ? new Map<string, Box[]>() : prefixesOf(files);
  const grouped = new Set([...prefixes.values()].flat());
  const rest = files.filter((box) => !grouped.has(box));
  const bodies: (Body & { place: (at: Point) => void })[] = [];

  const cluster = (members: readonly Box[], text: string | undefined) => {
    const inner = [...members]
      .sort((a, b) => b.weight - a.weight)
      .map((box) => ({ box, r: radius(box) }));
    const r = Math.sqrt(inner.reduce((sum, one) => sum + (one.r + 5.5) ** 2, 0)) * 1.12;
    const spots = sunflower(inner.length, r).map((point, index) => {
      const body = (inner[index]?.r ?? 0) + 4;
      return { ...point, w: body, h: body };
    });
    settle(spots, { pull: { x: 0.03, y: 0.03 }, gap: 2, rounds: 120 });
    const outer = Math.max(...spots.map(({ x, y, w }) => Math.hypot(x, y) + w));
    bodies.push({
      x: 0,
      y: 0,
      w: Math.max(outer, text === undefined ? 0 : widthOf(text) / 2 + 6),
      h: outer + (text === undefined ? 2 : 11),
      place: (at) => {
        inner.forEach(({ box, r: own }, index) => {
          const spot = spots[index] ?? { x: 0, y: 0 };
          const place = { x: at.x + spot.x, y: at.y - 7 + spot.y, r: own };
          places.set(box.key, place);
          rounds.push({ ...place, r: own + 6 });
        });
        if (text !== undefined) {
          groups.push({ text, x: at.x, y: at.y + outer - 1 });
          rounds.push({ x: at.x, y: at.y + outer + 6, r: 12 });
        }
      },
    });
  };

  const single = (box: Box, hasName: boolean) => {
    const r = radius(box);
    const name = hasName ? widthOf(box.node.name) : 0;
    const down = hasName ? 11 : 0;
    bodies.push({
      x: 0,
      y: 0,
      w: Math.max(r + 3, name / 2 + 3),
      h: r + 3 + down,
      boxed: hasName,
      place: (at) => {
        const place = { x: at.x, y: at.y - down, r };
        places.set(box.key, place);
        rounds.push({ ...place, r: r + 5 });
        if (hasName) {
          for (const side of [-1, 1]) {
            rounds.push({ x: at.x + side * Math.max(0, name / 2 - 8), y: at.y + r + 2, r: 9 });
          }
        }
      },
    });
  };

  const folders = boxes.filter(({ shape }) => shape !== "disc");
  // Without a name on the map, a small folder only needs the room of its circle.
  for (const box of folders) single(box, isNamed || box.node.files >= 6);
  for (const [prefix, members] of prefixes) {
    cluster(members, `${prefix}${signOf(prefix, members)}*`);
  }
  if (named || rest.length <= 12) for (const box of rest) single(box, named);
  else cluster(rest, prefixes.size > 0 ? "others" : undefined);

  // The largest first: they come to lie in the middle, or one below the other.
  bodies.sort((a, b) => b.w * b.h - a.w * a.h);
  const room = Math.sqrt(bodies.reduce((sum, { w, h }) => sum + w * h, 0)) * 1.1;
  sunflower(bodies.length, room).forEach((point, index) => {
    const body = bodies[index];
    if (body) Object.assign(body, { x: point.x * wide, y: point.y });
  });
  settle(bodies, { pull: { x: 0.02 / wide, y: 0.02 * wide }, gap: isNamed ? 8 : 5, rounds: 420 });
  for (const body of bodies) body.place(body);

  return { places, groups, rounds };
}

function innerOf(
  boxes: readonly Box[],
  lines: readonly Line[],
  {
    isNamed,
    wide,
    open,
    largest = 26,
  }: { isNamed: boolean; wide: number; open: ReadonlyMap<string, number>; largest?: number },
): Inner {
  const heaviest = Math.max(1, ...boxes.map(({ weight }) => weight));
  const own = new Set(boxes.map(({ key }) => key));
  const inside = lines.filter(({ source, target }) => own.has(source) && own.has(target));
  const connected = new Set(inside.flatMap(({ source, target }) => [source, target]));
  const isFlow = boxes.length <= MAX_IN_FLOW && connected.size >= boxes.length / 2;
  const files = boxes.filter(({ shape }) => shape === "disc").length;

  const radius = (box: Box) => {
    if (box.shape !== "disc") {
      return open.get(box.key) ?? circleRadius(box.node.files, isNamed);
    }
    const part = Math.sqrt(box.weight / heaviest);
    return files <= MAX_IN_FLOW && (isFlow || isNamed)
      ? isFlow
        ? 11 + (largest - 11) * part
        : 6.5 + 8 * part
      : 3.2 + 6.2 * part;
  };

  return isFlow ? inFlow(boxes, inside, radius) : inPack(boxes, { radius, isNamed, wide });
}

/** Moves the inside of an area to its place. */
function moveBy(inner: Inner, by: Point): Inner {
  const moved = <T extends Point>(one: T): T => ({ ...one, x: one.x + by.x, y: one.y + by.y });
  return {
    places: new Map([...inner.places].map(([key, place]) => [key, moved(place)])),
    groups: inner.groups.map(moved),
    rounds: inner.rounds.map(moved),
  };
}

/** -1: only uses others. 1: is only used. */
function flowOf(lines: readonly Line[], scene: Scene, key: string): number {
  let used = 0;
  let all = 0;
  for (const { source, target, count } of lines) {
    const [a, b] = anchorsOf(scene, source, target);
    if (a !== key && b !== key) continue;
    all += count;
    if (b === key) used += count;
  }
  return all === 0 ? 0 : (2 * used) / all - 1;
}

const DEGREE = Math.PI / 180;

function groupBy<K, T>(all: Iterable<T>, keyOf: (one: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const one of all) {
    const group = groups.get(keyOf(one));
    if (group) group.push(one);
    else groups.set(keyOf(one), [one]);
  }
  return groups;
}

/** Where everything is. It depends on the contents only, never on a filter. */
export function arrange(scene: Scene, lines: readonly Line[]): Placed {
  if (scene.kind === "around") return arrangeAround(scene, lines);

  const { boxes, lands } = scene;
  const placed: Placed = {
    boxes: new Map(),
    outlines: new Map(),
    names: new Map(),
    groups: [],
    aside: undefined,
    steps: undefined,
    bounds: { x: 0, y: 0, width: 0, height: 0 },
  };
  const inside = groupBy(boxes.values(), ({ home }) => home);
  const isTop = lands.every(({ key }) => key !== HERE);

  const put = (key: string, inner: Inner) => {
    for (const [one, place] of inner.places) placed.boxes.set(one, place);
    placed.groups.push(...inner.groups.map((group) => ({ ...group, home: key })));
  };

  if (isTop) {
    arrangeTop(scene, lines, placed, inside, put);
  } else {
    arrangeHere(scene, lines, placed, inside, put);
  }

  nameLands(lands, placed);
  placed.bounds = boundsOf(placed, lands, unitOf(placed));
  return placed;
}

/** One pixel of the screen, when all of the map is on an ordinary one. */
function unitOf(placed: Placed): number {
  const { width, height } = boundsOf(placed, []);
  return Math.min(2.6, Math.max(0.85, width / 1250, height / 660));
}

/** The areas of the large folders around the file or folder that connects them. */
function arrangeTop(
  scene: Scene,
  lines: readonly Line[],
  placed: Placed,
  inside: ReadonlyMap<string | undefined, Box[]>,
  put: (key: string, inner: Inner) => void,
): void {
  const { lands, boxes, hub } = scene;
  const loose = inside.get(undefined) ?? [];
  const areas = lands.map((land) => {
    const contents = inside.get(land.key);
    const r = landRadius(land.files);
    const inner: Inner = contents
      ? innerOf(contents, lines, { isNamed: false, wide: 1, open: new Map() })
      : { places: new Map(), groups: [], rounds: [{ x: 0, y: 0, r }] };
    const outline = outlineOf(inner.rounds, contents ? { pad: 20 } : { pad: 6 });
    const box = boxes.get(land.key);
    return {
      key: land.key,
      inner,
      outline,
      flow: flowOf(lines, scene, land.key),
      size: Math.max(...outline.reach),
      weight: box?.weight ?? 0,
    };
  });
  const files = loose.filter(
    ({ key, shape, weight }) => shape === "disc" && weight > 0 && key !== hub,
  );
  const middle = hub !== undefined || areas.length < 4 ? undefined : heaviestOf(areas);
  const around = areas.filter((area) => area !== middle).sort((a, b) => a.flow - b.flow);

  // From the left, where what uses others is, over the top to what is used.
  const span = Math.max(214, (360 * (around.length - 1)) / Math.max(1, around.length));
  const bend = around.length <= 4 ? 0.62 : 1;
  const gap = areas.length <= 5 ? 74 : 44;
  const start = middle ? middle.size : hub === undefined ? 0 : HUB_RADIUS + 60;
  const bodies: (Body & { place: (at: Point) => void })[] = [];

  around.forEach((area, index) => {
    const part = around.length === 1 ? 1 : (index / (around.length - 1)) ** bend;
    const angle = (172 + span * part) * DEGREE;
    const away = start + area.size + gap;
    const { center, reach } = area.outline;
    const half = (turns: readonly number[]) =>
      Math.max(...turns.map((turn) => reachAt(area.outline, turn * DEGREE) * 0.96));
    bodies.push({
      x:
        around.length === 1 && hub === undefined
          ? 0
          : Math.cos(angle) * away * (areas.length <= 5 ? 1.42 : 1.3),
      y:
        around.length === 1 && hub === undefined
          ? 0
          : Math.sin(angle) * away * (areas.length <= 5 ? 0.78 : 0.7),
      w: half([0, 180, 30, 150, 210, 330]) + 30,
      h: half([90, 270, 60, 120, 240, 300]) + 30,
      place: (at) => {
        const by = { x: at.x - center.x, y: at.y - center.y };
        placed.outlines.set(area.key, { center: at, reach });
        put(area.key, moveBy(area.inner, by));
      },
    });
  });

  if (middle) {
    const { outline, inner, key, size } = middle;
    bodies.push({
      x: 0,
      y: 0,
      w: size + 24,
      h: size + 24,
      fixed: true,
      place: () => {
        const by = { x: -outline.center.x, y: -outline.center.y };
        placed.outlines.set(key, { center: { x: 0, y: 0 }, reach: outline.reach });
        put(key, moveBy(inner, by));
      },
    });
  }

  const free = (box: Box, at: Point, r: number, fixed: boolean) =>
    bodies.push({
      ...at,
      w: Math.max(r + 40, widthOf(box.node.name) / 2 + 14),
      h: r + 44,
      fixed,
      place: ({ x, y }) => placed.boxes.set(box.key, { x, y, r }),
    });

  const center = hub === undefined ? undefined : boxes.get(hub);
  if (center) free(center, { x: 0, y: 0 }, HUB_RADIUS, true);
  const heaviest = Math.max(1, center?.weight ?? 0, ...files.map(({ weight }) => weight));
  files.forEach((box, index) =>
    free(
      box,
      polar({ x: 0, y: 0 }, (60 + index * 137.5) * DEGREE, 130 + index * 9),
      8 + 10 * Math.sqrt(box.weight / heaviest),
      false,
    ),
  );

  // Wide windows, and folders of all sizes: the shape that fits best is taken.
  const begin = bodies.map(({ x, y }) => ({ x, y }));
  let best: { zoom: number; places: Point[] } | undefined;

  for (const wide of [0.8, 1, 1.2]) {
    bodies.forEach((body, index) => {
      const { x, y } = begin[index] ?? { x: 0, y: 0 };
      Object.assign(body, { x: x * wide, y: y / wide });
    });
    settle(bodies, {
      pull: { x: 0.01 / wide, y: 0.018 * wide },
      gap: areas.length <= 5 ? 14 : 4,
      rounds: 320,
    });
    const span = (of: (body: Body) => [number, number]) =>
      Math.max(...bodies.map((body) => of(body)[0] + of(body)[1])) -
      Math.min(...bodies.map((body) => of(body)[0] - of(body)[1]));
    const zoom = Math.min(1300 / span(({ x, w }) => [x, w]), 690 / span(({ y, h }) => [y, h]));
    if (!best || zoom > best.zoom * 1.04) {
      best = { zoom, places: bodies.map(({ x, y }) => ({ x, y })) };
    }
  }

  bodies.forEach((body, index) => Object.assign(body, best?.places[index]));
  for (const body of bodies) body.place(body);

  setAside(
    placed,
    loose.filter(({ key }) => !placed.boxes.has(key) && !placed.outlines.has(key)),
    bodies.length === 0,
  );
}

function heaviestOf<T extends { weight: number }>(all: readonly T[]): T | undefined {
  return [...all].sort((a, b) => b.weight - a.weight)[0];
}

/** What nothing connects to: small, in a free corner; or, if that is all, in the middle. */
function setAside(placed: Placed, boxes: readonly Box[], isAll: boolean): void {
  if (boxes.length === 0) return;

  if (isAll) {
    const inner = inPack(boxes, {
      radius: ({ shape, node }) => (shape === "disc" ? 5 : circleRadius(node.files, true)),
      isNamed: true,
      wide: 1.3,
    });
    for (const [key, place] of inner.places) placed.boxes.set(key, place);
    placed.groups.push(...inner.groups.map((group) => ({ ...group, home: "" })));
    return;
  }

  const bodies = boxes.map(({ shape, node }) => {
    const r = shape === "disc" ? 4.4 : circleRadius(node.files, false) * 0.8;
    return { w: r + 3, h: r + 3, r };
  });
  const spots = sunflower(bodies.length, Math.sqrt(bodies.length) * 9).map((point, index) => ({
    ...point,
    ...(bodies[index] ?? { w: 6, h: 6, r: 4 }),
  }));
  settle(spots, { pull: { x: 0.03, y: 0.04 }, gap: 1, rounds: 160 });
  const width = Math.max(...spots.map(({ x, w }) => Math.abs(x) + w));
  const height = Math.max(...spots.map(({ y, h }) => Math.abs(y) + h));
  const bounds = boundsOf(placed, []);
  const size = { w: width + 90, h: height + 12 };
  const corners = [
    { x: bounds.x + width, y: bounds.y + bounds.height - height },
    { x: bounds.x + bounds.width - width - 150, y: bounds.y + bounds.height - height },
    { x: bounds.x + width, y: bounds.y + height },
  ];
  const isFree = ({ x, y }: Point) =>
    [...placed.outlines.values()].every((outline) =>
      [0, 0.5, 1].every((part) =>
        [-1, 0, 1].every(
          (side) =>
            !isWithin(outline, { x: x - width + part * 2 * size.w, y: y + side * size.h }, 40),
        ),
      ),
    ) &&
    [...placed.boxes.values()].every(
      (box) => Math.abs(box.x - x - 60) > size.w + 60 || Math.abs(box.y - y) > size.h + 50,
    );
  const at = corners.find(isFree) ?? {
    x: bounds.x + width,
    y: bounds.y + bounds.height + height + 34,
  };

  boxes.forEach(({ key }, index) => {
    const { x, y, r } = spots[index] ?? { x: 0, y: 0, r: 4 };
    placed.boxes.set(key, { x: at.x + x, y: at.y + y, r });
  });
  placed.aside = {
    x: at.x + width + 10,
    y: at.y,
    keys: boxes.map(({ key }) => key),
  };
}

/** One folder spread out, and what it is connected with at its sides. */
function arrangeHere(
  scene: Scene,
  lines: readonly Line[],
  placed: Placed,
  inside: ReadonlyMap<string | undefined, Box[]>,
  put: (key: string, inner: Inner) => void,
): void {
  const contents = inside.get(HERE) ?? [];
  const open = new Map<string, number>();
  const openInner = new Map<string, Inner>();

  for (const box of contents) {
    const own = inside.get(box.key);
    if (!own) continue;
    const inner = innerOf(own, lines, {
      isNamed: true,
      wide: 1,
      open: new Map(),
      largest: 16,
    });
    const outline = outlineOf(inner.rounds, { pad: 0, smooth: 0 });
    const r = Math.max(...outline.reach) + 8;
    open.set(box.key, r);
    openInner.set(box.key, moveBy(inner, { x: -outline.center.x, y: -outline.center.y }));
  }

  const inner = innerOf(contents, lines, { isNamed: true, wide: 1.35, open });
  const outline = outlineOf(inner.rounds, { pad: 26, smooth: 8 });
  placed.outlines.set(HERE, outline);
  put(HERE, inner);

  for (const [key, own] of openInner) {
    const at = placed.boxes.get(key);
    if (at) put(key, moveBy(own, at));
  }

  // The users first, from the top; what is used below them.
  const others = [...scene.boxes.values()]
    .filter((box) => box.outside)
    .map((box) => ({ box, flow: flowOf(lines, scene, box.key) }))
    .sort((a, b) => a.flow - b.flow);
  const sides = others.length <= 3 ? [others] : [others.filter((_, i) => i * 2 < others.length)];
  if (others.length > 3) sides.push(others.slice(sides[0]?.length ?? 0));

  sides.forEach((side, index) => {
    const sizes = side.map(({ box }) =>
      box.shape === "disc" ? 18 : Math.max(26, landRadius(box.node.files) * 0.92),
    );
    const total = sizes.reduce((sum, r) => sum + 2 * r + 60, 0);
    const height = Math.max(total, Math.max(...outline.reach) * 1.5);
    const extra = (height - total) / Math.max(1, side.length);
    let y = outline.center.y - height / 2;

    side.forEach(({ box }, place) => {
      const r = sizes[place] ?? 20;
      y += r + 30 + extra / 2;
      const direction = index === 0 ? Math.PI : 0;
      const edge = reachAt(
        outline,
        Math.atan2(y - outline.center.y, Math.cos(direction) * (outline.reach[0] ?? 1)),
      );
      const sideways = Math.sqrt(Math.max(0, edge ** 2 - (y - outline.center.y) ** 2));
      const x = outline.center.x + Math.cos(direction) * (Math.max(sideways, edge * 0.8) + r + 104);
      if (box.shape === "disc") {
        placed.boxes.set(box.key, { x, y, r });
      } else {
        placed.outlines.set(
          box.key,
          outlineOf([{ x: 0, y: 0, r: r - 6 }, ...dotsIn(12, r).map((dot) => ({ ...dot, r: 3 }))], {
            pad: 13,
          }),
        );
        const own = placed.outlines.get(box.key) as Outline;
        placed.outlines.set(box.key, { center: { x, y }, reach: own.reach });
      }
      y += r + 30 + extra / 2;
    });
  });
}

/** In circles around the start: how many steps away is how far away. */
function arrangeAround(scene: Scene, lines: readonly Line[]): Placed {
  const placed: Placed = {
    boxes: new Map(),
    outlines: new Map(),
    names: new Map(),
    groups: [],
    aside: undefined,
    steps: undefined,
    bounds: { x: 0, y: 0, width: 0, height: 0 },
  };
  const all = [...scene.boxes.values()];
  const byStep = groupBy(all, ({ node }) => node.steps ?? 0);
  const near = new Map<string, string[]>();
  for (const { source, target } of lines) {
    near.set(source, [...(near.get(source) ?? []), target]);
    near.set(target, [...(near.get(target) ?? []), source]);
  }
  const start = byStep.get(0)?.[0];
  const uses = new Set(lines.filter(({ source }) => source === start?.key).map((l) => l.target));
  const angles = new Map<string, number>();
  const heaviest = Math.max(1, ...all.filter((b) => b !== start).map(({ weight }) => weight));
  const radii: number[] = [];
  let r = 0;

  if (start) placed.boxes.set(start.key, { x: 0, y: 0, r: HUB_RADIUS });

  for (let step = 1; byStep.has(step); step += 1) {
    const ring = byStep.get(step) ?? [];
    const wanted = ring.map((box, index) => {
      if (step === 1) {
        // What it uses on the right, what uses it on the left.
        const side = ring.filter(({ key }) => uses.has(key) === uses.has(box.key));
        const place = (side.indexOf(box) + 0.5) / side.length;
        const wide = Math.min(170, 40 + side.length * 14);
        return { box, angle: ((uses.has(box.key) ? 0 : 180) + (place - 0.5) * wide) * DEGREE };
      }
      const parents = (near.get(box.key) ?? []).flatMap((key) => angles.get(key) ?? []);
      const x = parents.reduce((sum, angle) => sum + Math.cos(angle), 0);
      const y = parents.reduce((sum, angle) => sum + Math.sin(angle), 0);
      return { box, angle: (parents.length > 0 ? Math.atan2(y, x) : 0) + index * 1e-4 };
    });
    wanted.sort((a, b) => a.angle - b.angle);
    // Names lie beside each other at the top and bottom, and below each other at the sides.
    r = Math.max(r + 118, (ring.length * 32) / (2 * Math.PI));
    const least = Math.min((2 * Math.PI) / ring.length, 34 / r);
    // The fuller the ring, the longer it takes until everything has its place.
    let isCrowded = true;
    for (let k = 0; k < 60 + ring.length * 40 && isCrowded; k += 1) {
      isCrowded = false;
      wanted.forEach((one, index) => {
        const next = wanted[(index + 1) % wanted.length];
        if (!next || next === one) return;
        const turn = index === wanted.length - 1 ? 2 * Math.PI : 0;
        const missing = least - (next.angle + turn - one.angle);
        if (missing > 0) {
          isCrowded ||= missing > least * 0.02;
          one.angle -= missing / 2;
          next.angle += missing / 2;
        }
      });
    }
    for (const { box, angle } of wanted) {
      angles.set(box.key, angle);
      placed.boxes.set(box.key, {
        x: Math.cos(angle) * r * 1.25,
        y: Math.sin(angle) * r,
        r: 6 + 9 * Math.sqrt(box.weight / heaviest),
      });
    }
    radii.push(r);
  }

  placed.steps = { center: { x: 0, y: 0 }, radii };
  // With the names at both sides, which keep their size on the screen.
  const { x, y, width, height } = boundsOf(placed, []);
  const room = 130 * unitOf(placed);
  placed.bounds = { x: x - room, y, width: width + 2 * room, height };
  return placed;
}

/** Where the name of a box is, seen from the box. */
export type Side = "under" | "above" | "left" | "right";

/** Around a file, names stand outside of the circle that their boxes are on. */
export function sideOf({ kind }: Scene, { x, y }: Point): Side {
  if (kind === "folder" || Math.hypot(x, y) < 1) return "under";
  const across = Math.abs(x) / Math.hypot(x, y);
  return across > 0.5 ? (x < 0 ? "left" : "right") : y < 0 ? "above" : "under";
}

/** Outside of each area, at the side where most is free. */
function nameLands(lands: readonly Land[], placed: Placed): void {
  const middle = (() => {
    const centers = [...placed.outlines.values()].map(({ center }) => center);
    return {
      x: centers.reduce((sum, { x }) => sum + x, 0) / Math.max(1, centers.length),
      y: centers.reduce((sum, { y }) => sum + y, 0) / Math.max(1, centers.length),
    };
  })();

  // Names keep their size on the screen: on a large map they take more room.
  const unit = unitOf(placed);

  for (const land of lands) {
    const outline = placed.outlines.get(land.key);
    if (!outline) continue;
    const size = (land.outside ? 18 : 26) * unit;
    const width = Math.max(widthOf(land.name, size), widthOf(areaText(land), 12.5 * unit));
    const spots = [225, 315, 200, 340, 180, 0, 250, 290, 135, 45, 270, 90].map((degrees, index) => {
      const angle = degrees * DEGREE;
      const edge = polar(outline.center, angle, reachAt(outline, angle) + 16);
      const side = Math.cos(angle);
      const align = side < -0.4 ? "end" : side > 0.4 ? "start" : "middle";
      const x = edge.x - (align === "end" ? width : align === "middle" ? width / 2 : 0);
      const y = edge.y + (Math.sin(angle) < -0.3 ? -20 * unit : Math.sin(angle) > 0.3 ? size : 0);
      const rect = { left: x, right: x + width, top: y - size, bottom: y + 20 * unit };
      let cost = index;
      for (const point of [
        { x: rect.left, y: rect.top },
        { x: rect.right, y: rect.top },
        { x: rect.left, y: rect.bottom },
        { x: rect.right, y: rect.bottom },
        { x: (rect.left + rect.right) / 2, y },
      ]) {
        for (const other of placed.outlines.values()) {
          if (isWithin(other, point, other === outline ? 4 : 14)) cost += 30;
        }
      }
      for (const { x: bx, y: by, r } of placed.boxes.values()) {
        if (
          bx + r > rect.left - 6 &&
          bx - r < rect.right + 6 &&
          by + r + 34 > rect.top &&
          by - r < rect.bottom
        ) {
          cost += 40;
        }
      }
      // Away from the middle, where the lines are.
      const outwards = angleOf(middle, outline.center);
      if (placed.outlines.size > 1) cost += (1 - Math.cos(angle - outwards)) * 9;
      const from = { x: align === "end" ? edge.x : align === "middle" ? edge.x : edge.x, y };
      return { cost, name: { ...from, align } as const };
    });
    const best = spots.sort((a, b) => a.cost - b.cost)[0];
    if (best) placed.names.set(land.key, best.name);
  }
}

function boundsOf(placed: Placed, lands: readonly Land[], unit = 1) {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const outline of placed.outlines.values()) {
    outline.reach.forEach((r, index) => {
      const point = polar(outline.center, (index / outline.reach.length) * 2 * Math.PI, r + 14);
      xs.push(point.x);
      ys.push(point.y);
    });
  }
  for (const { x, y, r } of placed.boxes.values()) {
    xs.push(x - r - 20, x + r + 20);
    ys.push(y - r - 6, y + r + 26);
  }
  for (const land of lands) {
    const name = placed.names.get(land.key);
    if (!name) continue;
    const width =
      Math.max(widthOf(land.name, land.outside ? 18 : 26), widthOf(areaText(land), 12.5)) * unit;
    const left =
      name.align === "end" ? name.x - width : name.align === "middle" ? name.x - width / 2 : name.x;
    xs.push(left, left + width);
    ys.push(name.y - 30 * unit, name.y + 22 * unit);
  }
  if (placed.aside) {
    const { x, keys } = placed.aside;
    xs.push(x + (widthOf(asideText(keys.length), 12.5) + 12) * unit);
  }
  if (xs.length === 0) return { x: 0, y: 0, width: 1, height: 1 };
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/** Where a point goes if something of the size `r` opens at `center`. */
export function pushed<T extends Point>(center: Point, r: number, point: T): T {
  const d = distance(center, point);
  const edge = r + 26;
  const end = edge * 1.8;
  if (d < 0.01 || d >= end) return point;
  // What was next to it is at its edge now, and further away it is less and less.
  // Past the end nothing moves: hundreds of things that move by a hair cost frames.
  const far = Math.hypot(d, edge) - (Math.hypot(end, edge) - end) * (d / end) ** 2;
  return { ...point, ...polar(center, angleOf(center, point), far) };
}

/**
 * Makes room for something large in the place of one box: everything else moves away.
 * Lines end at `r`; `room` is what it takes with the names around it.
 */
export function makeRoom(placed: Placed, key: string, r: number, room = r): Placed {
  const center = placed.boxes.get(key);
  if (!center) return placed;

  const moved = <T extends Point>(point: T): T => pushed(center, room, point);
  const boxes = new Map(
    [...placed.boxes].map(([one, place]) => [one, one === key ? { ...place, r } : moved(place)]),
  );
  const outlines = new Map(
    [...placed.outlines].map(([one, outline]) => {
      const edge = outline.reach.map((far, index) =>
        polar(outline.center, (index / outline.reach.length) * 2 * Math.PI, far),
      );
      const points = edge.map(moved);
      if (points.every((point, index) => point === edge[index])) return [one, outline];
      const next = outlineOf(
        points.map((point) => ({ ...point, r: 1 })),
        { pad: 0, smooth: 2, width: 0.12 },
      );
      return [one, next];
    }),
  );
  return {
    ...placed,
    boxes,
    outlines,
    names: new Map([...placed.names].map(([one, name]) => [one, moved(name)])),
    groups: placed.groups.map(moved),
    aside: placed.aside && moved(placed.aside),
  };
}

/** One end of a line: a circle, or the outline of an area. */
type End = Round | Outline;
const middleOf = (end: End): Point => ("reach" in end ? end.center : end);
const radiusTo = (end: End, to: Point) =>
  "reach" in end ? reachAt(end, angleOf(end.center, to)) : end.r;

/** The curve of every line. Those that belong together go through the same gate. */
export function curvesOf(
  scene: Scene,
  placed: Placed,
  lines: readonly Pick<Line, "key" | "source" | "target" | "inside">[],
): Map<string, Curve> {
  const curves = new Map<string, Curve>();
  const ways = new Map<string, Curve>();
  const rounds = [...placed.boxes].map(([key, place]) => ({ key, ...place }));
  const endOf = (key: string): End | undefined => placed.outlines.get(key) ?? placed.boxes.get(key);

  /** The files of the area that a line starts or ends in are behind it. */
  const isBehind = (key: string, from: string, to: string) => {
    const home = scene.boxes.get(key)?.home;
    return home !== undefined && (home === from || home === to);
  };

  const way = (from: string, to: string, bends: readonly number[]): Curve | undefined => {
    const a = endOf(from);
    const b = endOf(to);
    if (!a || !b) return undefined;
    const d = distance(middleOf(a), middleOf(b));
    let best: { curve: Curve; cost: number } | undefined;

    for (const [index, bend] of bends.entries()) {
      const top = arc({ ...middleOf(a), r: 0 }, { ...middleOf(b), r: 0 }, bend * d);
      const curve = arc(
        { ...middleOf(a), r: radiusTo(a, top.a) + ("reach" in a ? 2 : 5) },
        { ...middleOf(b), r: radiusTo(b, top.b) + ("reach" in b ? 4 : 8) },
        bend * d,
      );
      let cost = index * 0.6;
      // A curve stays between its four points: most boxes cannot be in its way.
      const { from: p, a: q, b: s, to: t } = curve;
      const left = Math.min(p.x, q.x, s.x, t.x) - 7;
      const right = Math.max(p.x, q.x, s.x, t.x) + 7;
      const above = Math.min(p.y, q.y, s.y, t.y) - 7;
      const bottom = Math.max(p.y, q.y, s.y, t.y) + 7;
      const near = rounds.filter(
        ({ key, x, y, r }) =>
          x + r > left &&
          x - r < right &&
          y + r > above &&
          y - r < bottom &&
          key !== from &&
          key !== to &&
          !isBehind(key, from, to),
      );

      for (let k = 1; k < 12; k += 1) {
        const point = pointOn(curve, k / 12);
        for (const { x, y, r } of near) {
          if (Math.abs(x - point.x) < r + 9 && distance(point, { x, y }) < r + 7) cost += 3;
        }
        for (const [key, outline] of placed.outlines) {
          if (key === from || key === to || key === HERE) continue;
          if (isWithin(outline, point, 8)) cost += 4;
        }
      }

      if (!best || cost < best.cost) best = { curve, cost };
      if (cost === 0) break;
    }

    return best?.curve;
  };

  for (const { key, source, target, inside } of lines) {
    if (inside) {
      const curve = way(source, target, [0.06, 0.13, -0.1, 0.24, -0.22, 0.4, -0.38]);
      if (curve) curves.set(key, curve);
      continue;
    }

    const [from, to] = anchorsOf(scene, source, target);
    const pair = `${from}\0${to}`;
    const main =
      ways.get(pair) ?? way(from, to, [0.05, -0.12, 0.2, -0.28, 0.4, -0.46, 0.62, -0.66]);
    if (!main) continue;
    ways.set(pair, main);
    const a = source === from ? undefined : placed.boxes.get(source);
    const b = target === to ? undefined : placed.boxes.get(target);
    const start = a && polar(a, angleOf(a, main.from), a.r + 1);
    const end = b && polar(b, angleOf(b, main.to), b.r + 5);
    curves.set(key, {
      from: start ?? main.from,
      a: start ? between(start, pointOn(main, 0.12), 0.9) : main.a,
      b: start ? (end ? main.b : pointOn(main, 0.55)) : main.b,
      to: end ?? main.to,
    });
    if (end) {
      const curve = curves.get(key) as Curve;
      curve.b = between(end, pointOn(main, 0.88), 0.9);
      if (!start) curve.a = pointOn(main, 0.45);
    }
  }

  return curves;
}
