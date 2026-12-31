import type { AreaKey, Journey, Place } from "./journey";
import {
  type AreaBox,
  type Cell,
  type Corner,
  type Edge,
  type FlowLayout,
  HEAD,
  freeX,
  noteSpace,
} from "./flow-layout";
import { clamp } from "./layout";
import { HEX } from "./personal";
import { type Spring, RED, noiseAround, paint, pull, spring, stepsOf } from "./stage";

/**
 * Moves and draws a request on its way. React says which stop it is; this class brings the
 * message there, opens the room for its note and keeps the trail. It runs only while
 * something moves.
 */

const FOOT = 18;
/** Room for the message and its note, so that the picture keeps its height. In pixels. */
const ROOM = 176;
const AIR = 9;
const NEAREST = 2;
const FURTHEST = 0.4;
/** Below it the names are hard to read: then the camera goes along instead of showing all. */
const READABLE = 0.8;
/** How small the picture is when it starts to grow. */
const SEED = 0.2;
const COOL_MS = 2600;
const WAY = "#dfe4ff";

export const AREA_COLOR: Record<AreaKey, string> = {
  browser: HEX.blue,
  server: HEX.purple,
  database: HEX.yellow,
  outside: HEX.gray,
};

export interface Point {
  x: number;
  y: number;
}

/** Gently away, faster, and gently down. */
export const ease = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);

/** Far takes longer, but never long: 500 to 900 milliseconds. */
export const travelTime = (far: number) => clamp(420 + far * 0.62, 500, 900);

const lengthOf = (points: readonly Point[]) =>
  points.slice(1).reduce((sum, point, at) => {
    const before = points[at] as Point;
    return sum + Math.hypot(point.x - before.x, point.y - before.y);
  }, 0);

/** Where somebody is after this much of the way. */
function pointAt(points: readonly Point[], far: number): Point {
  let left = Math.max(0, far);
  for (let i = 1; i < points.length; i += 1) {
    const [a, b] = [points[i - 1] as Point, points[i] as Point];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (left <= length && length > 0) {
      return { x: a.x + ((b.x - a.x) * left) / length, y: a.y + ((b.y - a.y) * left) / length };
    }
    left -= length;
  }
  return points.at(-1) ?? { x: 0, y: 0 };
}

/** The first part of a line. */
function firstPart(points: readonly Point[], far: number): Point[] {
  const part: Point[] = [];
  let left = far;
  for (const [i, point] of points.entries()) {
    const before = points[i - 1];
    if (!before) {
      part.push(point);
      continue;
    }
    const length = Math.hypot(point.x - before.x, point.y - before.y);
    if (left <= length) {
      part.push(pointAt([before, point], left));
      break;
    }
    left -= length;
    part.push(point);
  }
  return part;
}

interface Moved {
  dx: Spring;
  dy: Spring;
}

interface Moving {
  edge: Edge | undefined;
  from: string;
  to: string;
  since: number;
  ms: number;
  done: () => void;
}

export interface CameraState {
  /** The user moved it: it does not go along any more. */
  isOwn: boolean;
  /** Not all of the way is in sight. */
  isClose: boolean;
}

export interface StageEvents {
  onCamera: (state: CameraState) => void;
  onMoved: (isMoved: boolean) => void;
}

interface Size {
  w: number;
  h: number;
}

const NONE: Size = { w: 0, h: 0 };

export class FlowStage {
  readonly #steps = new Map<string, HTMLElement>();
  readonly #moved = new Map<string, Moved>();
  #root: HTMLElement | undefined;
  #world: HTMLElement | null = null;
  #canvas: HTMLCanvasElement | undefined;
  #context: CanvasRenderingContext2D | null = null;
  #message: HTMLElement | null = null;
  #note: HTMLElement | null = null;
  #messageSize = NONE;
  #noteSize = NONE;
  #events: StageEvents | undefined;
  #size = { width: 1, height: 1, ratio: 1 };
  #journey: Journey | undefined;
  #layout: FlowLayout | undefined;
  #edges: readonly Edge[] = [];
  #rows: Spring[] = [];
  readonly #camera = { x: spring(0), y: spring(0), z: spring(1) };
  #cameraState: CameraState = { isOwn: false, isClose: false };
  #canMove = false;
  #isPlaced = false;
  #at = 0;
  #landed = 0;
  #moving: Moving | undefined;
  /** When each stop was reached. */
  readonly #since = new Map<number, number>();
  readonly #areas = new Map<AreaKey, { glow: Spring; outline: readonly number[] }>();
  readonly #halos = new Map<string, HTMLCanvasElement>();
  #tone: "way" | "good" | "bad" = "way";
  #isStill = false;
  #isInPage = false;
  /** For a room full of people. */
  #isLarge = false;
  #request = 0;
  #last = 0;
  #release: (() => void) | undefined;
  #wasDragged = false;

