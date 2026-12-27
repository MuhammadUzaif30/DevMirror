import { type Box, type Frame, clamp, makeRoom } from "./layout";
import { type Area, FEW, type Name, type NameInput, placeNames, touches } from "./names";
import type { LandKey } from "./model";

/**
 * Moves and draws the map. React says where everything belongs; from there on, springs
 * bring it there. It runs only while something moves: untouched, nothing is computed.
 */

export interface LandInput {
  key: LandKey;
  color: string;
  box: Box;
  /** Text is inside: the outline is calmer, so that nothing sticks out. */
  isList: boolean;
  /** The open one: straight sides, so that nothing in it is cut off. */
  isOpen: boolean;
}

export interface DotInput {
  key: string;
  land: LandKey;
  /** What it is called, ready to be shown. */
  name: string;
  color: string;
  /** From the middle of its territory. In a list, y is from its top edge. */
  x: number;
  y: number;
  r: number;
  /** In a list: lines to the right start at the edge, not across the text. */
  isRow: boolean;
  /** Out of sight in a list that is scrolled. */
  isGone: boolean;
  isQuiet: boolean;
  isLoose: boolean;
}

export interface LineInput {
  key: string;
  from: string;
  to: string;
}

export interface Lit {
  /** Steps away from what is pointed at. */
  items: ReadonlyMap<string, number>;
  links: ReadonlyMap<string, number>;
  /** The shape that breaks: then red spreads from it. */
  broken?: string;
  /** While something is broken: the shapes to look at. */
  pointed?: ReadonlySet<string> | undefined;
  /** Of lines, from 0 to 1. A whole territory has many. */
  strength?: number;
  /** The dot that is pointed at: what lights up with it says its name, if it is not too much. */
  named?: string;
}

export interface Spring {
  at: number;
  v: number;
  to: number;
}

interface Land extends LandInput {
  x: Spring;
  y: Spring;
  w: Spring;
  h: Spring;
  calm: Spring;
  /** From an island to a sheet. */
  flat: Spring;
  glow: Spring;
  hurt: Spring;
  isOut: boolean;
  /** Thrown: it runs out softly instead of being pulled. */
  isGliding: boolean;
  /** The outline: every corner hangs on a spring of its own. */
  corners: { x: number; y: number; vx: number; vy: number }[];
  noise: number[];
}

interface DotState extends Omit<DotInput, "x" | "y" | "r"> {
  x: Spring;
  y: Spring;
  r: Spring;
  /** Its place in the territory. */
  place: { x: number; y: number };
  light: Spring;
  halo: Spring;
  hurt: Spring;
  isOut: boolean;
}

interface LineState extends LineInput {
  /** How far its middle hangs behind. */
  bx: Spring;
  by: Spring;
  light: Spring;
  /** How much of it is drawn bright, from the near end. */
  drawn: number;
  /** When it starts to light up. */
  since: number;
  isReversed: boolean;
  hurt: Spring;
}

const CORNERS = 44;
const STEP = 1 / 120;
export const RED = "#ff4b55";
const ORANGE = "#ff9d3d";
/** From one step of the wave to the next. */
export const WAVE_MS = 420;

/** How fast something thrown gets slower. */
const GLIDE = 3.4;
/** Slower than this, it was put down, not thrown. In pixels per second. */
const THROWN = 140;
const FASTEST = 4200;
const NEAREST = 2.6;
const FURTHEST = 0.25;
/** Below it, the names in the territories are too small to read. */
const FAR = 0.56;
/** Text and buttons of the page that no name may cover. */
const TEXTS = ".dp-title, .dp-open, .dp-near .dp-row, .dp-near .dp-more, .dp-view, .dp-news";

/** What part of the map is seen: where its origin is on the page, and how large it is. */
export interface View {
  x: number;
  y: number;
  z: number;
}

export const spring = (at: number): Spring => ({ at, v: 0, to: at });

/** Without being pulled: every moment a share of what is left. True while it moves. */
function glide(one: Spring): boolean {
  one.v = (one.to - one.at) * GLIDE;
  one.at += one.v * STEP;
  if (Math.abs(one.to - one.at) > 0.25) return true;
  one.at = one.to;
  one.v = 0;
  return false;
}

/** True while it moves. */
export function pull(one: Spring, stiffness: number, damping: number, small = 0.05): boolean {
  one.v += ((one.to - one.at) * stiffness - one.v * damping) * STEP;
  one.at += one.v * STEP;
  if (Math.abs(one.to - one.at) < small && Math.abs(one.v) < small * 12) {
    one.at = one.to;
    one.v = 0;
    return false;
  }
  return true;
}

const channels = (hex: string) =>
  [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)) as [number, number, number];
const known = new Map<string, [number, number, number]>();
const rgb = (hex: string) => {
  const found = known.get(hex) ?? channels(hex);
  known.set(hex, found);
  return found;
};
const [RED_R, RED_G, RED_B] = channels(RED);

export function paint(hex: string, alpha: number, red = 0): string {
  const [r, g, b] = rgb(hex);
  const mix = (from: number, to: number) => Math.round(from + (to - from) * red);
  return `rgb(${mix(r, RED_R)} ${mix(g, RED_G)} ${mix(b, RED_B)} / ${alpha.toFixed(3)})`;
}

