/** Geometry of the map: plain numbers in, plain numbers and SVG paths out. */

export interface Point {
  x: number;
  y: number;
}

/** A circle that must be inside of a shape, or that others must keep away from. */
export interface Round extends Point {
  r: number;
}

const GOLDEN_ANGLE = 2.39996;
const round = (value: number) => Math.round(value * 10) / 10;
export const at = ({ x, y }: Point) => `${round(x)} ${round(y)}`;
export const between = (a: Point, b: Point, part: number): Point => ({
  x: a.x + (b.x - a.x) * part,
  y: a.y + (b.y - a.y) * part,
});
export const distance = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);
export const angleOf = (from: Point, to: Point) => Math.atan2(to.y - from.y, to.x - from.x);
export const polar = (center: Point, angle: number, r: number): Point => ({
  x: center.x + Math.cos(angle) * r,
  y: center.y + Math.sin(angle) * r,
});

/** `n` points as evenly spread as the seeds of a sunflower, within `r` of the middle. */
export function sunflower(n: number, r: number): Point[] {
  const step = r / Math.sqrt(Math.max(1, n));
  return Array.from({ length: n }, (_, i) =>
    polar({ x: 0, y: 0 }, i * GOLDEN_ANGLE, n === 1 ? 0 : step * Math.sqrt(i + 0.5)),
  );
}

export interface Body extends Point {
  /** Half of the room that it needs. */
  w: number;
  h: number;
  /** Rectangles, for what has a name under it; otherwise an ellipse. */
  boxed?: boolean;
  /** Stays where it is. */
  fixed?: boolean;
}

/** Pulls all bodies to the middle and apart from each other. Changes them. */
export function settle(
  bodies: readonly Body[],
  { center = { x: 0, y: 0 }, pull = { x: 0.016, y: 0.03 }, gap = 6, rounds = 260 } = {},
): void {
  for (let k = 0; k < rounds; k += 1) {
    // The last rounds only take apart.
    const cooling = Math.max(0, 1 - k / (rounds * 0.8));
    let moved = false;

    for (const body of bodies) {
      if (body.fixed) continue;
      body.x += (center.x - body.x) * pull.x * cooling;
      body.y += (center.y - body.y) * pull.y * cooling;
    }

    for (let i = 0; i < bodies.length; i += 1) {
      const a = bodies[i] as Body;

      for (let j = i + 1; j < bodies.length; j += 1) {
        const b = bodies[j] as Body;
        if (a.fixed && b.fixed) continue;
        const dx = b.x - a.x || 0.01 * (i - j);
        const dy = b.y - a.y || 0.013 * (j - i);
        const w = a.w + b.w + gap;
        const h = a.h + b.h + gap;
        // Most are nowhere near each other.
        if (dx >= w || -dx >= w || dy >= h || -dy >= h) continue;
        let mx = 0;
        let my = 0;

        if (a.boxed || b.boxed) {
          const ox = w - Math.abs(dx);
          const oy = h - Math.abs(dy);
          if (ox <= 0 || oy <= 0) continue;
          if (ox < oy * 1.1) mx = Math.sign(dx) * ox;
          else my = Math.sign(dy) * oy;
        } else {
          const far = Math.hypot(dx / w, dy / h);
          if (far >= 1) continue;
          const push = 1 / Math.max(far, 0.05) - 1;
          mx = dx * push;
          my = dy * push;
        }

        const share = a.fixed ? 0 : b.fixed ? 1 : 0.5;
        a.x -= mx * share;
        a.y -= my * share;
        b.x += mx * (1 - share);
        b.y += my * (1 - share);
        moved = true;
      }
    }

    if (!moved && cooling === 0) break;
  }
}

/** So many corners has the outline of a folder, always: one can then turn into the other. */
export const CORNERS = 72;
const TURN = (2 * Math.PI) / CORNERS;

/** An organic outline: from the middle, how far it reaches in each direction. */
export interface Outline {
  center: Point;
  reach: number[];
}

/** How much of a bay is filled: all of it would make a stiff shape of every folder. */
const FILLED = 0.82;

/** A shape with deep bays looks torn. They are filled, up to near a line across them. */
function withoutBays(reach: readonly number[]): number[] {
  const middle = { x: 0, y: 0 };
  const points = reach.map((r, i) => polar(middle, i * TURN, r));
  return reach.map((own, i) => {
    let across = own;
    // Every line between a corner before and one after it, less than half a turn apart.
    for (let before = 1; before < CORNERS / 2; before += 1) {
      const a = points[(i + CORNERS - before) % CORNERS] as Point;
      for (let after = 1; before + after < CORNERS / 2; after += 1) {
        const b = points[(i + after) % CORNERS] as Point;
        const [ux, uy] = [Math.cos(i * TURN), Math.sin(i * TURN)];
        const under = ux * (b.y - a.y) - uy * (b.x - a.x);
        if (Math.abs(under) < 1e-9) continue;
        across = Math.max(across, (a.x * (b.y - a.y) - a.y * (b.x - a.x)) / under);
      }
    }
    return own + (across - own) * FILLED;
  });
}