  mount(root: HTMLElement, canvas: HTMLCanvasElement, events: StageEvents): void {
    this.#root = root;
    this.#canvas = canvas;
    this.#events = events;
    this.#context = canvas.getContext("2d");
    const onDown = (event: PointerEvent) => this.#onDown(event);
    const onWheel = (event: WheelEvent) => this.#onWheel(event);
    root.addEventListener("pointerdown", onDown);
    root.addEventListener("wheel", onWheel, { passive: false });
    this.#release = () => {
      root.removeEventListener("pointerdown", onDown);
      root.removeEventListener("wheel", onWheel);
    };
    this.wake();
  }

  unmount(): void {
    this.#release?.();
    cancelAnimationFrame(this.#request);
    this.#request = 0;
    this.#root = undefined;
    this.#canvas = undefined;
    this.#context = null;
  }

  /** The page around it scrolls: the wheel alone belongs to that. */
  setInPage(isInPage: boolean): void {
    this.#isInPage = isInPage;
  }

  setStill(isStill: boolean): void {
    this.#isStill = isStill;
  }

  attachWorld(element: HTMLElement | null): void {
    this.#world = element;
  }

  attachStep(key: string, element: HTMLElement | null): void {
    if (element) this.#steps.set(key, element);
    else this.#steps.delete(key);
  }

  attachMessage(element: HTMLElement | null): void {
    this.#message = element;
  }

  attachNote(element: HTMLElement | null): void {
    this.#note = element;
  }

  /** After the texts have changed. */
  measure(tone: "way" | "good" | "bad", isLarge: boolean): void {
    this.#tone = tone;
    this.#isLarge = isLarge;
    this.#aim();
    this.wake();
  }

  resize(width: number, height: number, ratio: number): void {
    this.#size = { width, height, ratio };
    if (this.#canvas) {
      this.#canvas.width = Math.round(width * ratio);
      this.#canvas.height = Math.round(height * ratio);
    }
    this.#aim();
    if (!this.#isPlaced && width > 1) this.#settle();
    this.wake();
  }

  /**
   * Another way, or the same one in another view. `cameFrom` says out of which shape a new one
   * grows: then the steps fly out of their group, and back into it.
   */
  show(
    journey: Journey,
    layout: FlowLayout,
    edges: readonly Edge[],
    canMove: boolean,
    cameFrom?: (key: string) => string | undefined,
  ): void {
    const before = new Map<string, Point>();
    for (const key of this.#layout?.cells.keys() ?? []) {
      const { x, y } = this.#place(key);
      before.set(key, { x, y });
    }
    const isSame = this.#journey?.view === journey.view && cameFrom !== undefined;
    this.#journey = journey;
    this.#layout = layout;
    this.#edges = edges;
    this.#canMove = canMove;
    if (cameFrom === undefined) {
      this.#moved.clear();
      this.#events?.onMoved(false);
      this.#cameraState = { ...this.#cameraState, isOwn: false };
      this.#isPlaced = false;
    }
    const rows = this.#rowGoals();
    if (!isSame || this.#rows.length !== layout.rows) this.#rows = rows.map(spring);
    if (cameFrom && !isSame) {
      this.#moved.clear();
      this.#events?.onMoved(false);
      this.#cameraState = { ...this.#cameraState, isOwn: false };
      for (const [key, cell] of layout.cells) {
        const old = before.get(key) ?? before.get(cameFrom(key) ?? "");
        if (!old || this.#isStill) continue;
        const [dx, dy] = [spring(old.x - cell.x), spring(old.y - (rows[cell.row] ?? 0))];
        dx.to = 0;
        dy.to = 0;
        this.#moved.set(key, { dx, dy });
      }
    }
    for (const { key, w } of layout.areas) {
      if (!this.#areas.has(key)) {
        this.#areas.set(key, { glow: spring(0), outline: noiseAround(`${key}${w}`, OUTLINE) });
      }
    }
    this.#aim();
    if (!this.#isPlaced && this.#size.width > 1) this.#settle();
    this.wake();
  }

  /** At this stop, without the way between. */
  jump(at: number): void {
    this.#moving = undefined;
    const now = performance.now();
    for (let i = 0; i <= at; i += 1) {
      // Reached long ago, unless it is new.
      if (!this.#since.has(i) || i === at) this.#since.set(i, i === at ? now : now - COOL_MS);
    }
    for (const i of this.#since.keys()) if (i > at) this.#since.delete(i);
    this.#at = at;
    this.#landed = at;
    this.#aim();
    this.wake();
  }

  /** From the stop before to this one. `done` when the message has landed. */
  travel(at: number, speed: number, done: () => void): void {
    const from = this.#journey?.visits[at - 1];
    const to = this.#journey?.visits[at];
    if (!from || !to) return done();
    this.#at = at;
    this.#landed = at - 1;
    const edge = this.#edges.find(({ key }) => key === to.key);
    const far = edge ? lengthOf(this.#line(edge)) : 0;
    this.#moving = {
      edge,
      from: from.place,
      to: to.place,
      since: performance.now(),
      ms: travelTime(far) / speed,
      done,
    };
    this.#aim();
    this.wake();
  }

  /* ----------------------------------------------------------------- Camera */

  follow(): void {
    this.#setCamera({ isOwn: false });
    this.#aim();
    this.wake();
  }

  zoomBy(factor: number, at?: Point): void {
    const { x, y, z } = this.#camera;
    const { height, width } = this.#size;
    const own = at ?? { x: width / 2, y: height / 2 };
    const next = clamp(z.to * factor, FURTHEST, NEAREST);
    x.to = own.x - ((own.x - x.to) / z.to) * next;
    y.to = own.y - ((own.y - y.to) / z.to) * next;
    z.to = next;
    this.#setCamera({ isOwn: true });
    this.#aim();
    this.wake();
  }

  /** Begins small at this point, and grows from there. */
  growFrom({ x, y }: Point): void {
    const { metrics } = this.#layout ?? {};
    if (!metrics) return;
    const { h, w } = this.#extent();
    Object.assign(this.#camera.x, { at: x - (w * SEED) / 2, v: 0 });
    Object.assign(this.#camera.y, { at: y - (h * SEED) / 2, v: 0 });
    Object.assign(this.#camera.z, { at: SEED, v: 0 });
    // There is no room for a note yet.
    this.#rows.forEach((one, row) =>
      Object.assign(one, { at: HEAD + row * (metrics.h + metrics.gapY), v: 0 }),
    );
    this.wake();
  }

  /** For the keyboard: what has the focus is in sight. */
  reveal(key: string): void {
    if (!this.#layout?.cells.has(key) || !this.#canMove) return;
    const { h, w, x: left, y: top } = this.#place(key);
    const { x, y, z } = this.#camera;
    const { height, width } = this.#size;
    const at = { x: left * z.to + x.to, y: top * z.to + y.to };
    const air = 24;
    const dx = Math.max(0, air - at.x) - Math.max(0, at.x + w * z.to + air - width);
    const dy = Math.max(0, air - at.y) - Math.max(0, at.y + h * z.to + air - height);
    if (dx === 0 && dy === 0) return;
    x.to += dx;
    y.to += dy;
    this.#setCamera({ isOwn: true });
    this.wake();
  }

  #setCamera(change: Partial<CameraState>): void {
    const next = { ...this.#cameraState, ...change };
    if (next.isOwn === this.#cameraState.isOwn && next.isClose === this.#cameraState.isClose)
      return;
    this.#cameraState = next;
    this.#events?.onCamera(next);
  }

  /** The step whose note is open. */
  #told(): Place | undefined {
    return this.#journey?.places.get(this.#journey.visits[this.#at]?.place ?? "");
  }

  /** As wide as the area of their step allows. */
  #sizeTexts(z: number): void {
    const place = this.#told();
    const layout = this.#layout;
    if (!place || !layout) return;
    const { from, to } = noteSpace(layout, this.#edges, place);
    const cell = layout.cells.get(place.key);
    const center = (cell?.x ?? 0) + (cell?.w ?? 0) / 2;
    const card = place.area === null ? 220 : 2 * Math.min(center - from, to - center) * z;
    const fit = (element: HTMLElement | null, width: number, least: number): Size => {
      if (!element) return NONE;
      element.style.maxWidth = `${Math.round(Math.max(least, width))}px`;
      return { w: element.offsetWidth, h: element.offsetHeight };
    };
    this.#messageSize = fit(this.#message, card, 150);
    this.#noteSize = fit(this.#note, (to - from) * z, 180);
  }

  /** How large everything is, without the camera. */
  #extent(): { w: number; h: number; room: number; fit: number } {
    const layout = this.#layout;
    if (!layout) return { w: 1, h: 1, room: 0, fit: 1 };
    const { metrics, rows, width } = layout;
    const plain = HEAD + rows * metrics.h + (rows - 1) * metrics.gapY + FOOT;
    const own = AIR * 3 + this.#messageSize.h + this.#noteSize.h;
    const { height, width: seen } = this.#size;
    // The note keeps its size, whatever the camera does: it is part of what has to fit.
    const roomFor = Math.max(ROOM, own);
    const fit = clamp(
      Math.min((seen - 40) / width, (height - 36 - roomFor) / plain),
      FURTHEST,
      this.#isLarge ? 1.9 : 1.25,
    );
    return { w: width, h: plain, room: roomFor, fit };
  }

  #rowGoals(z = this.#camera.z.to): number[] {
    const layout = this.#layout;
    if (!layout) return [];
    const active = this.#rowOf(this.#at);
    const { room } = this.#extent();
    return Array.from(
      { length: layout.rows },
      (_, row) =>
        HEAD + row * (layout.metrics.h + layout.metrics.gapY) + (row > active ? room / z : 0),
    );
  }

  #rowOf(at: number): number {
    const place = this.#journey?.visits[at]?.place;
    return this.#layout?.cells.get(place ?? "")?.row ?? 0;
  }

  /** Where everything should be now. */
  #aim(): void {
    const layout = this.#layout;
    if (!layout) return;
    const { x, y, z } = this.#camera;
    const { height, width } = this.#size;
    const isOwn = this.#cameraState.isOwn;
    // A narrow note is higher, and then the picture has to be smaller.
    this.#sizeTexts(z.to);
    const zoomOf = ({ fit }: { fit: number }) =>
      this.#canMove && fit < READABLE && this.#at > 0 ? Math.max(fit, 0.92) : fit;
    // Each makes the other a little smaller, until both fit.
    for (let round = 0; !isOwn && round < 4; round += 1) this.#sizeTexts(zoomOf(this.#extent()));
    const world = this.#extent();
    const isTooLarge = this.#canMove && world.fit < READABLE;
    // Before it leaves, all of the way is seen, however long it is.
    const isClose = isTooLarge && this.#at > 0;
    if (!isOwn) z.to = zoomOf(world);
    this.#setCamera({ isClose });
    this.#rowGoals().forEach((goal, row) => {
      const own = this.#rows[row];
      if (own) own.to = goal;
    });
    if (this.#cameraState.isOwn) return;
    const total = world.h * z.to + world.room;
    if (!isClose) {
      x.to = (width - world.w * z.to) / 2;
      y.to = Math.max(8, (height - total) / 2 - 4);
      return;
    }
    const cell = layout.cells.get(this.#journey?.visits[this.#at]?.place ?? "");
    if (!cell) return;
    const within = (wanted: number, size: number, seen: number) =>
      size <= seen - 24 ? (seen - size) / 2 : clamp(wanted, seen - size - 12, 12);
    const middle = { x: cell.x + cell.w / 2, y: (this.#rows[cell.row]?.to ?? 0) + cell.h / 2 };
    x.to = within(width / 2 - middle.x * z.to, world.w * z.to, width);
    y.to = within(height / 2 - middle.y * z.to - world.room / 2, total, height);
  }

  /** Everything at its place at once. */
  #settle(): void {
    this.#isPlaced = true;
    const { x, y, z } = this.#camera;
    for (const one of [x, y, z, ...this.#rows]) {
      one.at = one.to;
      one.v = 0;
    }
  }

  /* --------------------------------------------------------------- The hand */

  /** True once after a step was dragged: then the click that follows means nothing. */
  tookClick(): boolean {
    const was = this.#wasDragged;
    this.#wasDragged = false;
    return was;
  }

  reset(): void {
    for (const { dx, dy } of this.#moved.values()) {
      dx.to = 0;
      dy.to = 0;
    }
    this.#events?.onMoved(false);
    this.wake();
  }

  #onDown(event: PointerEvent): void {
    const root = this.#root;
    const target = event.target as Element | null;
    if (!root || event.button !== 0 || target?.closest("[data-keep]")) return;
    const key = target?.closest<HTMLElement>("[data-step]")?.dataset["step"];
    this.#wasDragged = false;
    if (key === undefined && !this.#canMove) return;
    const start = { x: event.clientX, y: event.clientY };
    const { x, y, z } = this.#camera;
    const camera = { x: x.to, y: y.to };
    const own = key === undefined ? undefined : this.#movedOf(key);
    const home = own ? { x: own.dx.at, y: own.dy.at } : { x: 0, y: 0 };
    const others = new Map(
      [...this.#moved].map(([one, { dx, dy }]) => [one, { x: dx.to, y: dy.to }]),
    );
    let isDragging = false;
    const onMove = (move: PointerEvent) => {
      const [dx, dy] = [move.clientX - start.x, move.clientY - start.y];
      if (!isDragging && Math.hypot(dx, dy) < 5) return;
      isDragging = true;
      root.classList.add("is-dragging");
      if (own && key !== undefined) {
        this.#wasDragged = true;
        own.dx.at = own.dx.to = home.x + dx / z.at;
        own.dy.at = own.dy.to = home.y + dy / z.at;
        this.#makeRoom(key, others);
      } else {
        x.at = x.to = camera.x + dx;
        y.at = y.to = camera.y + dy;
        this.#setCamera({ isOwn: true });
      }
      this.wake();
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      root.classList.remove("is-dragging");
      if (own && isDragging) this.#events?.onMoved(true);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }

  #onWheel(event: WheelEvent): void {
    if (!this.#canMove || !this.#root) return;
    if (this.#isInPage && !event.ctrlKey) return;
    event.preventDefault();
    const { left, top } = this.#root.getBoundingClientRect();
    this.zoomBy(Math.exp(-event.deltaY * 0.0014), {
      x: event.clientX - left,
      y: event.clientY - top,
    });
  }

  #movedOf(key: string): Moved {
    const own = this.#moved.get(key) ?? { dx: spring(0), dy: spring(0) };
    this.#moved.set(key, own);
    return own;
  }

  /** What is in the way of a dragged step goes to the side, and comes back when it is gone. */
  #makeRoom(held: string, before: ReadonlyMap<string, Point>): void {
    const layout = this.#layout;
    if (!layout) return;
    const air = 10;
    const boxes = [...layout.cells].map(([key, cell]) => {
      const { dx, dy } = this.#moved.get(key) ?? { dx: spring(0), dy: spring(0) };
      const home = before.get(key) ?? { x: 0, y: 0 };
      const isHeld = key === held;
      const base = this.#rows[cell.row]?.to ?? 0;
      return {
        key,
        cell,
        isHeld,
        x: cell.x + (isHeld ? dx.to : home.x),
        y: base + (isHeld ? dy.to : home.y),
      };
    });
    boxes.sort((a, b) => Number(b.isHeld) - Number(a.isHeld));
    for (let round = 0; round < 6; round += 1) {
      for (const [i, a] of boxes.entries()) {
        for (const b of boxes.slice(i + 1)) {
          const right = a.x + a.cell.w + air - b.x;
          const left = b.x + b.cell.w + air - a.x;
          const down = a.y + a.cell.h + air - b.y;
          const up = b.y + b.cell.h + air - a.y;
          if (right <= 0 || left <= 0 || down <= 0 || up <= 0) continue;
          const least = Math.min(right, left, down, up);
          if (least === down) b.y += down;
          else if (least === up) b.y -= up;
          else if (least === right) b.x += right;
          else b.x -= left;
        }
      }
    }
    for (const { cell, isHeld, key, x, y } of boxes) {
      if (isHeld) continue;
      const [dx, dy] = [x - cell.x, y - (this.#rows[cell.row]?.to ?? 0)];
      if (dx === 0 && dy === 0 && !this.#moved.has(key)) continue;
      const own = this.#movedOf(key);
      own.dx.to = dx;
      own.dy.to = dy;
    }
  }

  /* ------------------------------------------------------------------ Places */

  #place(key: string): Point & Size {
    const cell = this.#layout?.cells.get(key);
    if (!cell) return { x: 0, y: 0, ...NONE };
    const own = this.#moved.get(key);
    return {
      x: cell.x + (own?.dx.at ?? 0),
      y: (this.#rows[cell.row]?.at ?? 0) + (own?.dy.at ?? 0),
      w: cell.w,
      h: cell.h,
    };
  }

  /** A line as it is now: it hangs on its two steps like elastic. */
  #line({ corners, from, to }: Edge): Point[] {
    const [a, b] = [this.#moved.get(from), this.#moved.get(to)];
    const last = Math.max(1, corners.length - 1);
    return corners.map(({ dy, row, x }: Corner, at) => {
      const part = at / last;
      const top = this.#rows[row]?.at ?? this.#bottom() - dy;
      return {
        x: x + (a?.dx.at ?? 0) * (1 - part) + (b?.dx.at ?? 0) * part,
        y: top + dy + (a?.dy.at ?? 0) * (1 - part) + (b?.dy.at ?? 0) * part,
      };
    });
  }

  #bottom(): number {
    const { h, room } = this.#extent();
    return h + room / this.#camera.z.at;
  }

  /** Under its step, so that the name stays readable. */
  #dock(key: string): Point {
    const { h, w, x, y } = this.#place(key);
    const z = this.#camera.z.at;
    const isBetween = this.#journey?.places.get(key)?.area === null;
    return {
      x: x + w / 2,
      y: isBetween ? y + h / 2 : y + h + (AIR + this.#messageSize.h / 2) / z,
    };
  }

  #path({ edge, from, to }: Moving): { points: Point[]; lead: number; line: number } {
    const [start, end] = [this.#dock(from), this.#dock(to)];
    if (!edge) return { points: [end, end], lead: 0, line: 1 };
    const line = this.#line(edge);
    const [first, last] = [line[0] as Point, line.at(-1) as Point];
    const away = [start, { x: first.x, y: start.y }];
    return {
      points: [...away, ...line, { x: last.x, y: end.y }, end],
      lead: lengthOf([...away, first]),
      line: lengthOf(line),
    };
  }

  /* -------------------------------------------------------------- Every frame */

  wake(): void {
    if (this.#request === 0 && this.#canvas) {
      this.#last = performance.now();
      this.#request = requestAnimationFrame((time) => this.#frame(time));
    }
  }

  #frame(time: number): void {
    this.#request = 0;
    if (!this.#canvas) return;
    const passed = Math.max(0, (time - this.#last) / 1000);
    this.#last = time;
    let isMoving = this.#move(passed);
    if (this.#isStill) {
      const springs = [
        ...Object.values(this.#camera),
        ...this.#rows,
        ...[...this.#moved.values()].flatMap(({ dx, dy }) => [dx, dy]),
        ...[...this.#areas.values()].map(({ glow }) => glow),
      ];
      for (const one of springs) {
        one.at = one.to;
        one.v = 0;
      }
      isMoving = false;
    }
    const isCooling = !this.#isStill && time - (this.#since.get(this.#at) ?? 0) < COOL_MS;
    this.#put(time);
    this.#draw(time);
    if (isMoving || isCooling || this.#moving) {
      this.#request = requestAnimationFrame((next) => this.#frame(next));
    }
  }

  #move(passed: number): boolean {
    let isMoving = false;
    const active = this.#journey?.places.get(this.#journey.visits[this.#landed]?.place ?? "")?.area;
    for (const [key, { glow }] of this.#areas) glow.to = key === active ? 1 : 0;
    const { x, y, z } = this.#camera;
    const { count, step } = stepsOf(passed);
    for (let i = 0; i < count; i += 1) {
      isMoving = false;
      // One after the other: every spring has to move.
      for (const one of [x, y]) if (pull(one, 78, 17.4, 0.05, step)) isMoving = true;
      if (pull(z, 78, 17.4, 0.0005, step)) isMoving = true;
      for (const row of this.#rows) if (pull(row, 110, 20.5, 0.05, step)) isMoving = true;
      for (const { dx, dy } of this.#moved.values()) {
        if (pull(dx, 130, 21, 0.05, step)) isMoving = true;
        if (pull(dy, 130, 21, 0.05, step)) isMoving = true;
      }
      for (const { glow } of this.#areas.values())
        if (pull(glow, 40, 13, 0.004, step)) isMoving = true;
    }
    return isMoving;
  }

  /** The texts are elements of the page: they get their places. */
  #put(time: number): void {
    const layout = this.#layout;
    if (!layout) return;
    const { x, y, z } = this.#camera;
    if (this.#world) {
      this.#world.style.transform = `translate3d(${x.at.toFixed(2)}px, ${y.at.toFixed(2)}px, 0) scale(${z.at.toFixed(4)})`;
    }
    for (const [key, element] of this.#steps) {
      const at = this.#place(key);
      element.style.transform = `translate3d(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px, 0)`;
    }
    this.#putMessage(time);
    this.#putNote();
  }

  #putMessage(time: number): void {
    const { x, y, z } = this.#camera;
    const { h, w } = this.#messageSize;
    const moving = this.#moving;
    let at = this.#dock(this.#journey?.visits[this.#landed]?.place ?? "");
    let size = 1;
    if (moving) {
      const { lead, line, points } = this.#path(moving);
      const part = Math.min(1, (time - moving.since) / moving.ms);
      const far = ease(clamp(part, 0, 1)) * lengthOf(points);
      // Around corners in a bow.
      const near = [-16, 0, 16].map((by) => pointAt(points, far + by));
      at = {
        x: near.reduce((sum, one) => sum + one.x, 0) / 3,
        y: near.reduce((sum, one) => sum + one.y, 0) / 3,
      };
      size = 1 - 0.16 * Math.sin(Math.PI * clamp(part, 0, 1));
      this.#drawn = clamp((far - lead) / Math.max(1, line), 0, 1);
      if (part >= 1) {
        this.#moving = undefined;
        this.#landed = this.#at;
        this.#since.set(this.#at, time);
        moving.done();
      }
    }
    this.#head = at;
    if (!this.#message) return;
    // Whole in sight, also at the edge.
    const left = clamp(at.x * z.at + x.at - w / 2, 6, Math.max(6, this.#size.width - w - 6));
    const top = at.y * z.at + y.at - h / 2;
    this.#message.style.transform = `translate3d(${left.toFixed(1)}px, ${top.toFixed(1)}px, 0) scale(${size.toFixed(3)})`;
  }

  #drawn = 1;
  #head: Point = { x: 0, y: 0 };

  /** Under its step, in the same area, where no line runs. */
  #putNote(): void {
    const layout = this.#layout;
    const place = this.#told();
    const cell = layout?.cells.get(place?.key ?? "");
    if (!layout || !cell || !this.#note || !place) return;
    const { key } = place;
    const { x, y, z } = this.#camera;
    const step = this.#place(key);
    const w = this.#noteSize.w / z.at;
    const top = (this.#rows[cell.row]?.at ?? 0) + cell.h;
    const space = noteSpace(layout, this.#edges, place);
    const inWay = [...this.#moved].flatMap(([one, { dx, dy }]) => {
      if (one === key || (Math.abs(dx.at) < 1 && Math.abs(dy.at) < 1)) return [];
      const at = this.#place(one);
      const { room } = this.#extent();
      return at.y + at.h > top && at.y < top + room / z.at ? [[at.x, at.x + at.w] as const] : [];
    });
    const isBetween = place.area === null;
    const middle = isBetween ? (space.from + space.to) / 2 : step.x + step.w / 2;
    const left = freeX(middle - w / 2, w, inWay, [space.from, space.to]);
    const under = (isBetween ? 1 : 2) * AIR + (isBetween ? 0 : this.#messageSize.h);
    this.#note.style.transform = `translate3d(${(left * z.at + x.at).toFixed(1)}px, ${(top * z.at + y.at + under).toFixed(1)}px, 0)`;
  }

  /* ---------------------------------------------------------------- Drawing */

  #draw(time: number): void {
    const context = this.#context;
    const layout = this.#layout;
    if (!context || !layout) return;
    const { height, ratio, width } = this.#size;
    const { x, y, z } = this.#camera;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, width * ratio, height * ratio);
    context.setTransform(z.at * ratio, 0, 0, z.at * ratio, x.at * ratio, y.at * ratio);
    context.lineJoin = "round";
    context.lineCap = "round";
    for (const area of layout.areas) this.#drawArea(context, area);
    const visits = this.#journey?.visits ?? [];
    const numbers = new Map(visits.map(({ key }, at) => [key, at]));
    // What is dark first: then it never lies over the way that was taken.
    for (const edge of this.#edges) this.#drawEdge(context, edge, 1, 0.16, WAY, 1.5);
    for (const edge of this.#edges) {
      const at = numbers.get(edge.key);
      if (at === undefined || at > this.#at) continue;
      const isNow = this.#moving !== undefined && at === this.#at;
      const heat = isNow ? 1 : 1 - clamp((time - (this.#since.get(at) ?? 0)) / COOL_MS, 0, 1);
      const isBad =
        this.#journey?.ending?.outcome === "failure" && edge.isBack && !visits[at]?.isAgain;
      const color = isBad ? RED : WAY;
      const part = isNow ? this.#drawn : 1;
      if (part <= 0) continue;
      this.#drawEdge(context, edge, part, 0.06 + 0.13 * heat, color, 8);
      this.#drawEdge(context, edge, part, 0.62 + 0.38 * heat, color, 2);
    }
    const halo = this.#halo(this.#tone === "bad" ? RED : this.#tone === "good" ? HEX.green : WAY);
    const size = (this.#moving ? 150 : 120) / z.at;
    context.globalAlpha = this.#moving ? 0.7 : 0.4;
    context.drawImage(halo, this.#head.x - size, this.#head.y - size / 2, size * 2, size);
    context.globalAlpha = 1;
  }

  #drawEdge(
    context: CanvasRenderingContext2D,
    edge: Edge,
    part: number,
    alpha: number,
    color: string,
    width: number,
  ): void {
    const all = this.#line(edge);
    const points = part < 1 ? firstPart(all, lengthOf(all) * part) : all;
    const [first] = points;
    if (!first) return;
    // The line to what is not known has a break in it.
    const isOpen = edge.to === "gap";
    context.setLineDash(edge.isBack ? [7, 7] : isOpen ? [14, 9, 2, 9] : []);
    context.beginPath();
    context.moveTo(first.x, first.y);
    points.slice(1).forEach((point, at) => {
      const next = points[at + 2];
      if (!next) context.lineTo(point.x, point.y);
      else {
        const before = points[at] as Point;
        const room = Math.min(
          9,
          Math.hypot(point.x - before.x, point.y - before.y) / 2,
          Math.hypot(next.x - point.x, next.y - point.y) / 2,
        );
        context.arcTo(point.x, point.y, next.x, next.y, room);
      }
    });
    context.lineWidth = width;
    context.strokeStyle = paint(color, alpha);
    context.stroke();
    context.setLineDash([]);
  }

  #drawArea(context: CanvasRenderingContext2D, area: AreaBox): void {
    const own = this.#areas.get(area.key);
    if (!own) return;
    const bottom = this.#bottom();
    const points = around(area.x, 0, area.w, bottom, own.outline);
    const color = AREA_COLOR[area.key];
    const middle = { x: area.x + area.w / 2, y: bottom * 0.4 };
    const fill = context.createRadialGradient(
      middle.x,
      middle.y,
      0,
      middle.x,
      middle.y,
      Math.max(area.w, bottom) * 0.72,
    );
    const glow = own.glow.at;
    fill.addColorStop(0, paint(color, 0.05 + 0.06 * glow));
    fill.addColorStop(1, paint(color, 0.018 + 0.02 * glow));
    context.beginPath();
    points.forEach((point, at) => {
      const next = points[(at + 1) % points.length] as Point;
      const after = points[(at + 2) % points.length] as Point;
      if (at === 0) context.moveTo((point.x + next.x) / 2, (point.y + next.y) / 2);
      context.quadraticCurveTo(next.x, next.y, (next.x + after.x) / 2, (next.y + after.y) / 2);
    });
    context.closePath();
    context.fillStyle = fill;
    context.fill();
    context.lineWidth = 7;
    context.strokeStyle = paint(color, 0.03 + 0.07 * glow);
    context.stroke();
    context.lineWidth = 1.2;
    context.strokeStyle = paint(color, 0.26 + 0.44 * glow);
    context.stroke();
  }

  /** Drawn once: nothing is blurred while something moves. */
  #halo(color: string): HTMLCanvasElement {
    const found = this.#halos.get(color);
    if (found) return found;
    const canvas = document.createElement("canvas");
    canvas.width = 128;
    canvas.height = 128;
    const context = canvas.getContext("2d");
    if (context) {
      const glow = context.createRadialGradient(64, 64, 0, 64, 64, 64);
      glow.addColorStop(0, paint(color, 0.5));
      glow.addColorStop(0.45, paint(color, 0.15));
      glow.addColorStop(1, paint(color, 0));
      context.fillStyle = glow;
      context.fillRect(0, 0, 128, 128);
    }
    this.#halos.set(color, canvas);
    return canvas;
  }
}

const OUTLINE = 84;

/** Around a sheet with round corners, a little uneven, as if it was drawn by hand. */
function around(x: number, y: number, w: number, h: number, noise: readonly number[]): Point[] {
  const round = Math.min(46, w / 3, h / 3);
  const [across, down, bow] = [w - 2 * round, h - 2 * round, (Math.PI / 2) * round];
  const total = 2 * (across + down) + 4 * bow;
  const corner = (cx: number, cy: number, from: number, far: number) => {
    const angle = from + (far / bow) * (Math.PI / 2);
    return { x: cx, y: cy, nx: Math.cos(angle), ny: Math.sin(angle), r: round };
  };
  return noise.map((by, i) => {
    let far = (i / noise.length) * total;
    let at: { x: number; y: number; nx: number; ny: number; r: number } | undefined;
    const parts: [number, (part: number) => NonNullable<typeof at>][] = [
      [across, (one) => ({ x: x + round + one, y, nx: 0, ny: -1, r: 0 })],
      [bow, (one) => corner(x + w - round, y + round, -Math.PI / 2, one)],
      [down, (one) => ({ x: x + w, y: y + round + one, nx: 1, ny: 0, r: 0 })],
      [bow, (one) => corner(x + w - round, y + h - round, 0, one)],
      [across, (one) => ({ x: x + w - round - one, y: y + h, nx: 0, ny: 1, r: 0 })],
      [bow, (one) => corner(x + round, y + h - round, Math.PI / 2, one)],
      [down, (one) => ({ x, y: y + h - round - one, nx: -1, ny: 0, r: 0 })],
      [bow, (one) => corner(x + round, y + round, Math.PI, one)],
    ];
    for (const [length, get] of parts) {
      if (far <= length) {
        at = get(far);
        break;
      }
      far -= length;
    }
    at ??= { x: x + round, y, nx: 0, ny: -1, r: 0 };
    const out = at.r + by * 90;
    return { x: at.x + at.nx * out, y: at.y + at.ny * out };
  });
}

export type { Cell };