/** The same shape every time for the same territory. */
function randomFrom(text: string) {
  let seed = [...text].reduce((sum, one) => (sum * 31 + one.charCodeAt(0)) >>> 0, 7);
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

/** A soft unevenness around an outline of so many corners. */
export function noiseAround(key: string, corners: number): number[] {
  const random = randomFrom(key);
  const waves = [2, 3, 5].map((n) => ({ n, shift: random() * 7, size: 0.05 / Math.sqrt(n) }));
  return Array.from({ length: corners }, (_, i) =>
    waves.reduce(
      (sum, { n, shift, size }) => sum + Math.sin((i / corners) * 2 * Math.PI * n + shift) * size,
      0,
    ),
  );
}

const noiseFor = (key: string) => noiseAround(key, CORNERS);

/** How far a rounded rectangle reaches in a direction. */
const reach = (w: number, h: number, angle: number, square = 3.4) =>
  1 /
  (Math.abs(Math.cos(angle) / (w / 2)) ** square + Math.abs(Math.sin(angle) / (h / 2)) ** square) **
    (1 / square);

const squareness = ({ key, calm }: Land) => (key === "shared" ? 6 : 3.4 + calm.at * 4.6);

/** Where each corner is on a sheet: from -1 to 1 across it, and which way is out. */
const SHEET = (() => {
  const points: { x: number; y: number; angle: number }[] = [];
  // From the middle of the right side, like the angles of an island.
  const side = (n: number, x: number, y: number, dx: number, dy: number, angle: number) => {
    for (let i = 0; i < n; i += 1) {
      const part = (i + 0.5) / n - 0.5;
      points.push({ x: x + dx * part, y: y + dy * part, angle });
    }
  };
  const corner = (x: number, y: number, from: number) => {
    for (let i = 0; i < 6; i += 1) points.push({ x, y, angle: from + (i / 5) * (Math.PI / 2) });
  };
  side(2, 1, 0.5, 0, 1, 0);
  corner(1, 1, 0);
  side(6, 0, 1, -1, 0, Math.PI / 2);
  corner(-1, 1, Math.PI / 2);
  side(4, -1, 0, 0, -1, Math.PI);
  corner(-1, -1, Math.PI);
  side(6, 0, -1, 1, 0, -Math.PI / 2);
  corner(1, -1, -Math.PI / 2);
  side(2, 1, -0.5, 0, 1, 0);
  return points;
})();
const ROUND = 34;

const isIn = (land: Land, x: number, y: number) => {
  const [dx, dy] = [x - land.x.at, y - land.y.at];
  if (land.flat.at > 0.5) {
    return Math.abs(dx) <= land.w.at / 2 && Math.abs(dy) <= land.h.at / 2;
  }
  return Math.hypot(dx, dy) <= reach(land.w.at, land.h.at, Math.atan2(dy, dx), squareness(land));
};

interface Crack {
  points: { x: number; y: number }[];
}

export class Stage {
  readonly #lands = new Map<LandKey, Land>();
  readonly #dots = new Map<string, DotState>();
  readonly #lines = new Map<string, LineState>();
  readonly #elements = new Map<LandKey, HTMLElement>();
  readonly #halos = new Map<string, HTMLCanvasElement>();
  #canvas: HTMLCanvasElement | undefined;
  #context: CanvasRenderingContext2D | null = null;
  #label: HTMLElement | null = null;
  #labelKey: string | undefined;
  /** The card next to a shape, and how far its row reaches to both sides. */
  #beside: { element: HTMLElement; key: string; left: number; right: number } | undefined;
  #names: ReadonlyMap<string, Name> = new Map();
  /** They appear softly. */
  #namesAt = 0;
  readonly #widths = new Map<string, { text: string; w: number }>();
  #root: HTMLElement | undefined;
  readonly #view = { x: spring(0), y: spring(0), z: spring(1) };
  #isCoasting = false;
  /** Where the user was, while the page shows something itself. */
  #kept: View | undefined;
  /** A territory is open: the map stays as it is. */
  #isFixed = false;
  /** Where the pointer was in the last moments. */
  #trail: { time: number; x: number; y: number }[] = [];
  #isLost = false;
  /** What the dot that is pointed at says about itself. */
  #card: Area | undefined;
  #family: string | undefined;
  #onLost: ((isLost: boolean) => void) | undefined;
  #size = { width: 1, height: 1, ratio: 1 };
  #lit: Lit | undefined;
  #litAt = 0;
  #cracks: Crack[] = [];
  #crackLand: LandKey | undefined;
  #broken: string | undefined;
  #breakAt = 0;
  #heal = spring(0);
  #kicked = new Set<LandKey>();
  #held: { land?: LandKey; dot?: string } = {};
  #pen = 1;
  #request = 0;
  #last = 0;
  #rest = 0;
  #isStill = false;
  #site: string | undefined;

  mount(canvas: HTMLCanvasElement, root: HTMLElement, onLost: (isLost: boolean) => void): void {
    this.#canvas = canvas;
    this.#root = root;
    this.#onLost = onLost;
    this.#context = canvas.getContext("2d");
    this.wake();
  }

  unmount(): void {
    cancelAnimationFrame(this.#request);
    this.#request = 0;
    this.#canvas = undefined;
    this.#context = null;
  }

  /** Without motion, everything is at its place at once. */
  setStill(isStill: boolean): void {
    this.#isStill = isStill;
  }

  /** The text of a territory moves with it. */
  attach(key: LandKey, element: HTMLElement | null): void {
    if (element) this.#elements.set(key, element);
    else this.#elements.delete(key);
    this.#moveText();
  }

  label(element: HTMLElement | null, key: string | undefined): void {
    this.#label = element;
    this.#labelKey = key;
    this.#moveText();
  }

  /** Keeps a card next to a shape, wherever that goes. */
  beside(
    card: { element: HTMLElement; key: string; left: number; right: number } | undefined,
  ): void {
    this.#beside = card;
    this.#moveCard();
  }

  /** The card has become larger or smaller. */
  readonly moveCard = (): void => this.#moveCard();

  resize(width: number, height: number, ratio: number): void {
    const canvas = this.#canvas;
    this.#size = { width, height, ratio };
    if (canvas) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
    }
    this.wake();
  }

  update(
    lands: readonly LandInput[],
    dots: readonly DotInput[],
    lines: readonly LineInput[],
    site?: string,
  ): void {
    const isFirst = this.#lands.size === 0;
    const isOther = !isFirst && site !== this.#site;
    this.#site = site;

    for (const land of this.#lands.values()) land.isOut = true;
    for (const input of lands) {
      const { box, key } = input;
      let land = this.#lands.get(key);
      if (!land) {
        land = {
          ...input,
          x: spring(box.x),
          y: spring(box.y + (isFirst ? 26 : 0)),
          w: spring(isFirst ? box.w * 0.86 : 30),
          h: spring(isFirst ? box.h * 0.86 : 30),
          calm: spring(input.isList ? 1 : 0),
          flat: spring(input.isOpen ? 1 : 0),
          glow: spring(0),
          hurt: spring(0),
          isOut: false,
          isGliding: false,
          corners: [],
          noise: noiseFor(key),
        };
        this.#lands.set(key, land);
      }
      Object.assign(land, input, { isOut: false });
      land.w.to = box.w;
      land.h.to = box.h;
      land.calm.to = input.isList ? 1 : 0;
      land.flat.to = input.isOpen ? 1 : 0;
      if (this.#held.land !== key) {
        // Undone, or opened, while it was still on its way.
        if (Math.hypot(land.x.to - box.x, land.y.to - box.y) > 8) land.isGliding = false;
        land.x.to = box.x;
        land.y.to = box.y;
      }
    }
    for (const land of this.#lands.values()) {
      if (land.isOut) {
        land.w.to = 0;
        land.h.to = 0;
      }
    }

    for (const dot of this.#dots.values()) dot.isOut = true;
    for (const input of dots) {
      const { x, y, r, ...rest } = input;
      const land = this.#lands.get(input.land);
      let dot = this.#dots.get(input.key);
      if (!dot) {
        dot = {
          ...rest,
          place: { x, y },
          // Something new comes out of the middle of its territory.
          x: spring((land?.x.at ?? 0) + (isFirst ? x : 0)),
          y: spring((land?.y.at ?? 0) + (isFirst ? y : 0)),
          r: spring(0),
          light: spring(0),
          halo: spring(0),
          hurt: spring(0),
          isOut: false,
        };
        this.#dots.set(input.key, dot);
      }
      Object.assign(dot, rest, { place: { x, y }, isOut: false });
      dot.r.to = input.isGone ? 0 : r;
    }
    for (const dot of this.#dots.values()) {
      if (!dot.isOut) continue;
      dot.r.to = 0;
      // The other website: they go back to where the new ones come from.
      if (isOther) dot.place = { x: 0, y: 0 };
    }
    if (isOther && !this.#isStill) this.#ripple();

    const wanted = new Set(lines.map(({ key }) => key));
    for (const key of this.#lines.keys()) if (!wanted.has(key)) this.#lines.delete(key);
    for (const input of lines) {
      if (this.#lines.has(input.key)) continue;
      this.#lines.set(input.key, {
        ...input,
        bx: spring(0),
        by: spring(0),
        light: spring(0),
        drawn: 0,
        since: 0,
        isReversed: false,
        hurt: spring(0),
      });
    }
    this.#aim();
    this.wake();
  }

  /** A list was scrolled: its shapes follow at once. */
  scroll(places: ReadonlyMap<string, { x: number; y: number; isGone: boolean }>): void {
    for (const [key, { x, y, isGone }] of places) {
      const dot = this.#dots.get(key);
      if (!dot) continue;
      dot.y.at += y - dot.place.y;
      dot.place = { x, y };
      dot.isGone = isGone;
      dot.r.to = isGone ? 0 : 5.5;
      dot.r.at = dot.r.to;
    }
    this.#aim();
    this.wake();
  }

  /** What is lit from now on, or what breaks. */
  light(lit: Lit | undefined): void {
    const before = this.#lit;
    if (before === lit) return;
    this.#lit = lit;
    if (lit?.named !== before?.named) this.#names = new Map();
    this.#litAt = performance.now();
    // Pointing at a part of it is not another wave.
    const isSame = lit?.broken === before?.broken && lit?.links === before?.links;
    if (lit?.broken !== undefined) {
      if (!isSame) this.#break(lit.broken);
    } else if (before?.broken !== undefined) {
      // Everything flies back.
      this.#heal.to = 0;
      if (!this.#isStill) this.#ripple();
    }
    for (const line of this.#lines.values()) {
      const step = lit?.links.get(line.key);
      const wasLit =
        before?.links.has(line.key) === true &&
        before.broken === lit?.broken &&
        (lit?.broken === undefined || isSame);
      if (step === undefined || !lit) continue;
      const [near, far] = [lit.items.get(line.from) ?? 0, lit.items.get(line.to) ?? 0];
      line.isReversed = near > far;
      if (!wasLit) {
        line.drawn = this.#isStill ? 1 : 0;
        line.since =
          this.#litAt + (lit.broken === undefined ? step * 90 : (step - 1) * WAVE_MS + 160);
      }
    }
    this.wake();
  }

  #break(key: string): void {
    const dot = this.#dots.get(key);
    const land = dot && this.#lands.get(dot.land);
    if (!dot || !land) return;
    this.#broken = key;
    this.#breakAt = performance.now();
    this.#kicked = new Set([dot.land]);
    this.#crackLand = dot.land;
    this.#heal.to = 1;
    this.#heal.at = this.#isStill ? 1 : 0;
    this.#heal.v = 0;
    const random = randomFrom(key);
    // In a list they stay left of the names.
    const strip = dot.isRow ? 13 : Infinity;
    this.#cracks = Array.from({ length: dot.isRow ? 4 : 7 }, (_, i) => {
      const start = dot.isRow ? (i % 2 === 0 ? -1 : 1) * Math.PI * 0.5 : (i / 7) * 2 * Math.PI;
      let angle = start + (random() - 0.5) * 0.6;
      const points = [{ x: Math.cos(angle) * 6, y: Math.sin(angle) * 6 }];
      const length = (dot.isRow ? 6 + i * 3 : 6) + Math.floor(random() * 7);
      for (let k = 0; k < length; k += 1) {
        angle = dot.isRow ? start + (random() - 0.5) * 1.9 : angle + (random() - 0.5) * 1.5;
        const last = points[points.length - 1] as { x: number; y: number };
        const step = 12 + random() * 22;
        points.push({
          x: clamp(last.x + Math.cos(angle) * step, -strip, strip),
          y: last.y + Math.sin(angle) * step,
        });
      }
      return { points };
    });
    if (this.#isStill) return;
    // It gives way, and everything in it is thrown a little.
    for (const corner of land.corners) {
      const [dx, dy] = [corner.x - dot.x.at, corner.y - dot.y.at];
      const far = Math.max(40, Math.hypot(dx, dy));
      corner.vx += (dx / far) * 420 * (0.4 + random());
      corner.vy += (dy / far) * 420 * (0.4 + random());
    }
  }

  /* ------------------------------------------------------------------- View */

  /** A point of the page, on the map. */
  toMap(x: number, y: number): { x: number; y: number } {
    const { x: ox, y: oy, z } = this.#view;
    return { x: (x - ox.at) / z.at, y: (y - oy.at) / z.at };
  }

  get zoom(): number {
    return this.#view.z.at;
  }

  #aimView({ x, y, z }: View): void {
    this.#isCoasting = false;
    this.#view.x.to = x;
    this.#view.y.to = y;
    this.#view.z.to = z;
    this.wake();
  }

  /** What is under the pointer stays under it. */
  zoomAt(x: number, y: number, factor: number): void {
    if (this.#isFixed) return;
    const point = this.toMap(x, y);
    const z = clamp(this.#view.z.to * factor, Math.min(FURTHEST, this.#view.z.to), NEAREST);
    this.#aimView({ x: x - point.x * z, y: y - point.y * z, z });
  }

  pan(dx: number, dy: number): void {
    if (this.#isFixed) return;
    this.#isCoasting = false;
    for (const [one, by] of [
      [this.#view.x, dx],
      [this.#view.y, dy],
    ] as const) {
      one.at += by;
      one.to = one.at;
      one.v = 0;
    }
    this.#view.z.to = this.#view.z.at;
    this.wake();
  }

  /** Brings a part of the map into a part of the window. */
  viewOf(part: Frame, into: Frame, most: number): View {
    const [w, h] = [part.right - part.left, part.bottom - part.top];
    const z = Math.min(most, (into.right - into.left) / w, (into.bottom - into.top) / h);
    return {
      x: (into.left + into.right) / 2 - ((part.left + part.right) / 2) * z,
      y: (into.top + into.bottom) / 2 - ((part.top + part.bottom) / 2) * z,
      z,
    };
  }

  /** The user goes there. */
  goTo(view: View): void {
    this.#kept = undefined;
    this.#aimView(view);
  }

  /** The page shows something. Afterwards, `giveBack` goes to where the user was. */
  show(view: View, isFixed: boolean): void {
    const { x, y, z } = this.#view;
    this.#kept ??= { x: x.to, y: y.to, z: z.to };
    this.#isFixed = isFixed;
    this.#aimView(view);
  }

  giveBack(): void {
    this.#isFixed = false;
    if (this.#kept) this.goTo(this.#kept);
  }

  /* ------------------------------------------------------------------ Touch */

  /** The shape or territory at a point of the page. */
  pick(pageX: number, pageY: number): { land?: LandKey; dot?: string } {
    const { x, y } = this.toMap(pageX, pageY);
    let best: DotState | undefined;
    let least = 9 / Math.min(1, this.zoom);
    for (const dot of this.#dots.values()) {
      if (dot.isOut || dot.isGone || dot.isRow || dot.r.to < 3) continue;
      const away = Math.hypot(dot.x.at - x, dot.y.at - y) - dot.r.at;
      if (away < least) {
        least = away;
        best = dot;
      }
    }
    if (best) return { dot: best.key, land: best.land };
    for (const land of this.#lands.values()) {
      if (land.isOut) continue;
      if (isIn(land, x, y)) return { land: land.key };
    }
    return {};
  }

  boxOf(key: LandKey): Box | undefined {
    const land = this.#lands.get(key);
    return land && { x: land.x.to, y: land.y.to, w: land.w.to, h: land.h.to };
  }

  /** Where it is at this moment, also on its way. */
  placeOf(key: LandKey): { x: number; y: number } | undefined {
    const land = this.#lands.get(key);
    return land && { x: land.x.at, y: land.y.at };
  }

  pointOf(key: string): { x: number; y: number } | undefined {
    const dot = this.#dots.get(key);
    return dot && { x: dot.x.at, y: dot.y.at };
  }

  /** For the speed at the end. */
  follow(x: number, y: number): void {
    const time = performance.now();
    this.#trail = [...this.#trail.filter((one) => time - one.time < 90), { time, x, y }];
  }

  /** How fast the pointer was when it let go, in pixels per second. */
  #speed(): { x: number; y: number } {
    const [first, last] = [this.#trail[0], this.#trail.at(-1)];
    this.#trail = [];
    const none = { x: 0, y: 0 };
    if (!first || !last || this.#isStill) return none;
    // It was held still before.
    if (performance.now() - last.time > 60) return none;
    const passed = Math.max(0.016, (last.time - first.time) / 1000);
    const [x, y] = [(last.x - first.x) / passed, (last.y - first.y) / passed];
    const speed = Math.hypot(x, y);
    if (speed < THROWN) return none;
    const part = Math.min(1, FASTEST / speed);
    return { x: x * part, y: y * part };
  }

  /** Something that is still on its way can be caught. True if it was. */
  hold(key: LandKey | undefined): boolean {
    this.#trail = [];
    const wasCoasting = this.#isCoasting;
    if (wasCoasting) this.pan(0, 0);
    const land = key && this.#lands.get(key);
    if (!land || !land.isGliding) return wasCoasting;
    land.isGliding = false;
    land.x.to = land.x.at;
    land.y.to = land.y.at;
    return true;
  }

  /** Let go: it glides on. Returns where the territory comes to rest. */
  throwLand(key: LandKey): Box | undefined {
    const land = this.#lands.get(key);
    if (!land) return undefined;
    const { x, y } = this.#speed();
    const far = GLIDE * this.zoom;
    land.x.to = land.x.at + x / far;
    land.y.to = land.y.at + y / far;
    land.isGliding = x !== 0 || y !== 0;
    land.box = { ...land.box, x: land.x.to, y: land.y.to };
    return land.box;
  }

  throwView(): void {
    const { x, y } = this.#speed();
    this.#view.x.to = this.#view.x.at + x / GLIDE;
    this.#view.y.to = this.#view.y.at + y / GLIDE;
    this.#isCoasting = x !== 0 || y !== 0;
    this.wake();
  }

  /** The others make room for the one that moves. */
  #makeRoom(land: Land): void {
    // Next to an open one, all have their place: it only stretches there.
    if (this.#isFixed) return;
    const boxes = new Map<LandKey, Box>();
    for (const one of this.#lands.values()) if (!one.isOut) boxes.set(one.key, one.box);
    boxes.set(land.key, { ...land.box, x: land.x.at, y: land.y.at });
    for (const [key, { x, y }] of makeRoom(boxes, land.key)) {
      const one = this.#lands.get(key);
      if (!one || one === land) continue;
      one.x.to = x;
      one.y.to = y;
    }
  }

  /** It is under the finger, and the others make room. */
  dragLand(key: LandKey, x: number, y: number): void {
    const land = this.#lands.get(key);
    if (!land) return;
    this.#held = { land: key };
    land.isGliding = false;
    for (const [axis, value] of [
      [land.x, x],
      [land.y, y],
    ] as const) {
      axis.to = value;
      axis.at = value;
      axis.v = 0;
    }
    this.#makeRoom(land);
    this.#aim();
    this.wake();
  }

  /** A shape can be pulled over the edge: the territory stretches after it. */
  dragDot(key: string, x: number, y: number): void {
    const dot = this.#dots.get(key);
    const land = dot && this.#lands.get(dot.land);
    if (!dot || !land) return;
    this.#held = { dot: key };
    const [dx, dy] = [x - land.x.at, y - land.y.at];
    const far = Math.hypot(dx, dy);
    const edge = reach(land.w.at, land.h.at, Math.atan2(dy, dx)) - 14;
    // The further out, the harder it pulls back.
    const part = far > edge ? (edge + (far - edge) * (90 / (90 + far - edge))) / far : 1;
    for (const [axis, value] of [
      [dot.x, land.x.at + dx * part],
      [dot.y, land.y.at + dy * part],
    ] as const) {
      axis.at = value;
      axis.to = value;
      axis.v = 0;
    }
    this.wake();
  }

  /** Both sides follow the pointer, so that the middle stays. */
  dragSize(key: LandKey, w: number, h: number): void {
    const land = this.#lands.get(key);
    if (!land) return;
    land.box = { ...land.box, w, h };
    land.w.to = w;
    land.h.to = h;
    land.w.at = w;
    land.h.at = h;
    this.dragLand(key, land.x.at, land.y.at);
  }

  /** Where the shape is in its territory, in thousandths. */
  shareOf(key: string): { x: number; y: number } | undefined {
    const dot = this.#dots.get(key);
    const land = dot && this.#lands.get(dot.land);
    if (!dot || !land) return undefined;
    const share = (value: number, size: number) =>
      Math.round(clamp(value / size + 0.5, 0.08, 0.92) * 1000);
    return { x: share(dot.x.at - land.x.at, land.w.at), y: share(dot.y.at - land.y.at, land.h.at) };
  }

  drop(): void {
    this.#held = {};
    for (const land of this.#lands.values()) {
      if (land.isOut) continue;
      land.x.to = land.box.x;
      land.y.to = land.box.y;
    }
    this.#aim();
    this.wake();
  }

  /* ----------------------------------------------------------------- Motion */

  /** Where everything wants to be now. */
  #aim(): void {
    const lit = this.#lit;
    const isBroken = lit?.broken !== undefined;
    const now = performance.now();
    const since = now - (isBroken ? this.#breakAt : this.#litAt);
    const pointed = isBroken ? lit?.pointed : undefined;
    const isAside = (key: string) =>
      pointed !== undefined && !pointed.has(key) && key !== lit?.broken;
    const reached = (step: number) => this.#isStill || since >= step * WAVE_MS;
    const lands = new Set<LandKey>();
    const hurt = new Set<LandKey>();

    for (const dot of this.#dots.values()) {
      const step = lit?.items.get(dot.key);
      const land = this.#lands.get(dot.land);
      const isHurt = isBroken && step !== undefined && reached(step);
      if (land && this.#held.dot !== dot.key) {
        dot.x.to = land.x.at + dot.place.x;
        dot.y.to = land.y.at + dot.place.y - (dot.isRow ? land.h.at / 2 : 0);
      }
      if (pointed ? pointed.has(dot.key) : step !== undefined) lands.add(dot.land);
      if (isHurt) hurt.add(dot.land);
      dot.hurt.to = isHurt ? 1 : 0;
      dot.light.to = dot.isOut
        ? 0
        : isBroken
          ? isAside(dot.key)
            ? 0.22
            : isHurt || !dot.isQuiet
              ? 1
              : 0.5
          : lit
            ? step === undefined
              ? 0.16
              : 1
            : dot.isQuiet
              ? 0.34
              : 0.86;
      dot.halo.to = isHurt
        ? pointed
          ? pointed.has(dot.key)
            ? 1.7
            : 0
          : 1
        : isBroken
          ? 0.35
          : step === undefined
            ? lit
              ? 0
              : 0.26
            : step === 0
              ? 1
              : 0.75;
    }
    for (const land of this.#lands.values()) {
      land.glow.to = land.isOut
        ? 0
        : isBroken
          ? pointed
            ? lands.has(land.key)
              ? 1
              : 0.25
            : 0.62
          : lit
            ? lands.has(land.key)
              ? 1
              : 0.2
            : 0.42;
      land.hurt.to = hurt.has(land.key) ? 1 : 0;
      if (isBroken && hurt.has(land.key) && !this.#kicked.has(land.key)) {
        this.#kicked.add(land.key);
        this.#shove(land);
      }
    }
    for (const line of this.#lines.values()) {
      const step = lit?.links.get(line.key);
      const isOn = step !== undefined && now >= line.since;
      const isFar = pointed && !pointed.has(line.from) && !pointed.has(line.to);
      line.light.to = isOn ? (isFar ? 0.12 : (lit?.strength ?? 1)) : 0;
      line.hurt.to = isBroken && isOn ? 1 : 0;
    }
  }

  /** The wave hits a territory from the side of what broke. */
  #shove(land: Land): void {
    const from = this.#broken === undefined ? undefined : this.#dots.get(this.#broken);
    if (this.#isStill || !from) return;
    const [dx, dy] = [land.x.at - from.x.at, land.y.at - from.y.at];
    const far = Math.max(1, Math.hypot(dx, dy));
    land.x.v += (dx / far) * 210;
    land.y.v += (dy / far) * 210;
    for (const corner of land.corners) {
      corner.vx += (dx / far) * 260;
      corner.vy += (dy / far) * 260;
    }
  }

  /** One territory after the other takes a breath, from left to right. */
  #ripple(): void {
    const row = [...this.#lands.values()].filter(({ isOut }) => !isOut);
    row.sort((a, b) => a.x.to - b.x.to);
    for (const [at, land] of row.entries()) {
      window.setTimeout(() => {
        for (const corner of land.corners) {
          const [dx, dy] = [corner.x - land.x.at, corner.y - land.y.at];
          const far = Math.max(40, Math.hypot(dx, dy));
          corner.vx += (dx / far) * 330;
          corner.vy += (dy / far) * 330;
        }
        this.wake();
      }, at * 70);
    }
  }

  wake(): void {
    if (this.#request !== 0 || !this.#canvas) return;
    this.#last = 0;
    this.#request = requestAnimationFrame(this.#tick);
  }

  readonly #tick = (now: number): void => {
    this.#request = 0;
    const passed = this.#last === 0 ? 1 / 60 : Math.min(0.05, (now - this.#last) / 1000);
    this.#last = now;
    let isMoving = false;

    if (this.#isStill) {
      this.#jump();
    } else {
      this.#rest += passed;
      for (const land of this.#lands.values()) if (land.isGliding) this.#makeRoom(land);
      this.#aim();
      while (this.#rest >= STEP) {
        this.#rest -= STEP;
        isMoving = this.#move() || isMoving;
      }
      const isWaiting = this.#lit
        ? [...this.#lines.values()].some(
            ({ key, drawn }) => this.#lit?.links.has(key) === true && drawn < 1,
          ) || now - this.#breakAt < 6 * WAVE_MS
        : false;
      isMoving ||= isWaiting || this.#held.land !== undefined || this.#held.dot !== undefined;
    }
    for (const [key, dot] of this.#dots) if (dot.isOut && dot.r.at < 0.3) this.#dots.delete(key);
    for (const [key, land] of this.#lands)
      if (land.isOut && land.w.at < 12) this.#lands.delete(key);
    this.#moveText();
    isMoving = this.#nameDots() || isMoving;
    this.#draw(now);
    this.#look();
    if (isMoving) this.#request = requestAnimationFrame(this.#tick);
  };

  /** Nothing of the map is in the window: the way back should be easy to see. */
  #look(): void {
    const { width, height } = this.#size;
    const [from, to] = [this.toMap(30, 30), this.toMap(width - 30, height - 30)];
    const isLost =
      this.#lands.size > 0 &&
      [...this.#lands.values()].every(
        ({ x, y, w, h }) =>
          x.at + w.at / 2 < from.x ||
          x.at - w.at / 2 > to.x ||
          y.at + h.at / 2 < from.y ||
          y.at - h.at / 2 > to.y,
      );
    if (isLost === this.#isLost) return;
    this.#isLost = isLost;
    this.#onLost?.(isLost);
  }

  /** Without motion: everything is where it belongs at once. */
  #jump(): void {
    const all = (list: readonly Spring[]) => {
      for (const one of list) {
        one.at = one.to;
        one.v = 0;
      }
    };
    all([this.#view.x, this.#view.y, this.#view.z]);
    for (const land of this.#lands.values()) {
      all([land.x, land.y, land.w, land.h, land.calm, land.flat]);
      land.corners = [];
    }
    this.#aim();
    for (const land of this.#lands.values()) all([land.glow, land.hurt]);
    for (const dot of this.#dots.values())
      all([dot.x, dot.y, dot.r, dot.light, dot.halo, dot.hurt]);
    for (const line of this.#lines.values()) {
      all([line.light, line.hurt]);
      line.light.at = line.light.to = this.#lit?.links.has(line.key)
        ? (this.#lit.strength ?? 1)
        : 0;
      line.hurt.at = line.hurt.to = this.#lit?.broken !== undefined ? line.light.at : 0;
      line.drawn = 1;
    }
    all([this.#heal]);
    for (const land of this.#lands.values()) this.#shape(land);
  }

  #move(): boolean {
    const { x, y, z } = this.#view;
    let isMoving = false;
    // The same pull on all three: then the point under the pointer stays where it is.
    if (this.#isCoasting) isMoving = [glide(x), glide(y)].includes(true);
    else {
      isMoving = pull(x, 200, 28) || isMoving;
      isMoving = pull(y, 200, 28) || isMoving;
      isMoving = pull(z, 200, 28, 0.0003) || isMoving;
    }
    this.#isCoasting &&= isMoving;
    for (const land of this.#lands.values()) {
      if (land.isGliding) {
        land.isGliding = [glide(land.x), glide(land.y)].includes(true);
        if (!land.isGliding && this.#held.land === undefined) this.drop();
        isMoving = true;
      } else {
        isMoving = pull(land.x, 150, 19) || isMoving;
        isMoving = pull(land.y, 150, 19) || isMoving;
      }
      isMoving = pull(land.w, 150, 18) || isMoving;
      isMoving = pull(land.h, 150, 18) || isMoving;
      isMoving = pull(land.calm, 120, 22, 0.005) || isMoving;
      isMoving = pull(land.flat, 120, 22, 0.005) || isMoving;
      isMoving = pull(land.glow, 190, 26, 0.004) || isMoving;
      isMoving = pull(land.hurt, 120, 20, 0.004) || isMoving;
      isMoving = this.#shape(land) || isMoving;
    }
    const held = this.#held.dot === undefined ? undefined : this.#dots.get(this.#held.dot);
    for (const dot of this.#dots.values()) {
      const land = this.#lands.get(dot.land);
      if (land && dot !== held) {
        dot.x.to = land.x.at + dot.place.x;
        dot.y.to = land.y.at + dot.place.y - (dot.isRow ? land.h.at / 2 : 0);
        if (held && held.land === dot.land) {
          // Room for the one that is dragged through.
          const [dx, dy] = [dot.x.to - held.x.at, dot.y.to - held.y.at];
          const far = Math.max(1, Math.hypot(dx, dy));
          const lacking = held.r.at + dot.r.at + 16 - far;
          if (lacking > 0) {
            dot.x.to += (dx / far) * lacking;
            dot.y.to += (dy / far) * lacking;
          }
        }
        const stiff = dot.isRow ? 420 : 210;
        const damping = dot.isRow ? 36 : 19;
        isMoving = pull(dot.x, stiff, damping) || isMoving;
        isMoving = pull(dot.y, stiff, damping) || isMoving;
      }
      isMoving = pull(dot.r, 240, 21, 0.03) || isMoving;
      isMoving = pull(dot.light, 260, 32, 0.004) || isMoving;
      isMoving = pull(dot.halo, 260, 32, 0.004) || isMoving;
      isMoving = pull(dot.hurt, 260, 30, 0.004) || isMoving;
    }
    for (const line of this.#lines.values()) {
      const from = this.#dots.get(line.from);
      const to = this.#dots.get(line.to);
      if (!from || !to) continue;
      // The middle of a line is heavier than its ends: it follows later, and swings.
      line.bx.v -= (from.x.v + to.x.v) * 0.5 * STEP * 9;
      line.by.v -= (from.y.v + to.y.v) * 0.5 * STEP * 9;
      if (this.#held.dot === line.from || this.#held.dot === line.to || this.#held.land) {
        line.bx.to = 0;
        line.by.to = 0;
      }
      isMoving = pull(line.bx, 130, 8) || isMoving;
      isMoving = pull(line.by, 130, 8) || isMoving;
      isMoving = pull(line.light, 240, 30, 0.004) || isMoving;
      isMoving = pull(line.hurt, 240, 30, 0.004) || isMoving;
      if (line.light.to > 0 && line.drawn < 1) {
        line.drawn = Math.min(1, line.drawn + STEP * (this.#lit?.broken === undefined ? 5 : 3));
        isMoving = true;
      }
    }
    isMoving = pull(this.#heal, 60, 15, 0.004) || isMoving;
    return isMoving;
  }

  /** The outline follows its territory like jelly. */
  #shape(land: Land): boolean {
    const { corners, noise } = land;
    const isNew = corners.length === 0;
    const held = this.#held.dot === undefined ? undefined : this.#dots.get(this.#held.dot);
    const own = held?.land === land.key ? held : undefined;
    let isMoving = false;
    for (let i = 0; i < CORNERS; i += 1) {
      const angle = (i / CORNERS) * 2 * Math.PI;
      let far =
        reach(Math.max(8, land.w.at), Math.max(8, land.h.at), angle, squareness(land)) *
        (1 + (noise[i] ?? 0) * (1 - land.calm.at * 0.8));
      if (own) {
        const [dx, dy] = [own.x.at - land.x.at, own.y.at - land.y.at];
        const turn = Math.atan2(dy, dx) - angle;
        const near = Math.exp(-((Math.atan2(Math.sin(turn), Math.cos(turn)) / 0.42) ** 2));
        far += Math.max(0, Math.hypot(dx, dy) + own.r.at + 13 - far) * near;
      }
      let [x, y] = [land.x.at + Math.cos(angle) * far, land.y.at + Math.sin(angle) * far];
      const flat = land.flat.at;
      const on = flat > 0 ? SHEET[i] : undefined;
      if (on) {
        // Sides that are almost straight: it is still alive.
        const round = Math.min(ROUND, land.w.at / 2, land.h.at / 2);
        const [ux, uy] = [Math.cos(on.angle), Math.sin(on.angle)];
        const wave = (noise[i] ?? 0) * 34;
        const sx = land.x.at + on.x * (land.w.at / 2 - round) + ux * (round + wave);
        const sy = land.y.at + on.y * (land.h.at / 2 - round) + uy * (round + wave);
        x += (sx - x) * flat;
        y += (sy - y) * flat;
      }
      const corner = corners[i];
      if (isNew || !corner) {
        corners[i] = { x, y, vx: 0, vy: 0 };
        continue;
      }
      corner.vx += ((x - corner.x) * 330 - corner.vx * 21) * STEP;
      corner.vy += ((y - corner.y) * 330 - corner.vy * 21) * STEP;
      corner.x += corner.vx * STEP;
      corner.y += corner.vy * STEP;
      if (
        Math.abs(x - corner.x) + Math.abs(y - corner.y) > 0.12 ||
        Math.abs(corner.vx) + Math.abs(corner.vy) > 1.4
      ) {
        isMoving = true;
      }
    }
    return isMoving;
  }

  #moveCard(): void {
    const own = this.#beside;
    const dot = own && this.#dots.get(own.key);
    if (!own || !dot) return;
    const { x: ox, y: oy, z } = this.#view;
    const [x, y] = [dot.x.at * z.at + ox.at, dot.y.at * z.at + oy.at];
    const { offsetHeight: h, offsetWidth: w } = own.element;
    const { height, width } = this.#size;
    const room = { right: x + own.right * z.at + 16, left: x - own.left * z.at - 16 - w };
    // What uses it stands to its left, mostly.
    const isRight = room.right + w <= width - 8 || room.left < 8;
    const at = clamp(isRight ? room.right : room.left, 8, Math.max(8, width - w - 8));
    const top = clamp(y - 56, 8, Math.max(8, height - h - 8));
    const { style, dataset } = own.element;
    dataset["side"] = isRight ? "right" : "left";
    style.setProperty("--tip", `${clamp(y - top, 24, Math.max(24, h - 24)).toFixed(1)}px`);
    style.transform = `translate3d(${Math.round(at)}px, ${Math.round(top)}px, 0)`;
  }

  #moveText(): void {
    this.#moveCard();
    const view = this.#view;
    const z = view.z.at;
    const isViewResting = view.x.v === 0 && view.y.v === 0 && view.z.v === 0;
    const scale = z === 1 ? "" : ` scale(${z.toFixed(4)})`;
    // From far away, the names of the territories stay readable.
    const names = clamp(0.8 / z, 1, 3.2).toFixed(3);
    if (this.#root) {
      if (this.#root.style.getPropertyValue("--names") !== names) {
        this.#root.style.setProperty("--names", names);
      }
      this.#root.toggleAttribute("data-far", z < FAR);
    }
    for (const [key, element] of this.#elements) {
      const land = this.#lands.get(key);
      if (!land) continue;
      const isResting = isViewResting && land.x.v === 0 && land.y.v === 0;
      const [x, y] = [land.x.at * z + view.x.at, (land.y.at - land.h.at / 2) * z + view.y.at];
      element.style.transform = `translate3d(${isResting ? Math.round(x) : x.toFixed(2)}px, ${isResting ? Math.round(y) : y.toFixed(2)}px, 0)${scale}`;
      element.style.setProperty("--h", `${land.h.at.toFixed(1)}px`);
      element.style.setProperty("--w", `${land.w.at.toFixed(1)}px`);
    }
    const dot = this.#labelKey === undefined ? undefined : this.#dots.get(this.#labelKey);
    if (this.#label && dot) {
      const [w, h] = [this.#label.offsetWidth, this.#label.offsetHeight];
      const { width, height } = this.#size;
      const at = { x: dot.x.at * z + view.x.at, y: dot.y.at * z + view.y.at };
      const far = dot.r.at * z + 12;
      const x = clamp(at.x, w / 2 + 12, width - w / 2 - 12);
      const areas = [
        { x, y: at.y - far - h / 2, w, h },
        { x, y: at.y + far + h / 2, w, h },
        { x: at.x + far + w / 2, y: at.y, w, h },
        { x: at.x - far - w / 2, y: at.y, w, h },
      ];
      // Above it, unless that covers the name of a territory.
      const taken = this.#texts();
      const isFree = (area: Area) =>
        Math.abs(area.x - width / 2) <= (width - w) / 2 - 4 &&
        Math.abs(area.y - height / 2) <= (height - h) / 2 - 4 &&
        !taken.some((one) => touches(area, one, 3));
      // And better not on another dot that lights up.
      const lit = [...this.#dots.values()].flatMap((one) =>
        one === dot || one.isGone || !this.#lit?.items.has(one.key)
          ? []
          : [
              {
                x: one.x.at * z + view.x.at,
                y: one.y.at * z + view.y.at,
                w: 2 * one.r.at * z,
                h: 2 * one.r.at * z,
              },
            ],
      );
      const free = areas.filter(isFree);
      const area =
        free.find((one) => !lit.some((other) => touches(one, other, 2))) ??
        free[0] ??
        (areas[1] as Area);
      this.#card = area;
      this.#label.style.transform = `translate3d(${(area.x - w / 2).toFixed(1)}px, ${(area.y - h / 2).toFixed(1)}px, 0)`;
    } else this.#card = undefined;
  }

  /** Where the page itself has text: names keep away from it. */
  #texts(): Area[] {
    const root = this.#root;
    if (!root) return [];
    const { left, top } = root.getBoundingClientRect();
    return [...(root.parentElement ?? root).querySelectorAll(TEXTS)].map((element) => {
      const own = element.getBoundingClientRect();
      return {
        x: own.left - left + own.width / 2,
        y: own.top - top + own.height / 2,
        w: own.width,
        h: own.height,
      };
    });
  }

  #width(key: string, text: string): number {
    const known = this.#widths.get(key);
    if (known?.text === text) return known.w;
    const w = Math.ceil(this.#context?.measureText(text).width ?? 0);
    this.#widths.set(key, { text, w });
    return w;
  }

  /** Finds a place for the names of what lights up. True while they still appear. */
  #nameDots(): boolean {
    const context = this.#context;
    const named = this.#lit?.named;
    const lit = this.#lit?.items;
    const { x, y, z } = this.#view;
    if (!context || named === undefined || !lit || lit.size - 1 > FEW || z.at < FAR) {
      this.#names = new Map();
      return false;
    }
    const { width, height } = this.#size;
    const toPage = (one: { x: Spring; y: Spring }) => ({
      x: one.x.at * z.at + x.at,
      y: one.y.at * z.at + y.at,
    });
    context.font = this.#font();
    const names: NameInput[] = [];
    const quiet: Area[] = [];
    const blocked = this.#texts();
    if (this.#card) blocked.push(this.#card);
    for (const dot of this.#dots.values()) {
      if (dot.isOut || dot.isGone) continue;
      const at = toPage(dot);
      const r = Math.max(3, dot.r.at * z.at);
      if (at.x < 0 || at.y < 0 || at.x > width || at.y > height) continue;
      const own = { ...at, w: 2 * r, h: 2 * r };
      if (dot.key === named) blocked.push(own);
      if (dot.key === named || dot.isRow) continue;
      const land = this.#lands.get(dot.land);
      if (!lit.has(dot.key) || !land) {
        quiet.push(own);
        continue;
      }
      names.push({
        key: dot.key,
        ...at,
        r,
        w: this.#width(dot.key, dot.name) + 10,
        h: 17,
        home: { ...toPage(land), w: land.w.at * z.at - 10, h: land.h.at * z.at - 10 },
      });
    }
    // What is nearest to the dot chooses first.
    names.sort((a, b) => (lit.get(a.key) ?? 0) - (lit.get(b.key) ?? 0) || a.y - b.y);
    const window = { x: width / 2, y: height / 2, w: width - 8, h: height - 4 };
    const isNew = this.#names.size === 0;
    this.#names = placeNames(names, blocked, quiet, window, this.#names) ?? new Map();
    if (isNew) this.#namesAt = this.#isStill ? 1 : 0;
    this.#namesAt = Math.min(1, this.#namesAt + 0.12);
    return this.#names.size > 0 && this.#namesAt < 1;
  }

  #font(): string {
    this.#family ??= this.#root ? getComputedStyle(this.#root).fontFamily : "sans-serif";
    return `600 11.5px ${this.#family}`;
  }

  #drawNames(context: CanvasRenderingContext2D): void {
    if (this.#names.size === 0) return;
    const { x, y, z } = this.#view;
    const { ratio } = this.#size;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.globalAlpha = this.#namesAt;
    context.font = this.#font();
    context.textAlign = "center";
    context.textBaseline = "middle";
    for (const [key, name] of this.#names) {
      const dot = this.#dots.get(key);
      if (!dot?.isOut && dot && name.isFar) {
        context.beginPath();
        context.moveTo(dot.x.at * z.at + x.at, dot.y.at * z.at + y.at);
        context.lineTo(name.x, name.y);
        context.lineWidth = 1;
        context.strokeStyle = paint(dot.color, 0.55);
        context.stroke();
      }
    }
    for (const [key, name] of this.#names) {
      const dot = this.#dots.get(key);
      if (!dot) continue;
      // Lines pass behind it.
      context.beginPath();
      context.roundRect(name.x - name.w / 2, name.y - name.h / 2, name.w, name.h, 6);
      context.fillStyle = "rgb(8 8 11 / 0.82)";
      context.fill();
      // In the color of its territory: then it is clear where it belongs.
      context.fillStyle = "#f2f2f5";
      context.fillStyle = `color-mix(in srgb, ${dot.color} 50%, white)`;
      context.fillText(dot.name, name.x, name.y + 0.5);
    }
    context.globalAlpha = 1;
  }

  /* ---------------------------------------------------------------- Drawing */

  #trace(context: CanvasRenderingContext2D, land: Land, grow = 0): void {
    const { corners } = land;
    const n = corners.length;
    const point = (i: number) => {
      const corner = corners[(i + n) % n] as Land["corners"][number];
      if (grow === 0) return corner;
      const [dx, dy] = [corner.x - land.x.at, corner.y - land.y.at];
      const far = Math.max(1, Math.hypot(dx, dy));
      return { x: corner.x + (dx / far) * grow, y: corner.y + (dy / far) * grow };
    };
    context.beginPath();
    for (let i = 0; i < n; i += 1) {
      const [a, b] = [point(i), point(i + 1)];
      const [x, y] = [(a.x + b.x) / 2, (a.y + b.y) / 2];
      if (i === 0) context.moveTo(x, y);
      const c = point(i + 2);
      context.quadraticCurveTo(b.x, b.y, (b.x + c.x) / 2, (b.y + c.y) / 2);
    }
    context.closePath();
  }

  #halo(color: string): HTMLCanvasElement {
    const found = this.#halos.get(color);
    if (found) return found;
    const canvas = document.createElement("canvas");
    canvas.width = 96;
    canvas.height = 96;
    const context = canvas.getContext("2d");
    if (context) {
      const glow = context.createRadialGradient(48, 48, 0, 48, 48, 48);
      glow.addColorStop(0, paint(color, 0.75));
      glow.addColorStop(0.35, paint(color, 0.22));
      glow.addColorStop(1, paint(color, 0));
      context.fillStyle = glow;
      context.fillRect(0, 0, 96, 96);
    }
    this.#halos.set(color, canvas);
    return canvas;
  }

  /** The ends and the bend of a line. */
  #curve({
    from,
    to,
    bx,
    by,
  }: LineState): [number, number, number, number, number, number, number, number] | undefined {
    const a = this.#dots.get(from);
    const b = this.#dots.get(to);
    if (!a || !b || a.r.at < 0.5 || b.r.at < 0.5) return undefined;
    const start = this.#lands.get(a.land);
    const home = a.isRow ? start : undefined;
    const goal = this.#lands.get(b.land);
    const isRight = b.x.at > a.x.at;
    // In a list, lines leave at the edge: the text stays free.
    const x1 = home && isRight && a.land !== b.land ? home.x.at + home.w.at / 2 - 7 : a.x.at;
    const x2 =
      b.isRow && goal && !isRight && a.land !== b.land ? goal.x.at + goal.w.at / 2 - 7 : b.x.at;
    const [y1, y2] = [a.y.at, b.y.at];
    const [sx, sy] = [bx.at * 1.33, by.at * 1.33];
    if (a.land === b.land) {
      // Within a territory: a small bow to the side.
      const bow = 26 + Math.abs(y2 - y1) * 0.25;
      const side = a.isRow ? -14 : bow;
      return [x1, y1, x1 + side + sx, y1 + sy, x2 + side + sx, y2 + sy, x2, y2];
    }
    if (this.#isFixed && start && goal && Math.abs(start.x.at - goal.x.at) < 40) {
      // One above the other, next to an open one: around the outside of the names.
      const side = Math.min(44, 20 + Math.abs(y2 - y1) * 0.12);
      return [a.x.at, y1, a.x.at - side + sx, y1 + sy, b.x.at - side + sx, y2 + sy, b.x.at, y2];
    }
    if (!this.#isFixed && (a.land === "shared" || b.land === "shared")) {
      // Out of a list at its lower edge, not across the names.
      const under = (dot: DotState): [number, number] => {
        const land = this.#lands.get(dot.land);
        return dot.isRow && land && dot.land !== "shared"
          ? [land.x.at - land.w.at * 0.3, land.y.at + land.h.at / 2 - 3]
          : [dot.x.at, dot.y.at];
      };
      const [[ax, ay], [bx, by]] = [under(a), under(b)];
      const k = (by - ay) * 0.5;
      return [ax, ay, ax + sx, ay + k + sy, bx + sx, by - k + sy, bx, by];
    }
    const k = Math.max(30, Math.abs(x2 - x1) * 0.46) * (isRight ? 1 : -1);
    return [x1, y1, x1 + k + sx, y1 + sy, x2 - k + sx, y2 + sy, x2, y2];
  }

  #lineColor(line: LineState): string {
    return this.#dots.get(line.from)?.color ?? "#a9adb8";
  }

  /** All of a line, or only what is in one of the territories that it joins. */
  #drawLine(context: CanvasRenderingContext2D, line: LineState, within?: Land): void {
    const curve = this.#curve(line);
    if (!curve) return;
    const [x1, y1, , , , , x2, y2] = curve;
    const [start, end] = within ? this.#rangeIn(within, line, curve) : [0, 1];
    const color = this.#lineColor(line);
    const isShared = line.from.startsWith("shared") || line.to.startsWith("shared");
    const idle = isShared ? 0 : this.#lit ? 0.055 : 0.2;
    const alpha = idle * (1 - line.light.at);
    if (alpha > 0.01) {
      // Pulled long, a line gets thin.
      const far = Math.hypot(x2 - x1, y2 - y1);
      context.lineWidth = clamp(1.25 - far / 2400, 0.7, 1.2) * this.#pen;
      context.strokeStyle = paint(color, alpha);
      follow(context, slice(curve, start, end));
      context.stroke();
    }
    const light = line.light.at;
    if (light < 0.01) return;
    const part = 1 - (1 - line.drawn) ** 2;
    const [first, last] = line.isReversed
      ? [Math.max(start, 1 - part), end]
      : [start, Math.min(end, part)];
    if (first >= last) return;
    follow(context, slice(curve, first, last));
    context.lineWidth = 7 * this.#pen;
    context.strokeStyle = paint(color, 0.13 * light, line.hurt.at);
    context.stroke();
    context.lineWidth = 1.8 * this.#pen;
    context.strokeStyle = paint(color, 0.95 * light, line.hurt.at);
    context.stroke();
  }

  #draw(now: number): void {
    const context = this.#context;
    if (!context) return;
    const { width, height, ratio } = this.#size;
    const { x, y, z } = this.#view;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    context.setTransform(ratio * z.at, 0, 0, ratio * z.at, ratio * x.at, ratio * y.at);
    // From far away, lines do not get too thin to see.
    this.#pen = Math.max(1, 0.8 / z.at);
    context.lineCap = "round";
    context.lineJoin = "round";
    const lines = [...this.#lines.values()];

    // Around the territories, like lines of height on a map.
    for (const land of this.#lands.values()) {
      if (land.corners.length === 0) continue;
      for (const [grow, alpha] of [
        [9, 0.2],
        [19, 0.11],
        [31, 0.055],
      ] as const) {
        this.#trace(context, land, grow);
        context.lineWidth = 1;
        context.strokeStyle = paint(land.color, alpha * (0.35 + land.glow.at), land.hurt.at);
        context.stroke();
      }
    }
    for (const line of lines) this.#drawLine(context, line);
    for (const land of this.#lands.values()) this.#drawLand(context, land, lines);
    for (const dot of this.#dots.values()) this.#drawDot(context, dot);
    this.#drawWave(context, now);
    this.#drawNames(context);
  }

  /** From where to where a line is in a territory. Cutting it out of the picture is much slower. */
  #rangeIn(land: Land, { from, to }: LineState, curve: Curve): [number, number] {
    const isFrom = this.#dots.get(from)?.land === land.key;
    const isTo = this.#dots.get(to)?.land === land.key;
    if (isFrom && isTo) return [0, 1];
    let steps = 0;
    while (steps < 16) {
      const part = (steps + 1) / 16;
      const [x, y] = pointAt(curve, isFrom ? part : 1 - part);
      if (!isIn(land, x, y)) break;
      steps += 1;
    }
    return isFrom ? [0, steps / 16] : [1 - steps / 16, 1];
  }

  #drawLand(context: CanvasRenderingContext2D, land: Land, lines: readonly LineState[]): void {
    if (land.corners.length === 0) return;
    const { color } = land;
    const glow = land.glow.at;
    const red = land.hurt.at;
    this.#trace(context, land);
    // Not see-through: a line that only passes goes behind it.
    context.fillStyle = "#000";
    context.fill();
    const [x, y] = [land.x.at, land.y.at];
    const far = Math.max(land.w.at, land.h.at) * 0.62;
    const fill = context.createRadialGradient(x, y - land.h.at * 0.2, 0, x, y, far);
    fill.addColorStop(0, paint(color, 0.07 + glow * 0.1, red));
    fill.addColorStop(1, paint(color, 0.035 + glow * 0.075, red));
    context.fillStyle = fill;
    context.fill();

    for (const line of lines) {
      const a = this.#dots.get(line.from)?.land;
      const b = this.#dots.get(line.to)?.land;
      if (a === land.key || b === land.key) this.#drawLine(context, line, land);
    }
    if (this.#crackLand === land.key && this.#heal.at > 0.01) this.#drawCracks(context, land);

    this.#trace(context, land);
    context.lineWidth = 9;
    context.strokeStyle = paint(color, 0.03 + glow * 0.075, red);
    context.stroke();
    context.lineWidth = 1.5 * this.#pen;
    context.strokeStyle = paint(color, 0.3 + glow * 0.6, red);
    context.stroke();
  }

  #drawCracks(context: CanvasRenderingContext2D, land: Land): void {
    const dot = this.#broken === undefined ? undefined : this.#dots.get(this.#broken);
    if (!dot) return;
    const part = clamp(this.#heal.at, 0, 1);
    for (const crack of this.#cracks) {
      const out = crack.points.findIndex(({ x, y }) => !isIn(land, dot.x.at + x, dot.y.at + y));
      const points = out === -1 ? crack.points : crack.points.slice(0, out);
      const shown = part * (points.length - 1);
      context.beginPath();
      points.forEach((point, i) => {
        if (i > shown + 1) return;
        const before = points[i - 1];
        const rest = clamp(shown - (i - 1), 0, 1);
        const [x, y] = before
          ? [before.x + (point.x - before.x) * rest, before.y + (point.y - before.y) * rest]
          : [point.x, point.y];
        if (i === 0) context.moveTo(dot.x.at + x, dot.y.at + y);
        else context.lineTo(dot.x.at + x, dot.y.at + y);
      });
      context.lineWidth = 6;
      context.strokeStyle = paint(RED, 0.16 * part);
      context.stroke();
      context.lineWidth = 1.3;
      context.strokeStyle = paint(RED, 0.8 * part);
      context.stroke();
    }
  }

  #drawDot(context: CanvasRenderingContext2D, dot: DotState): void {
    const r = dot.r.at;
    if (r < 0.4) return;
    const [x, y] = [dot.x.at, dot.y.at];
    const light = clamp(dot.light.at, 0, 1);
    const red = dot.hurt.at;
    if (dot.halo.at > 0.02) {
      const size = r * (2.6 + dot.halo.at * 1.6);
      context.globalAlpha = clamp(dot.halo.at * light * 0.75, 0, 1);
      context.drawImage(
        this.#halo(red > 0.5 ? RED : dot.color),
        x - size,
        y - size,
        size * 2,
        size * 2,
      );
      context.globalAlpha = 1;
    }
    const isBroken = this.#broken === dot.key && this.#heal.at > 0.05;
    context.fillStyle = paint(dot.color, light, red);
    if (isBroken) {
      // Two halves, apart.
      const gap = 1.6 + this.#heal.at * 2.2;
      for (const side of [-1, 1]) {
        context.beginPath();
        context.arc(
          x + side * gap,
          y + side * 0.8,
          r,
          side * -Math.PI * 0.5 + 0.25,
          side * Math.PI * 0.5 + 0.25,
          false,
        );
        context.lineTo(x + side * gap + side * r * 0.28, y);
        context.closePath();
        context.fill();
      }
    } else {
      context.beginPath();
      context.arc(x, y, r, 0, 2 * Math.PI);
      context.fill();
    }
    if (dot.isLoose) {
      const size = 3.4;
      const [ox, oy] = [x + r * 0.75 + 2, y - r * 0.75 - 2];
      context.beginPath();
      context.arc(ox, oy, size + 2, 0, 2 * Math.PI);
      context.fillStyle = "#000";
      context.fill();
      context.beginPath();
      context.arc(ox, oy, size, 0, 2 * Math.PI);
      context.fillStyle = ORANGE;
      context.fill();
    }
  }

  /** The shock that runs out from what broke, once. */
  #drawWave(context: CanvasRenderingContext2D, now: number): void {
    const dot = this.#broken === undefined ? undefined : this.#dots.get(this.#broken);
    const age = (now - this.#breakAt) / 1000;
    if (!dot || this.#isStill || this.#lit?.broken === undefined || age > 1.7) return;
    for (const delay of [0, 0.14]) {
      const own = age - delay;
      if (own <= 0) continue;
      const fade = clamp(1 - own / 1.5, 0, 1);
      context.beginPath();
      context.arc(dot.x.at, dot.y.at, 14 + own * 620, 0, 2 * Math.PI);
      context.lineWidth = 2 + fade * 5;
      context.strokeStyle = paint(RED, 0.4 * fade * fade);
      context.stroke();
    }
  }
}

type Curve = [number, number, number, number, number, number, number, number];

/** The first part of a curve. */
function cut([x1, y1, x2, y2, x3, y3, x4, y4]: Curve, part: number): Curve {
  const mix = (a: number, b: number) => a + (b - a) * part;
  const [ax, ay, bx, by, cx, cy] = [
    mix(x1, x2),
    mix(y1, y2),
    mix(x2, x3),
    mix(y2, y3),
    mix(x3, x4),
    mix(y3, y4),
  ];
  const [dx, dy, ex, ey] = [mix(ax, bx), mix(ay, by), mix(bx, cx), mix(by, cy)];
  return [x1, y1, ax, ay, dx, dy, mix(dx, ex), mix(dy, ey)];
}

const turned = ([a, b, c, d, e, f, g, h]: Curve): Curve => [g, h, e, f, c, d, a, b];

/** The part of a curve from one share of it to another. */
function slice(curve: Curve, start: number, end: number): Curve {
  const first = end >= 1 ? curve : cut(curve, end);
  return start <= 0 ? first : turned(cut(turned(first), 1 - start / end));
}

function pointAt(curve: Curve, part: number): [number, number] {
  const first = cut(curve, part);
  return [first[6], first[7]];
}

function follow(context: CanvasRenderingContext2D, [a, b, c, d, e, f, g, h]: Curve): void {
  context.beginPath();
  context.moveTo(a, b);
  context.bezierCurveTo(c, d, e, f, g, h);
}
