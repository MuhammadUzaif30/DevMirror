import { type Box, type Frame, clamp, makeRoom } from "./layout";
import { type Area, FEW, type Name, type NameInput, placeNames, placeSome, touches } from "./names";
import type { LandKey } from "./model";
import {
  type Corner,
  type Way,
  awayFrom,
  bump,
  falloff,
  knock,
  massOf,
  pitch,
  skinOf,
  stretch,
} from "./physics";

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
  /** Nobody can look into it: it has a second skin. */
  isClosed?: boolean;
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
  /** Selected: it keeps a ring, whatever is pointed at. */
  isChosen?: boolean;
  /** One of the most important: its name is always there, if it has room. 0 comes first. */
  rank?: number | undefined;
}

export interface LineInput {
  key: string;
  from: string;
  to: string;
  /** No request passes here: it is only drawn when something breaks along it. */
  isHidden?: boolean;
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
  /** How fast it really moves, also in a hand. */
  vx: number;
  vy: number;
  /** How fast it was one step before. */
  wasX: number;
  wasY: number;
  /** The same for its size. */
  wasW: number;
  wasH: number;
  /** How much of it is there: it comes and goes softly. */
  seen: Spring;
  /** Seconds until it comes. */
  wait: number;
  /** The outline: every corner hangs on a spring of its own. */
  corners: Corner[];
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
  ring: Spring;
  /** It grows a little under the pointer. */
  swell: Spring;
  wait: number;
  isOut: boolean;
}

interface LineState extends LineInput {
  seen: Spring;
  wait: number;
  isOut: boolean;
  /** It swings like a string: how far its middle is from where it belongs. */
  bx: Spring;
  by: Spring;
  /** The second way to swing: one half goes there while the other half comes back. */
  tx: Spring;
  ty: Spring;
  /** Its light has arrived, and has given the shape there a push. */
  hasHit: boolean;
  light: Spring;
  /** How much of it is drawn bright, from the near end. */
  drawn: number;
  /** When it starts to light up. */
  since: number;
  isReversed: boolean;
  hurt: Spring;
}

/** A name that is on the map now. It moves with its dot. */
interface Shown {
  text: string;
  spot: number;
  isFar: boolean;
  /** From the dot, on the page. */
  dx: number;
  dy: number;
  w: number;
  h: number;
  /** How much of it is seen: names come and go softly. */
  at: number;
  isOn: boolean;
}

interface Named {
  text: string;
}

const CORNERS = 44;
const SKIN = skinOf(CORNERS);
/** The longest step that is reckoned with. Every frame is a whole number of steps, however long. */
const STEP = 1 / 120;
/** After a longer pause, things go on from where they are. They do not jump. */
const LONGEST = 1 / 30;
export const RED = "#ff4b55";
const ORANGE = "#ff9d3d";
/** From one step of the wave to the next. */
export const WAVE_MS = 420;

/** How fast something thrown gets slower. */
const GLIDE = 3.4;
/** From one territory to the next, when they come. In seconds. */
const ENTER = 0.055;
/** So long, what was lit waits for the pointer to come back. In milliseconds. */
const LINGER = 90;
/** How far around the pointer it is felt, in pixels. */
const FELT = { line: 40, dot: 52, skin: 64 };
/** So long after a territory was moved, they still bump into each other. In milliseconds. */
const LOOSE_MS = 1100;
/** Slower than this, it was put down, not thrown. In pixels per second. */
const THROWN = 140;
const FASTEST = 4200;
const NEAREST = 2.6;
const FURTHEST = 0.25;
/** Below it, the names in the territories are too small to read. */
const FAR = 0.56;
/** The size of the names, on the page: they do not shrink with the map. */
const NAME = 13;
const NAME_H = 19;
/** While something moves, names that are always there look for a new place only this often. */
const PLACE_MS = 90;
/** Text and buttons of the page that no name may cover. */
const TEXTS = ".dp-title, .dp-open, .dp-near .dp-row, .dp-near .dp-more, .dp-view, .dp-news";

/** What part of the map is seen: where its origin is on the page, and how large it is. */
export interface View {
  x: number;
  y: number;
  z: number;
}

export const spring = (at: number): Spring => ({ at, v: 0, to: at });

/**
 * A frame in equal steps. So the picture always shows this very moment: on every screen, fast or
 * slow, the same movement takes the same time, and no frame is without any.
 */
export function stepsOf(seconds: number): { count: number; step: number } {
  const passed = clamp(seconds, 0.001, LONGEST);
  const count = Math.max(1, Math.ceil(passed / STEP - 0.2));
  return { count, step: passed / count };
}

/** Without being pulled: every moment a share of what is left. True while it moves. */
function glide(one: Spring, step: number): boolean {
  one.v = (one.to - one.at) * GLIDE;
  one.at += one.v * step;
  if (Math.abs(one.to - one.at) > 0.25) return true;
  one.at = one.to;
  one.v = 0;
  return false;
}

/** True while it moves. */
export function pull(
  one: Spring,
  stiffness: number,
  damping: number,
  small = 0.05,
  step = STEP,
  /** What it belongs to moves this fast: it goes along, and does not lag behind. */
  along = 0,
): boolean {
  one.v += ((one.to - one.at) * stiffness - (one.v - along) * damping) * step;
  one.at += one.v * step;
  if (Math.abs(one.to - one.at) < small && Math.abs(one.v) < small * 12) {
    one.at = one.to;
    one.v = 0;
    return false;
  }
  return true;
}

/** Light comes quickly and goes slowly: then nothing flickers while the pointer passes. */
const shine = (one: Spring, step: number, small = 0.004): boolean =>
  one.to > one.at ? pull(one, 230, 30, small, step) : pull(one, 62, 15.8, small, step);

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

/** How large it is, compared with what it is going to be. */
const grown = ({ at, to }: Spring) => (to < 1 ? 1 : clamp(at / to, 0.1, 6));

/** Where a shape belongs now: while its territory grows or shrinks, always inside of it. */
const spotOf = (land: Land, { place, isRow }: DotState): { x: number; y: number } =>
  isRow
    ? {
        // Next to its name, which stands as far from the left edge.
        x: land.x.at - land.w.at / 2 + place.x + land.w.to / 2,
        y: land.y.at - land.h.at / 2 + Math.min(place.y, Math.max(14, land.h.at - 14)),
      }
    : { x: land.x.at + place.x * grown(land.w), y: land.y.at + place.y * grown(land.h) };

/** It has almost the size that it is going to have. */
const isGrown = (land: Land) =>
  Math.abs(grown(land.w) - 1) < 0.04 && Math.abs(grown(land.h) - 1) < 0.04;

