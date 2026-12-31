/**
 * The camera on its way from one folder into another. Two maps are drawn at that moment, and
 * both have the same folder: a ring on one, the whole area on the other. Whatever happens to
 * that ring on the screen happens to both maps, so they look like one that comes closer.
 */

/** Where something round is on the screen. */
export interface Round {
  x: number;
  y: number;
  r: number;
}

/** How far a map is moved and enlarged, from where it will be in the end. */
export interface Shift {
  x: number;
  y: number;
  scale: number;
}

export const STILL: Shift = { x: 0, y: 0, scale: 1 };

/** So fast it comes to rest: off at once, soft at the end, and never past its goal. */
const PULL = 9.5;
export const FLIGHT_MS = 820;
const FRAMES = 32;

/** A spring that does not swing: where it is after `t` seconds, and how fast. */
function spring(from: number, speed: number, to: number, t: number): [at: number, speed: number] {
  const away = from - to;
  const push = speed + PULL * away;
  const left = Math.exp(-PULL * t);
  return [to + (away + push * t) * left, (push - PULL * (away + push * t)) * left];
}

/** Enlarging by a half is always the same step, however large something is: hence `log`. */
type Place = [x: number, y: number, log: number];
const placeOf = ({ x, y, r }: Round): Place => [x, y, Math.log(Math.max(r, 0.01))];
const roundOf = ([x, y, log]: Place): Round => ({ x, y, r: Math.exp(log) });

export interface Flight {
  /** The ring on the map that moves, when that map stands still. */
  base: Round;
  from: Round;
  to: Round;
  speed: Place;
}

export const flightTo = (base: Round, from: Round, to: Round, speed: Place = [0, 0, 0]) => ({
  base,
  from,
  to,
  speed,
});

function at({ from, to, speed }: Flight, ms: number): { place: Place; speed: Place } {
  if (ms >= FLIGHT_MS) return { place: placeOf(to), speed: [0, 0, 0] };
  const [a, b] = [placeOf(from), placeOf(to)];
  const all = [0, 1, 2].map((i) => spring(a[i] ?? 0, speed[i] ?? 0, b[i] ?? 0, ms / 1_000));
  return {
    place: all.map(([where]) => where) as Place,
    speed: all.map(([, fast]) => fast) as Place,
  };
}

/** How a map has to be moved, so that a ring of it is at another place. */
export function shiftOf(base: Round, now: Round): Shift {
  const scale = now.r / base.r;
  return { x: now.x - base.x * scale, y: now.y - base.y * scale, scale };
}

export const shifted = ({ x, y, r }: Round, by: Shift): Round => ({
  x: by.x + x * by.scale,
  y: by.y + y * by.scale,
  r: r * by.scale,
});

/** Another ring of the same map, in the middle of a flight: where it is, and how fast. */
export function onTheWay(flight: Flight, ms: number, ring: Round): { at: Round; speed: Place } {
  const { place, speed } = at(flight, ms);
  const now = roundOf(place);
  const by = shiftOf(flight.base, now);
  const [dx, dy, dlog] = speed;
  const grow = by.scale * dlog;
  return {
    at: shifted(ring, by),
    speed: [dx + (ring.x - flight.base.x) * grow, dy + (ring.y - flight.base.y) * grow, dlog],
  };
}

const smooth = (part: number) => {
  const p = Math.min(1, Math.max(0, part));
  return p * p * (3 - 2 * p);
};

/** The pictures of a flight for one map, of which the graphics card draws what is between them. */
export function framesOf(
  flight: Flight,
  /** The same ring on this map, when it stands still. */
  base: Round,
  /** When it comes or goes, in ms; without it, it is there all the time. */
  light?: { from: number; to: number; start: number; end: number },
): Keyframe[] {
  return Array.from({ length: FRAMES + 1 }, (_, i) => {
    const ms = (i / FRAMES) * FLIGHT_MS;
    const { x, y, scale } = shiftOf(base, roundOf(at(flight, ms).place));
    return {
      transform: `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px) scale(${scale.toFixed(5)})`,
      ...(light && {
        opacity: (
          light.from +
          (light.to - light.from) * smooth((ms - light.start) / (light.end - light.start))
        ).toFixed(3),
      }),
    };
  });
}
