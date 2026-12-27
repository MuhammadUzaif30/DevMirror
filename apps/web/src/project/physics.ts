import { clamp } from "./layout";
import type { Spring } from "./stage";

/**
 * What makes the map feel like things: a line is a string, a territory is a balloon, a shape is a
 * small ball in it. Nothing here moves by itself. It all begins with a hand, and it comes to rest.
 */

/** A push. However many come at once, they do not make it faster than this. */
export function knock(x: Spring, y: Spring, dx: number, dy: number, most: number): void {
  const before = Math.hypot(x.v, y.v);
  x.v += dx;
  y.v += dy;
  const speed = Math.hypot(x.v, y.v);
  const limit = Math.max(before, most);
  if (speed <= limit) return;
  x.v *= limit / speed;
  y.v *= limit / speed;
}

/** The way of the pointer since it was last seen. */
export interface Way {
  x: number;
  y: number;
  dx: number;
  dy: number;
}

/** From a point to the nearest place on the way: a quick hand does not jump over anything. */
export function awayFrom({ x, y, dx, dy }: Way, px: number, py: number): number {
  const long = dx * dx + dy * dy;
  const part = long === 0 ? 0 : clamp(((px - x) * dx + (py - y) * dy) / long, 0, 1);
  return Math.hypot(px - x - dx * part, py - y - dy * part);
}

/** From 1 here to 0 at the edge, without a step. */
export const falloff = (away: number, radius: number): number =>
  away >= radius ? 0 : (1 - (away / radius) ** 2) ** 2;

/** A long string swings slowly, a short one quickly. Turns per second, times 2 pi. */
export const pitch = (length: number): number => clamp(2600 / (length + 40), 7.5, 16);

/** A large shape is heavier. */
export const massOf = (r: number): number => clamp(r / 7.5, 0.6, 1.9);

export interface Corner {
  x: number;
  y: number;
  vx: number;
  vy: number;
}

/** Where the skin of a balloon wants to be, and how fast that place moves. */
export interface Skin {
  x: Float64Array;
  y: Float64Array;
  vx: Float64Array;
  vy: Float64Array;
}

export const skinOf = (corners: number): Skin => ({
  x: new Float64Array(corners),
  y: new Float64Array(corners),
  vx: new Float64Array(corners),
  vy: new Float64Array(corners),
});

/** How much the air holds back a skin that moves. */
const DRAG = 9;

const offX = new Float64Array(64);
const offY = new Float64Array(64);
const wasX = new Float64Array(64);
const wasY = new Float64Array(64);

/**
 * One step of a skin that is stretched: every corner pulls at the next one, so a dent runs around
 * it as a wave. And there is air inside: pressed in on one side, it comes out on the others.
 * `soft` goes from 0, a sheet of paper, to 1, a balloon. True while it moves.
 */
export function stretch(
  corners: Corner[],
  skin: Skin,
  soft: number,
  step: number,
  body: { vx: number; vy: number },
): boolean {
  const n = corners.length;
  let air = 0;
  for (let i = 0; i < n; i += 1) {
    const { x, y, vx, vy } = corners[i] as Corner;
    offX[i] = x - (skin.x[i] as number);
    offY[i] = y - (skin.y[i] as number);
    wasX[i] = vx;
    wasY[i] = vy;
    const angle = (i / n) * 2 * Math.PI;
    air += ((offX[i] as number) * Math.cos(angle) + (offY[i] as number) * Math.sin(angle)) / n;
  }
  const [tension, thick, press] = [760 * soft, 7 * soft, 460 * soft * air];
  const damping = 23 - 15.5 * soft;
  const pullOn = (off: Float64Array, was: Float64Array, i: number, a: number, b: number) =>
    -250 * (off[i] as number) +
    tension * ((off[a] as number) + (off[b] as number) - 2 * (off[i] as number)) +
    thick * ((was[a] as number) + (was[b] as number) - 2 * (was[i] as number));
  let isMoving = false;
  for (let i = 0; i < n; i += 1) {
    const corner = corners[i] as Corner;
    const [a, b] = [(i + n - 1) % n, (i + 1) % n];
    const angle = (i / n) * 2 * Math.PI;
    corner.vx += (pullOn(offX, wasX, i, a, b) - press * Math.cos(angle)) * step;
    corner.vy += (pullOn(offY, wasY, i, a, b) - press * Math.sin(angle)) * step;
    corner.vx += damping * ((skin.vx[i] as number) - (wasX[i] as number)) * step;
    corner.vy += damping * ((skin.vy[i] as number) - (wasY[i] as number)) * step;
    // The air outside holds it back while all of it moves.
    corner.vx -= DRAG * body.vx * step;
    corner.vy -= DRAG * body.vy * step;
    corner.x += corner.vx * step;
    corner.y += corner.vy * step;
    if (
      Math.abs((skin.x[i] as number) - corner.x) + Math.abs((skin.y[i] as number) - corner.y) >
        0.12 ||
      Math.abs(corner.vx) + Math.abs(corner.vy) > 1.4
    ) {
      isMoving = true;
    }
  }
  return isMoving;
}

/** Something round that others bump into. */
export interface Ball {
  x: Spring;
  y: Spring;
  r: Spring;
}

/** Shapes do not pass through each other. Where they belong, they never push. */
export function bump(balls: readonly Ball[], held: Ball | undefined, step: number): void {
  for (let i = 0; i < balls.length; i += 1) {
    const a = balls[i] as Ball;
    for (let j = i + 1; j < balls.length; j += 1) {
      const b = balls[j] as Ball;
      const [dx, dy] = [b.x.at - a.x.at, b.y.at - a.y.at];
      const most = a.r.at + b.r.at + 6;
      if (Math.abs(dx) >= most || Math.abs(dy) >= most) continue;
      const far = Math.max(0.5, Math.hypot(dx, dy));
      const rest = Math.hypot(b.x.to - a.x.to, b.y.to - a.y.to);
      const lacking = Math.min(most, rest) - far;
      if (lacking <= 0) continue;
      const push = (lacking * 1100 * step) / far;
      const [ma, mb] = [massOf(a.r.to), massOf(b.r.to)];
      if (a !== held) knock(a.x, a.y, (-dx * push) / ma, (-dy * push) / ma, 420);
      if (b !== held) knock(b.x, b.y, (dx * push) / mb, (dy * push) / mb, 420);
    }
  }
}
