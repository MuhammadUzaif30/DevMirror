import { describe, expect, it } from "vitest";
import { FLIGHT_MS, flightTo, framesOf, onTheWay, shiftOf } from "./flight";

const base = { x: 700, y: 400, r: 300 };
const ring = { x: 500, y: 300, r: 30 };
const middle = (one: { x: number; y: number; r: number }) => [one.x, one.y, one.r];

describe("the flight from one folder into another", () => {
  it("starts where the ring is, and ends where the map stands still", () => {
    const frames = framesOf(flightTo(base, ring, base), base);
    const { x, y, scale } = shiftOf(base, ring);
    expect(frames[0]?.transform).toBe(
      `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px) scale(${scale.toFixed(5)})`,
    );
    expect(frames.at(-1)?.transform).toBe("translate(0.00px, 0.00px) scale(1.00000)");
  });

  it("only comes closer: it never goes past its goal", () => {
    const way = flightTo(base, ring, base);
    const sizes = Array.from(
      { length: 40 },
      (_, i) => onTheWay(way, (i / 39) * FLIGHT_MS, base).at.r,
    );
    expect(sizes).toEqual([...sizes].sort((a, b) => a - b));
    expect(Math.max(...sizes)).toBeCloseTo(base.r);
  });

  it("goes on from the same place and as fast, if the reader changes their mind", () => {
    const { at, speed } = onTheWay(flightTo(base, ring, base), 150, base);
    const next = onTheWay(flightTo(base, at, ring, speed), 0, base);
    middle(next.at).forEach((one, i) => expect(one).toBeCloseTo(middle(at)[i] ?? NaN));
    next.speed.forEach((one, i) => expect(one).toBeCloseTo(speed[i] ?? NaN));
  });
});