/** The outline around `rounds`, smooth, and at least `pad` away from each. */
export function outlineOf(
  rounds: readonly Round[],
  { pad = 18, smooth = 6, width = 0.5 }: { pad?: number; smooth?: number; width?: number } = {},
): Outline {
  const boxes = rounds.flatMap(({ x, y, r }) => [
    { x: x - r, y: y - r },
    { x: x + r, y: y + r },
  ]);
  const xs = boxes.map(({ x }) => x);
  const ys = boxes.map(({ y }) => y);
  const center =
    rounds.length === 0
      ? { x: 0, y: 0 }
      : { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
  let reach = Array.from({ length: CORNERS }, (_, i) => {
    let far = pad;

    for (const one of rounds) {
      const d = distance(center, one);
      const off = angleOf(center, one) - i * TURN;
      const turn = Math.atan2(Math.sin(off), Math.cos(off));
      // What is close to the middle reaches in every direction.
      if (Math.abs(turn) < width || d < one.r) {
        far = Math.max(far, d * Math.cos(turn) + one.r + pad);
      }
    }

    return far;
  });

  if (smooth > 0) reach = withoutBays(reach);

  for (let k = 0; k < smooth; k += 1) {
    reach = reach.map(
      (value, i) =>
        ((reach[(i + CORNERS - 1) % CORNERS] ?? value) +
          2 * value +
          (reach[(i + 1) % CORNERS] ?? value)) /
        4,
    );
  }

  return { center, reach };
}

/** How far an outline reaches in one direction. */
export function reachAt({ reach }: Outline, angle: number): number {
  const place = (((angle / TURN) % CORNERS) + CORNERS) % CORNERS;
  const before = Math.floor(place);
  const a = reach[before % CORNERS] ?? 0;
  const b = reach[(before + 1) % CORNERS] ?? 0;
  return a + (b - a) * (place - before);
}

export const isWithin = (outline: Outline, point: Point, more = 0) =>
  distance(outline.center, point) < reachAt(outline, angleOf(outline.center, point)) + more;

/** The closed, smooth path of an outline, `more` pixels further out. */
export function outlinePath({ center, reach }: Outline, more = 0): string {
  const points = reach.map((r, i) => polar(center, i * TURN, r + more));
  const point = (i: number) => points[(i + CORNERS) % CORNERS] as Point;
  let path = `M${at(point(0))}`;

  for (let i = 0; i < CORNERS; i += 1) {
    const [a, b, c, d] = [point(i - 1), point(i), point(i + 1), point(i + 2)];
    path += `C${at({ x: b.x + (c.x - a.x) / 6, y: b.y + (c.y - a.y) / 6 })} ${at({
      x: c.x - (d.x - b.x) / 6,
      y: c.y - (d.y - b.y) / 6,
    })} ${at(c)}`;
  }

  return `${path}Z`;
}

/** A line of the map: always one cubic curve, so that one can turn into another. */
export interface Curve {
  from: Point;
  a: Point;
  b: Point;
  to: Point;
}

export const curvePath = ({ from, a, b, to }: Curve) => `M${at(from)}C${at(a)} ${at(b)} ${at(to)}`;

export function pointOn({ from, a, b, to }: Curve, t: number): Point {
  const u = 1 - t;
  const mix = (p: number, q: number, r: number, s: number) =>
    u * u * u * p + 3 * u * u * t * q + 3 * u * t * t * r + t * t * t * s;
  return { x: mix(from.x, a.x, b.x, to.x), y: mix(from.y, a.y, b.y, to.y) };
}

/** From the border of one circle to that of another, bent to the side by `bend`. */
export function arc(from: Round, to: Round, bend: number): Curve {
  const d = Math.max(1, distance(from, to));
  const middle = between(from, to, 0.5);
  const top = {
    x: middle.x - ((to.y - from.y) / d) * bend * 1.33,
    y: middle.y + ((to.x - from.x) / d) * bend * 1.33,
  };
  const start = polar(from, angleOf(from, top), from.r);
  const end = polar(to, angleOf(to, top), to.r);
  return { from: start, a: between(start, top, 0.67), b: between(end, top, 0.67), to: end };
}

/** The two strokes of an open arrow head, at the end of a curve. */
export function headPath({ b, to }: Curve, size: number): string {
  const angle = angleOf(b, to);
  return `M${at(polar(to, angle + 2.6, size))}L${at(to)}L${at(polar(to, angle - 2.6, size))}`;
}

/** Many small circles as one path, which is much cheaper than an element for each. */
export const dotsPath = (dots: readonly Point[], r: number) =>
  dots
    .map(
      ({ x, y }) =>
        `M${at({ x: x - r, y })}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`,
    )
    .join("");

/** A part of a ring. */
export function wedgePath(inner: number, outer: number, start: number, end: number): string {
  const o = { x: 0, y: 0 };
  const large = end - start > Math.PI ? 1 : 0;
  return `M${at(polar(o, start, inner))}L${at(polar(o, start, outer))}A${outer} ${outer} 0 ${large} 1 ${at(polar(o, end, outer))}L${at(polar(o, end, inner))}A${inner} ${inner} 0 ${large} 0 ${at(polar(o, start, inner))}Z`;
}