/** How soft it is: a balloon, or a sheet with text on it, which stays calm. */
const softness = (land: Land) => 1 - clamp(Math.max(land.calm.at, land.flat.at), 0, 1);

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
  readonly #names = new Map<string, Shown>();
  /** When they were placed, and for what. */
  #placedAt = 0;
  #placedFor: Lit | undefined;
  readonly #widths = new Map<string, { text: string; w: number }>();
  #root: HTMLElement | undefined;
  readonly #view = { x: spring(0), y: spring(0), z: spring(1) };
  #isCoasting = false;
  /** The page moves the map, not a hand: that is slower, so that the eye can follow. */
  #isLed = false;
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
  /** How long a frame takes on this screen. */
  #pace = 1 / 60;
  /** While something is lit, all other lines step back. */
  readonly #hush = spring(0);
  /** Where the hand has the territory that it holds. */
  #hand: { x: number; y: number } | undefined;
  #later = 0;
  /** Where the pointer was last, on the page. */
  #wind: { x: number; y: number; time: number } | undefined;
  /** Until then, territories bump into each other. */
  #looseUntil = 0;
  /** How fast the hand moves the shape that it holds, and where the shape was. */
  readonly #grip = { x: 0, y: 0, vx: 0, vy: 0, isNew: true };
  /** What hangs on that shape: how much of its way it is pulled along. */
  #pulled = new Map<string, number>();
  /** The texts of the page, looked up once in a frame. */
  #found: Area[] | undefined;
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
    window.clearTimeout(this.#later);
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

  resize(width: number, height: number, ratio: number): void {
    const canvas = this.#canvas;
    this.#size = { width, height, ratio };
    const [w, h] = [Math.round(width * ratio), Math.round(height * ratio)];
    if (canvas && (canvas.width !== w || canvas.height !== h)) {
      canvas.width = w;
      canvas.height = h;
      // Another size empties it: without this, one frame would be black.
      this.#draw(performance.now());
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

    // They come one after the other, in the order of a request.
    const order = new Map(
      [...lands].sort((a, b) => a.box.x - b.box.x).map(({ key }, i) => [key, i * ENTER]),
    );
    const waits = (key: LandKey) => (isFirst || isOther ? (order.get(key) ?? 0) : 0);

    for (const land of this.#lands.values()) land.isOut = true;
    for (const input of lands) {
      const { box, key } = input;
      let land = this.#lands.get(key);
      if (!land) {
        land = {
          ...input,
          x: spring(box.x),
          y: spring(box.y + (isFirst ? 18 : 0)),
          w: spring(isFirst ? box.w * 0.9 : 30),
          h: spring(isFirst ? box.h * 0.9 : 30),
          calm: spring(input.isList ? 1 : 0),
          flat: spring(input.isOpen ? 1 : 0),
          glow: spring(0),
          hurt: spring(0),
          vx: 0,
          vy: 0,
          wasX: 0,
          wasY: 0,
          wasW: 0,
          wasH: 0,
          seen: spring(0),
          wait: waits(key),
          isOut: false,
          isGliding: false,
          corners: [],
          noise: noiseFor(key),
        };
        this.#lands.set(key, land);
      }
      Object.assign(land, input, { isOut: false });
      land.seen.to = 1;
      // On whole pixels: then the text does not twitch when it comes to rest.
      land.w.to = Math.round(box.w);
      land.h.to = 2 * Math.round(box.h / 2);
      land.calm.to = input.isList ? 1 : 0;
      land.flat.to = input.isOpen ? 1 : 0;
      if (this.#held.land !== key) {
        // Undone, or opened, while it was still on its way.
        if (Math.hypot(land.x.to - box.x, land.y.to - box.y) > 8) land.isGliding = false;
        land.x.to = Math.round(box.x);
        land.y.to = Math.round(box.y);
      }
    }
    for (const land of this.#lands.values()) {
      if (land.isOut) {
        land.seen.to = 0;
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
          ring: spring(0),
          swell: spring(0),
          // From the middle outwards.
          wait: waits(input.land) + (isFirst ? 0.1 + Math.hypot(x, y) * 0.0009 : 0),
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
    for (const [key, line] of this.#lines) {
      if (wanted.has(key)) continue;
      line.isOut = true;
      line.seen.to = 0;
    }
    for (const input of lines) {
      const line = this.#lines.get(input.key);
      if (line) {
        line.isHidden = input.isHidden === true;
        line.isOut = false;
        line.seen.to = 1;
        continue;
      }
      const start = this.#dots.get(input.from)?.land;
      this.#lines.set(input.key, {
        ...input,
        bx: spring(0),
        by: spring(0),
        tx: spring(0),
        ty: spring(0),
        hasHit: false,
        light: spring(0),
        drawn: 0,
        since: 0,
        isReversed: false,
        hurt: spring(0),
        seen: { at: 0, v: 0, to: 1 },
        // First the places, then what joins them.
        wait: isFirst || isOther ? 0.34 + (start ? waits(start) : 0) : 0,
        isOut: false,
      });
    }
    this.#aim();
    // Before it is seen for the first time: nothing is at an old place for one frame.
    this.#moveText();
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
    window.clearTimeout(this.#later);
    const old = this.#lit;
    const isLeaving =
      old !== undefined &&
      old.broken === undefined &&
      lit?.broken === undefined &&
      (lit === undefined || (old.named !== undefined && lit.named === undefined));
    // Between two shapes the pointer is on none for a moment.
    if (isLeaving && !this.#isStill)
      this.#later = window.setTimeout(() => this.#light(lit), LINGER);
    else this.#light(lit);
  }

  #light(lit: Lit | undefined): void {
    const before = this.#lit;
    if (before === lit) return;
    this.#lit = lit;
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
        // What is still bright stays, and is not drawn a second time.
        if (this.#isStill) line.drawn = 1;
        else if (lit.broken !== undefined || line.light.at < 0.12) line.drawn = 0;
        line.hasHit = line.drawn > 0;
        line.since =
          this.#litAt + (lit.broken === undefined ? step * 70 : (step - 1) * WAVE_MS + 160);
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
      // Short in a list: the texts above and below stay free.
      const length = dot.isRow ? 2 : 6 + Math.floor(random() * 7);
      for (let k = 0; k < length; k += 1) {
        angle = dot.isRow ? start + (random() - 0.5) * 1.9 : angle + (random() - 0.5) * 1.5;
        const last = points[points.length - 1] as { x: number; y: number };
        const step = dot.isRow ? 3 + random() * 3 : 12 + random() * 22;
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

  #aimView({ x, y, z }: View, isLed: boolean): void {
    this.#isCoasting = false;
    this.#isLed = isLed;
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
    this.#aimView({ x: x - point.x * z, y: y - point.y * z, z }, false);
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
    this.#slosh(dx / this.zoom, dy / this.zoom);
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

  /** Where the map is going, or has arrived. */
  get aim(): View {
    const { x, y, z } = this.#view;
    return { x: x.to, y: y.to, z: z.to };
  }

  /** The user goes there. */
  goTo(view: View): void {
    this.#kept = undefined;
    this.#aimView(view, true);
  }

  /** The page shows something. Afterwards, `giveBack` goes to where the user was. */
  show(view: View, isFixed: boolean): void {
    this.#kept ??= this.aim;
    this.#isFixed = isFixed;
    this.#aimView(view, true);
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

  /**
   * The pointer passes, like a hand through water: strings are plucked, skins are dented, and
   * shapes sway. A slow hand moves nothing: what somebody aims at stays where it is.
   */
  brush(pageX: number, pageY: number): void {
    const time = performance.now();
    const last = this.#wind;
    this.#wind = { x: pageX, y: pageY, time };
    if (!last || this.#isStill || time - last.time > 120) return;
    const [from, to] = [this.toMap(last.x, last.y), this.toMap(pageX, pageY)];
    const way: Way = { ...from, dx: to.x - from.x, dy: to.y - from.y };
    const far = Math.hypot(pageX - last.x, pageY - last.y);
    const speed = far / Math.max(0.004, (time - last.time) / 1000);
    const force = clamp((speed - 90) / 800, 0, 1);
    if (force > 0) this.#stir(way, force);
  }

  /** The pointer is somewhere else now. */
  leave(): void {
    this.#wind = undefined;
  }

  #stir(way: Way, force: number): void {
    const scale = Math.max(0.6, this.zoom);
    let isFelt = false;
    for (const line of this.#lines.values()) {
      if (line.isHidden && line.light.at < 0.05) continue;
      const curve = this.#curve(line);
      if (!curve) continue;
      const [x1, y1, x2, y2, x3, y3, x4, y4] = curve;
      const radius = FELT.line / scale;
      // Its curve is always inside of these four points.
      const [left, right] = [Math.min(way.x, way.x + way.dx), Math.max(way.x, way.x + way.dx)];
      const [top, bottom] = [Math.min(way.y, way.y + way.dy), Math.max(way.y, way.y + way.dy)];
      if (Math.min(x1, x2, x3, x4) > right + radius || Math.max(x1, x2, x3, x4) < left - radius)
        continue;
      if (Math.min(y1, y2, y3, y4) > bottom + radius || Math.max(y1, y2, y3, y4) < top - radius)
        continue;
      let [least, where] = [radius, 0];
      for (let i = 1; i < 10; i += 1) {
        const [px, py] = pointAt(curve, i / 10);
        const away = awayFrom(way, px, py);
        if (away < least) [least, where] = [away, i / 10];
      }
      if (where === 0) continue;
      // A string gives way to the side, not along itself.
      const [a, b] = [pointAt(curve, where - 0.03), pointAt(curve, where + 0.03)];
      const long = Math.max(0.01, Math.hypot(b[0] - a[0], b[1] - a[1]));
      const [nx, ny] = [-(b[1] - a[1]) / long, (b[0] - a[0]) / long];
      const push = (way.dx * nx + way.dy * ny) * 4.4 * force * falloff(least, radius);
      if (Math.abs(push) < 0.4) continue;
      const [first, second] = [Math.sin(Math.PI * where), Math.sin(2 * Math.PI * where)];
      knock(line.bx, line.by, nx * push * first, ny * push * first, 300);
      knock(line.tx, line.ty, nx * push * second, ny * push * second, 300);
      isFelt = true;
    }
    for (const dot of this.#dots.values()) {
      if (dot.isRow || dot.isOut || dot.key === this.#lit?.named) continue;
      const part = falloff(awayFrom(way, dot.x.at, dot.y.at), FELT.dot / scale);
      if (part === 0) continue;
      const push = (part * force * 2.3) / massOf(dot.r.to);
      knock(dot.x, dot.y, way.dx * push, way.dy * push, 150);
      isFelt = true;
    }
    for (const land of this.#lands.values()) {
      const soft = softness(land);
      if (soft < 0.5) continue;
      for (const corner of land.corners) {
        const part = falloff(awayFrom(way, corner.x, corner.y), FELT.skin / scale) * soft;
        if (part === 0) continue;
        isFelt = true;
        const push = part * force * 5;
        if (Math.hypot(corner.vx, corner.vy) > 330) continue;
        corner.vx += way.dx * push;
        corner.vy += way.dy * push;
      }
    }
    if (isFelt) this.wake();
  }

  /** A finger on it: it gives way around that point. */
  poke(pageX: number, pageY: number): void {
    if (this.#isStill) return;
    const { x, y } = this.toMap(pageX, pageY);
    const out = (toX: number, toY: number, radius: number, speed: number) => {
      const [dx, dy] = [toX - x, toY - y];
      const far = Math.max(6, Math.hypot(dx, dy));
      const push = (falloff(far, radius) * speed) / far;
      return [dx * push, dy * push] as const;
    };
    for (const dot of this.#dots.values()) {
      if (dot.isRow || dot.isOut || Math.hypot(dot.x.at - x, dot.y.at - y) < dot.r.at + 9) continue;
      knock(dot.x, dot.y, ...out(dot.x.at, dot.y.at, 130, 150), 170);
    }
    for (const land of this.#lands.values()) {
      const soft = softness(land);
      for (const corner of land.corners) {
        const [dx, dy] = out(corner.x, corner.y, 170, 330 * soft);
        corner.vx += dx;
        corner.vy += dy;
      }
    }
    this.wake();
  }

  /** The whole map is pulled away under it: what is light stays behind for a moment. */
  #slosh(dx: number, dy: number): void {
    if (this.#isStill || (dx === 0 && dy === 0)) return;
    for (const line of this.#lines.values()) knock(line.bx, line.by, -dx * 1.5, -dy * 1.5, 170);
    for (const dot of this.#dots.values()) {
      if (dot.isRow || dot.isOut) continue;
      const push = 0.9 / massOf(dot.r.to);
      knock(dot.x, dot.y, -dx * push, -dy * push, 90);
    }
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
    this.#view.x.to = Math.round(this.#view.x.at + x / GLIDE);
    this.#view.y.to = Math.round(this.#view.y.at + y / GLIDE);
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
    if (this.#held.dot !== key) {
      this.#grip.isNew = true;
      this.#pulled = this.#hangingOn(key);
    }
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

  /** What a string joins to it comes along a little, and what hangs on that, a little less. */
  #hangingOn(key: string): Map<string, number> {
    const found = new Map([[key, 1]]);
    for (const part of [0.2, 0.07]) {
      const known = new Set(found.keys());
      for (const { from, isHidden, isOut, to } of this.#lines.values()) {
        if (isHidden || isOut || known.has(from) === known.has(to)) continue;
        found.set(known.has(from) ? to : from, part);
      }
    }
    found.delete(key);
    return found;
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
    const thrown = this.#held.dot === undefined ? undefined : this.#dots.get(this.#held.dot);
    if (thrown) {
      // Let go while it was moving: it swings around its new place.
      const { x, y } = this.#speed();
      const part = 0.4 / this.zoom;
      knock(thrown.x, thrown.y, x * part, y * part, 520);
    }
    this.#held = {};
    this.#pulled = new Map();
    for (const land of this.#lands.values()) {
      if (land.isOut) continue;
      land.x.to = Math.round(land.box.x);
      land.y.to = Math.round(land.box.y);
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
        const spot = spotOf(land, dot);
        dot.x.to = spot.x;
        dot.y.to = spot.y;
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
              ? 0.2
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
              ? 1.25
              : 0.7;
      dot.swell.to = !dot.isOut && !isBroken && lit?.named === dot.key ? 1 : 0;
      dot.ring.to = dot.isOut || isBroken ? 0 : dot.isChosen ? 1 : lit?.named === dot.key ? 0.6 : 0;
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
              ? 0.78
              : 0.2
            : 0.42;
      land.hurt.to = hurt.has(land.key) ? 1 : 0;
      if (isBroken && hurt.has(land.key) && !this.#kicked.has(land.key)) {
        this.#kicked.add(land.key);
        this.#shove(land);
      }
    }
    this.#hush.to = lit ? 1 : 0;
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
    const passed = this.#last === 0 ? this.#pace : clamp((now - this.#last) / 1000, 0, LONGEST);
    if (this.#last !== 0 && passed > 0.003) this.#pace += (passed - this.#pace) * 0.1;
    this.#last = now;
    this.#found = undefined;
    let isMoving = false;

    if (this.#isStill) {
      this.#jump();
    } else {
      for (const land of this.#lands.values()) {
        if (land.isGliding) this.#makeRoom(land);
        if (land.isGliding || land.key === this.#held.land) this.#looseUntil = now + LOOSE_MS;
      }
      this.#aim();
      this.#follow(passed);
      const { count, step } = stepsOf(passed);
      for (let i = 0; i < count; i += 1) isMoving = this.#move(step);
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
    for (const [key, line] of this.#lines) {
      if (line.isOut && line.seen.at < 0.02) this.#lines.delete(key);
    }
    this.#moveText();
    isMoving = this.#nameDots(now, isMoving, passed) || isMoving;
    this.#draw(now);
    this.#look();
    if (isMoving) this.#request = requestAnimationFrame(this.#tick);
  };

  /** How fast each territory moves. In a hand, that is how fast the hand is. */
  #follow(passed: number): void {
    const held = this.#held.land;
    for (const land of this.#lands.values()) {
      if (land.key !== held) continue;
      const last = this.#hand ?? { x: land.x.at, y: land.y.at };
      const soft = 1 - Math.exp(-passed * 22);
      land.vx += ((land.x.at - last.x) / Math.max(0.004, passed) - land.vx) * soft;
      land.vy += ((land.y.at - last.y) / Math.max(0.004, passed) - land.vy) * soft;
      this.#hand = { x: land.x.at, y: land.y.at };
    }
    if (held === undefined) this.#hand = undefined;
    const dot = this.#held.dot === undefined ? undefined : this.#dots.get(this.#held.dot);
    if (!dot) return;
    const grip = this.#grip;
    const soft = grip.isNew ? 0 : 1 - Math.exp(-passed * 26);
    if (grip.isNew) [grip.vx, grip.vy] = [0, 0];
    grip.vx += ((dot.x.at - grip.x) / Math.max(0.004, passed) - grip.vx) * soft;
    grip.vy += ((dot.y.at - grip.y) / Math.max(0.004, passed) - grip.vy) * soft;
    Object.assign(grip, { x: dot.x.at, y: dot.y.at, isNew: false });
  }

  /** Two balloons that meet: both skins give way, and both are pushed off. */
  #touch(step: number): void {
    const all = [...this.#lands.values()].filter(({ isOut, wait }) => !isOut && wait <= 0);
    const isLed = (land: Land) => land.isGliding || land.key === this.#held.land;
    for (const land of all) {
      for (const other of all) {
        if (land === other) continue;
        const [dx, dy] = [land.x.at - other.x.at, land.y.at - other.y.at];
        if (Math.abs(dx) > (land.w.at + other.w.at) / 2 + 12) continue;
        if (Math.abs(dy) > (land.h.at + other.h.at) / 2 + 12) continue;
        for (const corner of land.corners) {
          const [cx, cy] = [corner.x - other.x.at, corner.y - other.y.at];
          const far = Math.max(1, Math.hypot(cx, cy));
          const edge = reach(other.w.at, other.h.at, Math.atan2(cy, cx), squareness(other));
          const deep = Math.min(36, edge + 7 - far);
          if (deep <= 0) continue;
          const [nx, ny] = [cx / far, cy / far];
          corner.vx += nx * deep * 420 * step;
          corner.vy += ny * deep * 420 * step;
          const push = deep * 30 * step;
          if (!isLed(land)) knock(land.x, land.y, nx * push, ny * push, 520);
          if (!isLed(other)) knock(other.x, other.y, -nx * push, -ny * push, 520);
        }
      }
    }
  }

  /** The strings between two territories: the one that is moved takes the others along a little. */
  #tow(step: number): void {
    for (const land of this.#lands.values()) {
      if (!land.isGliding && land.key !== this.#held.land) continue;
      const strings = new Map<LandKey, number>();
      for (const { from, isHidden, isOut, to } of this.#lines.values()) {
        const [a, b] = [this.#dots.get(from)?.land, this.#dots.get(to)?.land];
        if (isHidden || isOut || !a || !b || (a === land.key) === (b === land.key)) continue;
        const other = a === land.key ? b : a;
        strings.set(other, (strings.get(other) ?? 0) + 1);
      }
      for (const [key, count] of strings) {
        const other = this.#lands.get(key);
        if (!other || other.isGliding) continue;
        const part = 3.2 * Math.min(1, 0.3 + count / 12) * step;
        knock(other.x, other.y, land.vx * part, land.vy * part, 420);
      }
    }
  }

  /** Nothing of the map is in the window: the way back should be easy to see. */
  #look(): void {
    const { width, height } = this.#size;
    const [from, to] = [this.toMap(30, 30), this.toMap(width - 30, height - 30)];
    const isLost =
      this.#lands.size > 0 &&
      width > 1 &&
      [...this.#lands.values()].every(({ wait }) => wait <= 0) &&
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
      all([land.x, land.y, land.w, land.h, land.calm, land.flat, land.seen]);
      land.corners = [];
      [land.vx, land.vy, land.wait] = [0, 0, 0];
    }
    this.#aim();
    for (const land of this.#lands.values()) all([land.glow, land.hurt]);
    for (const dot of this.#dots.values()) {
      all([dot.x, dot.y, dot.r, dot.light, dot.halo, dot.hurt, dot.ring, dot.swell]);
      dot.wait = 0;
    }
    for (const line of this.#lines.values()) {
      all([line.light, line.hurt, line.seen, line.bx, line.by, line.tx, line.ty]);
      line.wait = 0;
      line.light.at = line.light.to = this.#lit?.links.has(line.key)
        ? (this.#lit.strength ?? 1)
        : 0;
      line.hurt.at = line.hurt.to = this.#lit?.broken !== undefined ? line.light.at : 0;
      line.drawn = 1;
    }
    all([this.#heal, this.#hush]);
    for (const land of this.#lands.values()) this.#shape(land);
  }

  #move(step: number): boolean {
    const { x, y, z } = this.#view;
    let isMoving = false;
    const go = (
      one: Spring,
      stiffness: number,
      damping: number,
      small?: number,
      along?: number,
    ) => {
      if (pull(one, stiffness, damping, small, step, along)) isMoving = true;
    };
    const shift = (one: Spring) => {
      if (shine(one, step)) isMoving = true;
    };
    /** It is not there yet. */
    const waits = (one: { wait: number }) => {
      if (one.wait <= 0) return false;
      one.wait -= step;
      isMoving = true;
      return true;
    };

    // The same pull on all three: then the point under the pointer stays where it is.
    if (this.#isCoasting) isMoving = [glide(x, step), glide(y, step)].includes(true);
    else {
      const [stiffness, damping] = this.#isLed ? [78, 17.4] : [200, 28];
      go(x, stiffness, damping);
      go(y, stiffness, damping);
      go(z, stiffness, damping, 0.0003);
    }
    this.#isCoasting &&= isMoving;
    const isLoose = !this.#isFixed && this.#last < this.#looseUntil;
    if (isLoose) {
      this.#touch(step);
      this.#tow(step);
    }
    for (const land of this.#lands.values()) {
      if (waits(land)) continue;
      if (land.isGliding) {
        land.isGliding = [glide(land.x, step), glide(land.y, step)].includes(true);
        if (!land.isGliding && this.#held.land === undefined) this.drop();
        isMoving = true;
      } else {
        // Pushed, it floats back. With text on it, it goes straight to its place.
        const damping = isLoose ? 11.5 : 20;
        go(land.x, 108, damping);
        go(land.y, 108, damping);
      }
      if (this.#held.land !== land.key) [land.vx, land.vy] = [land.x.v, land.y.v];
      // What gets smaller is out of the way before something else comes.
      for (const side of [land.w, land.h]) {
        if (side.to < side.at) go(side, 210, 28);
        else go(side, 112, 20.5);
      }
      go(land.calm, 112, 21, 0.005);
      go(land.flat, 112, 21, 0.005);
      go(land.seen, 90, 19, 0.004);
      shift(land.glow);
      go(land.hurt, 90, 19, 0.004);
      isMoving = this.#shape(land, step) || isMoving;
    }
    const held = this.#held.dot === undefined ? undefined : this.#dots.get(this.#held.dot);
    const home = held && this.#lands.get(held.land);
    const from = held && home && spotOf(home, held);
    const pulledBy = from
      ? { x: clamp(held.x.at - from.x, -130, 130), y: clamp(held.y.at - from.y, -130, 130) }
      : undefined;
    const groups = new Map<LandKey, DotState[]>();
    for (const dot of this.#dots.values()) {
      const land = this.#lands.get(dot.land);
      if (land && !dot.isRow && !dot.isOut && dot.wait <= 0 && softness(land) > 0.5) {
        const group = groups.get(dot.land);
        if (group) group.push(dot);
        else groups.set(dot.land, [dot]);
      }
      if (land && dot !== held) {
        const spot = spotOf(land, dot);
        dot.x.to = spot.x;
        dot.y.to = spot.y;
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
        const pulled = dot.isRow ? undefined : this.#pulled.get(dot.key);
        if (pulled !== undefined && pulledBy) {
          dot.x.to += pulledBy.x * pulled;
          dot.y.to += pulledBy.y * pulled;
        }
        // Next to its name it is part of the text: there it moves with it.
        const soft = dot.isRow ? 0 : softness(land);
        // In a hand it is shaken. Otherwise they stay close to their place.
        const share = dot.isRow ? 1 : 0.68 - (isLoose ? 0.36 : 0) * soft;
        const part = (of: number, { to }: Spring) => (to < 1 ? 0 : of / to);
        const side = land.vx + (dot.isRow ? -land.w.v / 2 : part(dot.place.x, land.w) * land.w.v);
        const down = land.vy + (dot.isRow ? -land.h.v / 2 : part(dot.place.y, land.h) * land.h.v);
        const mass = 1 + (massOf(dot.r.to) - 1) * soft;
        const [stiffness, damping] = dot.isRow
          ? [420, 40]
          : [210 / mass, (25 - 13.5 * soft) / Math.sqrt(mass)];
        go(dot.x, stiffness, damping, 0.05, side * share);
        go(dot.y, stiffness, damping, 0.05, down * share);
        if (soft > 0.5) this.#wall(land, dot);
      }
      if (waits(dot)) continue;
      go(dot.r, 215, 17, 0.03);
      shift(dot.light);
      shift(dot.halo);
      shift(dot.ring);
      go(dot.hurt, 170, 25, 0.004);
      go(dot.swell, 260, 23, 0.004);
    }
    for (const group of groups.values()) bump(group, held, step);
    const speedOf = (dot: DotState): [number, number] =>
      dot === held ? [this.#grip.vx, this.#grip.vy] : [dot.x.v, dot.y.v];
    for (const line of this.#lines.values()) {
      const from = this.#dots.get(line.from);
      const to = this.#dots.get(line.to);
      if (!from || !to) {
        if (line.isOut) line.seen.at = 0;
        continue;
      }
      // The middle of a string is heavier than its ends: it follows later, and swings.
      const [ax, ay] = speedOf(from);
      const [bx, by] = speedOf(to);
      const long = Math.hypot(to.x.at - from.x.at, to.y.at - from.y.at);
      const turn = pitch(long);
      // Next to an open territory there is text: there it comes to rest soon.
      const loss = this.#isFixed ? 0.6 : 0.19;
      const [one, two] = [turn * turn, (turn * 1.8) ** 2];
      line.bx.v -= (ax + bx) * 0.5 * 0.085 * one * step;
      line.by.v -= (ay + by) * 0.5 * 0.085 * one * step;
      line.tx.v -= (ax - bx) * 0.5 * 0.05 * two * step;
      line.ty.v -= (ay - by) * 0.5 * 0.05 * two * step;
      go(line.bx, one, 2 * loss * turn, 0.12);
      go(line.by, one, 2 * loss * turn, 0.12);
      go(line.tx, two, 3.6 * loss * turn, 0.12);
      go(line.ty, two, 3.6 * loss * turn, 0.12);
      const most = 24 + long * 0.28;
      for (const bend of [line.bx, line.by, line.tx, line.ty]) {
        bend.at = clamp(bend.at, -most, most);
      }
      if (!waits(line)) go(line.seen, 46, 13.6, 0.004);
      shift(line.light);
      go(line.hurt, 170, 25, 0.004);
      if (line.light.to > 0 && line.drawn < 1) {
        line.drawn = Math.min(1, line.drawn + step * (this.#lit?.broken === undefined ? 2.9 : 2.5));
        isMoving = true;
        // It moves fast at first: here, the light has almost arrived.
        if (line.drawn > 0.6 && !line.hasHit) this.#hit(line, from, to, long);
      }
    }
    shift(this.#hush);
    go(this.#heal, 60, 15, 0.004);
    return isMoving;
  }

  /** The light arrives: the shape there gets a small push, and the string trembles. */
  #hit(line: LineState, from: DotState, to: DotState, long: number): void {
    line.hasHit = true;
    const isBroken = this.#lit?.broken !== undefined;
    const force = isBroken ? 170 : (this.#lit?.strength ?? 1) < 1 ? 22 : 80;
    const way = (line.isReversed ? -1 : 1) / Math.max(1, long);
    const [dx, dy] = [(to.x.at - from.x.at) * way, (to.y.at - from.y.at) * way];
    const goal = line.isReversed ? from : to;
    if (!goal.isRow && goal.key !== this.#lit?.named) {
      const push = force / massOf(goal.r.to);
      knock(goal.x, goal.y, dx * push, dy * push, force * 1.5);
    }
    const side = line.key.length % 2 === 0 ? 0.6 : -0.6;
    knock(line.bx, line.by, -dy * force * side, dx * force * side, 190);
  }

  /** The skin holds what is inside. A shape that flies against it comes back, and leaves a bump. */
  #wall(land: Land, dot: DotState): void {
    const [dx, dy] = [dot.x.at - land.x.at, dot.y.at - land.y.at];
    const far = Math.max(1, Math.hypot(dx, dy));
    const [nx, ny] = [dx / far, dy / far];
    const angle = Math.atan2(dy, dx);
    const inner = reach(land.w.at, land.h.at, angle, squareness(land)) - dot.r.at - 5;
    // Somebody may have put it close to the edge.
    const most = Math.max(inner, Math.hypot(dot.x.to - land.x.at, dot.y.to - land.y.at) + 2);
    if (far < most) return;
    // Never outside, however fast its territory is.
    dot.x.at = land.x.at + nx * most;
    dot.y.at = land.y.at + ny * most;
    const out = dot.x.v * nx + dot.y.v * ny - land.vx * nx - land.vy * ny;
    if (out <= 0) return;
    dot.x.v -= nx * out * 1.5;
    dot.y.v -= ny * out * 1.5;
    if (out < 30) return;
    for (const corner of land.corners) {
      const part = falloff(Math.hypot(corner.x - dot.x.at, corner.y - dot.y.at), 60);
      corner.vx += nx * out * part * 0.8;
      corner.vy += ny * out * part * 0.8;
    }
  }

  /** The outline is the skin of a balloon around its territory. */
  #shape(land: Land, step = STEP): boolean {
    const { corners, noise } = land;
    const isNew = corners.length === 0;
    const held = this.#held.dot === undefined ? undefined : this.#dots.get(this.#held.dot);
    const own = held?.land === land.key ? held : undefined;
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
      if (isNew) corners[i] = { x, y, vx: 0, vy: 0 };
      // It goes along with the place and with the size.
      SKIN.x[i] = x;
      SKIN.y[i] = y;
      SKIN.vx[i] = land.vx + ((x - land.x.at) / Math.max(20, land.w.at)) * land.w.v;
      SKIN.vy[i] = land.vy + ((y - land.y.at) / Math.max(20, land.h.at)) * land.h.v;
    }
    // On the way to another picture, nothing may stick out of it.
    const isLoose = this.#last < this.#looseUntil;
    const drag = isLoose ? 1 : 0.35;
    if (!isLoose && !isNew) {
      // When its territory stops, the skin stops with it, and does not run on.
      const [bx, by] = [(land.vx - land.wasX) * 0.8, (land.vy - land.wasY) * 0.8];
      const wide = (land.w.v - land.wasW) / Math.max(20, land.w.at);
      const high = (land.h.v - land.wasH) / Math.max(20, land.h.at);
      for (const corner of corners) {
        corner.vx += bx + (corner.x - land.x.at) * wide;
        corner.vy += by + (corner.y - land.y.at) * high;
      }
    }
    [land.wasX, land.wasY, land.wasW, land.wasH] = [land.vx, land.vy, land.w.v, land.h.v];
    return (
      !isNew &&
      stretch(corners, SKIN, softness(land), step, {
        vx: land.vx * drag,
        vy: land.vy * drag,
      })
    );
  }

  #moveText(): void {
    this.#found = undefined;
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
      element.style.setProperty("--seen", land.seen.at >= 0.995 ? "1" : land.seen.at.toFixed(3));
      // Text comes when there is room for it, so it never sticks out.
      const near = Math.min(
        ...[land.w, land.h].map(({ at, to }) => (to < 1 ? 1 : Math.min(at / to, to / at))),
      );
      const room = clamp((near - 0.86) / 0.12, 0, 1);
      element.style.setProperty("--room", room.toFixed(3));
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
    this.#found ??= this.#findTexts();
    return this.#found;
  }

  #findTexts(): Area[] {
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

  /** As much of a name as there is room for. All of it is shown when somebody points at it. */
  #cut(text: string, most: number): string {
    const context = this.#context;
    if (!context || context.measureText(text).width <= most) return text;
    let length = text.length - 1;
    while (length > 4 && context.measureText(`${text.slice(0, length)}…`).width > most) length -= 1;
    return `${text.slice(0, length).trimEnd()}…`;
  }

  /**
   * Finds a place for the names on the map: of everything that lights up with the dot that is
   * pointed at, or else of the most important dots. True while they still come or go.
   */
  #nameDots(now: number, isMoving: boolean, passed: number): boolean {
    const context = this.#context;
    if (!context) return false;
    const isDue =
      this.#lit?.named !== undefined ||
      this.#lit !== this.#placedFor ||
      now - this.#placedAt >= PLACE_MS;
    // They ride along with their dots. When everything has come to rest, they are placed again.
    if (isDue || !isMoving) {
      this.#placedAt = now;
      this.#placedFor = this.#lit;
      this.#placeAll(context);
    }
    let isFading = false;
    for (const [key, name] of this.#names) {
      const dot = this.#dots.get(key);
      const to = name.isOn && dot && !dot.isOut && !dot.isGone ? 1 : 0;
      if (this.#isStill) name.at = to;
      else name.at = to === 1 ? Math.min(1, name.at + passed / 0.2) : name.at - passed / 0.12;
      if (!dot || name.at <= 0) this.#names.delete(key);
      else if (name.at !== to) isFading = true;
    }
    return isFading;
  }

  #placeAll(context: CanvasRenderingContext2D): void {
    const lit = this.#lit;
    const { x, y, z } = this.#view;
    const { width, height } = this.#size;
    const found = new Map<string, Name & { text: string }>();
    const toPage = (one: { x: Spring; y: Spring }) => ({
      x: one.x.at * z.at + x.at,
      y: one.y.at * z.at + y.at,
    });

    if (z.at >= FAR) {
      context.font = this.#font();
      const asks = this.#asked();
      const isAsked = asks !== undefined;
      const asked: (NameInput & { text: string })[] = [];
      const always: (NameInput & { text: string; land: LandKey; rank: number })[] = [];
      const dots: (Area & { key: string })[] = [];
      const quiet: Area[] = [];
      const blocked = this.#texts();
      if (this.#card) blocked.push(this.#card);
      for (const dot of this.#dots.values()) {
        const land = this.#lands.get(dot.land);
        if (dot.isOut || dot.isGone || !land) continue;
        // First the shape, then its name.
        if (dot.wait > 0 || dot.r.at < dot.r.to * 0.6 || !isGrown(land)) continue;
        // On its way it keeps the names that it has. New ones come when it is there.
        const isFast = Math.hypot(land.x.v, land.y.v) > 60;
        if (isFast && lit?.named === undefined && !this.#names.has(dot.key)) continue;
        const at = toPage(dot);
        const r = Math.max(3, dot.r.at * z.at);
        if (at.x < 0 || at.y < 0 || at.x > width || at.y > height) continue;
        const own = { ...at, w: 2 * r, h: 2 * r };
        dots.push({ key: dot.key, ...own });
        if (dot.key === lit?.named) blocked.push(own);
        if (dot.key === lit?.named || dot.isRow) continue;
        const isLit = lit?.items.has(dot.key) === true;
        if (!isLit) quiet.push(own);
        const home = { ...toPage(land), w: land.w.at * z.at - 10, h: land.h.at * z.at - 10 };
        const base = { key: dot.key, ...at, r, h: NAME_H, home };
        if (asks?.has(dot.key)) {
          asked.push({ ...base, text: dot.name, w: this.#width(dot.key, dot.name) + 10 });
        }
        if (dot.rank !== undefined && (!lit || isLit)) {
          const text = this.#cut(dot.name, clamp(home.w - 14, 84, 200));
          const w = Math.ceil(context.measureText(text).width) + 10;
          always.push({ ...base, text, w, land: dot.land, rank: dot.rank });
        }
      }
      const window = { x: width / 2, y: height / 2, w: width - 8, h: height - 4 };
      const keep = (names: ReadonlyMap<string, Name>, all: readonly (NameInput & Named)[]) => {
        for (const { key, text } of all) {
          const name = names.get(key);
          if (name) found.set(key, { ...name, text });
        }
      };
      if (isAsked) {
        // What is nearest to the dot chooses first.
        const near = (key: string) => lit?.items.get(key) ?? 0;
        asked.sort((a, b) => near(a.key) - near(b.key) || a.y - b.y);
        const before = new Map<string, Name>();
        for (const [key, name] of this.#names) before.set(key, { ...name, x: 0, y: 0 });
        const placed = placeNames(asked, blocked, quiet, window, before);
        if (placed) keep(placed, asked);
      }
      if (found.size === 0) {
        // In a small window there is room for fewer, and seen from nearby for more.
        const most = {
          all: clamp(Math.round((width * height * Math.max(1, z.at)) / 95_000), 3, 16),
          land: z.at < 1.3 ? 2 : z.at < 1.9 ? 3 : 4,
        };
        always.sort((a, b) => a.rank - b.rank);
        const before = new Map([...this.#names].map(([key, { spot }]) => [key, spot]));
        keep(placeSome(always, blocked, dots, window, most, before), always);
      }
    }

    for (const [key, name] of this.#names) if (!found.has(key)) name.isOn = false;
    for (const [key, { isFar, spot, text, ...area }] of found) {
      const dot = this.#dots.get(key);
      if (!dot) continue;
      const at = toPage(dot);
      const old = this.#names.get(key);
      const isSame = old?.spot === spot && old.text === text;
      this.#names.set(key, {
        text,
        spot,
        isFar,
        dx: area.x - at.x,
        dy: area.y - at.y,
        w: area.w,
        h: area.h,
        // Another place: it appears there, it does not jump.
        at: this.#isStill ? 1 : old ? (isSame ? old.at : Math.min(old.at, 0.3)) : 0,
        isOn: true,
      });
    }
    // One that goes makes room at once: two texts never cover each other.
    for (const [key, name] of this.#names) {
      const dot = this.#dots.get(key);
      if (name.isOn || !dot) continue;
      const at = toPage(dot);
      const own = { x: at.x + name.dx, y: at.y + name.dy, w: name.w, h: name.h };
      if ([...found.values()].some((one) => touches(one, own, 2))) this.#names.delete(key);
    }
  }

  /** Whose names belong to what is pointed at, or to what breaks. */
  #asked(): ReadonlySet<string> | ReadonlyMap<string, number> | undefined {
    const lit = this.#lit;
    if (!lit) return undefined;
    if (lit.named !== undefined) return lit.items.size - 1 <= FEW ? lit.items : undefined;
    if (lit.broken === undefined) return undefined;
    if (lit.pointed && lit.pointed.size <= FEW) return new Set([lit.broken, ...lit.pointed]);
    return lit.items.size - 1 <= FEW ? lit.items : new Set([lit.broken]);
  }

  #font(): string {
    this.#family ??= this.#root ? getComputedStyle(this.#root).fontFamily : "sans-serif";
    return `600 ${NAME}px ${this.#family}`;
  }

  #drawNames(context: CanvasRenderingContext2D): void {
    if (this.#names.size === 0) return;
    const { x, y, z } = this.#view;
    const { ratio } = this.#size;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.font = this.#font();
    context.textAlign = "center";
    context.textBaseline = "middle";
    const all = [...this.#names].flatMap(([key, name]) => {
      const dot = this.#dots.get(key);
      if (!dot) return [];
      const [dotX, dotY] = [dot.x.at * z.at + x.at, dot.y.at * z.at + y.at];
      return [{ dot, dotX, dotY, name, x: dotX + name.dx, y: dotY + name.dy }];
    });
    for (const { dot, dotX, dotY, name, x: nameX, y: nameY } of all) {
      if (!name.isFar) continue;
      context.globalAlpha = name.at;
      context.beginPath();
      context.moveTo(dotX, dotY);
      context.lineTo(nameX, nameY);
      context.lineWidth = 1;
      context.strokeStyle = paint(dot.color, 0.55);
      context.stroke();
    }
    for (const { dot, name, x: nameX, y: nameY } of all) {
      const isLit = this.#lit?.items.has(dot.key) === true;
      context.globalAlpha = name.at * name.at * (3 - 2 * name.at);
      // Lines pass behind it.
      context.beginPath();
      context.roundRect(nameX - name.w / 2, nameY - name.h / 2, name.w, name.h, 6);
      context.fillStyle = isLit ? "rgb(8 8 11 / 0.82)" : "rgb(0 0 0 / 0.62)";
      context.fill();
      // In the color of its territory: then it is clear where it belongs.
      context.fillStyle = "#f2f2f5";
      context.fillStyle = `color-mix(in srgb, ${dot.color} ${isLit ? 50 : 42}%, ${isLit ? "white" : "#c4c4cd"})`;
      context.fillText(name.text, nameX, nameY + 0.5);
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
      glow.addColorStop(0, paint(color, 0.68));
      glow.addColorStop(0.35, paint(color, 0.165));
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
    tx,
    ty,
  }: LineState): [number, number, number, number, number, number, number, number] | undefined {
    const a = this.#dots.get(from);
    const b = this.#dots.get(to);
    if (!a || !b || a.r.at < 0.5 || b.r.at < 0.5) return undefined;
    const start = this.#lands.get(a.land);
    const home = a.isRow ? start : undefined;
    const goal = this.#lands.get(b.land);
    const isRight = b.x.at > a.x.at;
    // In a list, lines leave at the edge: the text stays free. What has no name there stands
    // below the names, and its lines end at the edge, too.
    const isInList = (dot: DotState, land: Land | undefined) => !dot.isRow && land?.calm.to === 1;
    const [isLowA, isLowB] = [isInList(a, start), isInList(b, goal)];
    if (a.land === b.land && isLowA !== isLowB) return undefined;
    const side = (land: Land, isAtRight: boolean) =>
      land.x.at + (isAtRight ? 1 : -1) * (land.w.at / 2 - 7);
    const isApart = a.land !== b.land;
    const x1 = isApart && start && ((home && isRight) || isLowA) ? side(start, isRight) : a.x.at;
    const x2 = isApart && goal && ((b.isRow && !isRight) || isLowB) ? side(goal, !isRight) : b.x.at;
    const [y1, y2] = [a.y.at, b.y.at];
    const [sx, sy] = [(bx.at + tx.at) * 1.33, (by.at + ty.at) * 1.33];
    const [ex, ey] = [(bx.at - tx.at) * 1.33, (by.at - ty.at) * 1.33];
    if (a.land === b.land) {
      // Within a territory: a small bow to the side.
      const bow = 26 + Math.abs(y2 - y1) * 0.25;
      const side = a.isRow ? -14 : bow;
      return [x1, y1, x1 + side + sx, y1 + sy, x2 + side + ex, y2 + ey, x2, y2];
    }
    if (this.#isFixed && start && goal && Math.abs(start.x.at - goal.x.at) < 40) {
      // One above the other, next to an open one: around the outside of the names.
      const side = Math.min(44, 20 + Math.abs(y2 - y1) * 0.12);
      return [a.x.at, y1, a.x.at - side + sx, y1 + sy, b.x.at - side + ex, y2 + ey, b.x.at, y2];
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
      return [ax, ay, ax + sx, ay + k + sy, bx + ex, by - k + ey, bx, by];
    }
    const k = Math.max(30, Math.abs(x2 - x1) * 0.46) * (isRight ? 1 : -1);
    return [x1, y1, x1 + k + sx, y1 + sy, x2 - k + ex, y2 + ey, x2, y2];
  }

  #lineColor(line: LineState): string {
    return this.#dots.get(line.from)?.color ?? "#a9adb8";
  }

  /**
   * All of a line, or only what is in one of the territories that it joins. First the quiet
   * part of all lines and then the bright one of some, so that nothing crosses over these.
   */
  #drawLine(
    context: CanvasRenderingContext2D,
    line: LineState,
    isBright: boolean,
    within?: Land,
  ): void {
    if (isBright ? line.light.at < 0.01 : line.isHidden) return;
    const curve = this.#curve(line);
    if (!curve) return;
    const [x1, y1, , , , , x2, y2] = curve;
    const [start, end] = within ? this.#rangeIn(within, line, curve) : [0, 1];
    const color = this.#lineColor(line);
    const isShared = line.from.startsWith("shared") || line.to.startsWith("shared");
    const seen = clamp(line.seen.at, 0, 1);
    const light = line.light.at * seen;
    if (!isBright) {
      const idle = isShared ? 0 : 0.16 - 0.115 * clamp(this.#hush.at, 0, 1);
      // Plucked, it shines a little.
      const swing = Math.hypot(line.bx.v, line.by.v) + Math.hypot(line.tx.v, line.ty.v);
      const alpha = idle * (1 + Math.min(1.4, swing / 130)) * (1 - light) * seen;
      if (alpha <= 0.01) return;
      // Pulled long, a line gets thin.
      const far = Math.hypot(x2 - x1, y2 - y1);
      context.lineWidth = clamp(1.25 - far / 2400, 0.7, 1.2) * this.#pen;
      context.strokeStyle = paint(color, alpha);
      follow(context, slice(curve, start, end));
      context.stroke();
      return;
    }
    // It sets off quickly and arrives softly.
    const part = 1 - (1 - line.drawn) ** 3;
    const [first, last] = line.isReversed
      ? [Math.max(start, 1 - part), end]
      : [start, Math.min(end, part)];
    if (first >= last) return;
    follow(context, slice(curve, first, last));
    // Dark at both sides: where two cross, each can still be followed.
    context.lineWidth = 6 * this.#pen;
    context.strokeStyle = `rgb(0 0 0 / ${(0.6 * light).toFixed(3)})`;
    context.stroke();
    context.strokeStyle = paint(color, 0.12 * light, line.hurt.at);
    context.stroke();
    context.lineWidth = 2.1 * this.#pen;
    context.strokeStyle = paint(color, 0.95 * light, line.hurt.at);
    context.stroke();
    // A spark runs ahead while it is drawn: it shows the way.
    const spark = 4 * line.drawn * (1 - line.drawn) * light;
    if (spark < 0.03 || (this.#lit?.strength ?? 1) < 1) return;
    const [px, py] = pointAt(curve, line.isReversed ? first : last);
    const size = 11 * this.#pen;
    context.globalAlpha = clamp(spark, 0, 1);
    context.drawImage(
      this.#halo(line.hurt.at > 0.5 ? RED : color),
      px - size,
      py - size,
      size * 2,
      size * 2,
    );
    context.globalAlpha = 1;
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
        [9, 0.155],
        [19, 0.085],
        [31, 0.04],
      ] as const) {
        this.#trace(context, land, grow);
        context.lineWidth = 1;
        const light = alpha * (0.35 + land.glow.at) * clamp(land.seen.at, 0, 1);
        context.strokeStyle = paint(land.color, light, land.hurt.at);
        context.stroke();
      }
    }
    for (const isBright of [false, true]) {
      for (const line of lines) this.#drawLine(context, line, isBright);
    }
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
    const seen = clamp(land.seen.at, 0, 1);
    if (seen < 0.01) return;
    this.#trace(context, land);
    // Not see-through: a line that only passes goes behind it.
    context.fillStyle = "#000";
    context.fill();
    const [x, y] = [land.x.at, land.y.at];
    const far = Math.max(land.w.at, land.h.at) * 0.62;
    const fill = context.createRadialGradient(x, y - land.h.at * 0.2, 0, x, y, far);
    fill.addColorStop(0, paint(color, (0.07 + glow * 0.1) * seen, red));
    fill.addColorStop(1, paint(color, (0.035 + glow * 0.075) * seen, red));
    context.fillStyle = fill;
    context.fill();

    const own = lines.filter(
      ({ from, to }) =>
        this.#dots.get(from)?.land === land.key || this.#dots.get(to)?.land === land.key,
    );
    for (const isBright of [false, true]) {
      for (const line of own) this.#drawLine(context, line, isBright, land);
    }
    if (this.#crackLand === land.key && this.#heal.at > 0.01) this.#drawCracks(context, land);
    // Closed, like the shell of a nut. An open one shows its text instead.
    const shell = land.isClosed === true ? softness(land) : 0;
    for (const [grow, alpha] of [
      [-11, 0.34],
      [-22, 0.17],
    ] as const) {
      if (shell < 0.02) break;
      this.#trace(context, land, grow);
      context.lineWidth = this.#pen;
      context.strokeStyle = paint(color, alpha * (0.6 + glow) * seen * shell, red);
      context.stroke();
    }

    this.#trace(context, land);
    context.lineWidth = 9;
    context.strokeStyle = paint(color, (0.024 + glow * 0.058) * seen, red);
    context.stroke();
    context.lineWidth = 1.5 * this.#pen;
    context.strokeStyle = paint(color, (0.3 + glow * 0.6) * seen, red);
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
    const r = dot.r.at * (1 + 0.2 * dot.swell.at);
    if (r < 0.4) return;
    const [x, y] = [dot.x.at, dot.y.at];
    const light = clamp(dot.light.at, 0, 1);
    const red = dot.hurt.at;
    if (dot.halo.at > 0.02) {
      const size = r * (2.6 + dot.halo.at * 1.6);
      const all = clamp(dot.halo.at * light * 0.75, 0, 1);
      // From its own color into red, not from one frame to the next.
      const mixed = clamp(red, 0, 1);
      for (const [color, part] of [
        [dot.color, 1 - mixed],
        [RED, mixed],
      ] as const) {
        if (part < 0.02) continue;
        context.globalAlpha = all * part;
        context.drawImage(this.#halo(color), x - size, y - size, size * 2, size * 2);
      }
      context.globalAlpha = 1;
    }
    const isBroken = this.#broken === dot.key && this.#heal.at > 0.05;
    context.fillStyle = paint(dot.color, light, red);
    if (isBroken) {
      // Two halves, apart.
      const gap = clamp(this.#heal.at, 0, 1.2) * 3.8;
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
    if (dot.ring.at > 0.02) {
      context.beginPath();
      context.arc(x, y, r + 4.5, 0, 2 * Math.PI);
      context.lineWidth = 1.6 * this.#pen;
      context.strokeStyle = paint("#ffffff", 0.95 * dot.ring.at);
      context.stroke();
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

function pointAt([x1, y1, x2, y2, x3, y3, x4, y4]: Curve, part: number): [number, number] {
  const rest = 1 - part;
  const [a, b] = [rest * rest * rest, 3 * rest * rest * part];
  const [c, d] = [3 * rest * part * part, part * part * part];
  return [a * x1 + b * x2 + c * x3 + d * x4, a * y1 + b * y2 + c * y3 + d * y4];
}

function follow(context: CanvasRenderingContext2D, [a, b, c, d, e, f, g, h]: Curve): void {
  context.beginPath();
  context.moveTo(a, b);
  context.bezierCurveTo(c, d, e, f, g, h);
}
