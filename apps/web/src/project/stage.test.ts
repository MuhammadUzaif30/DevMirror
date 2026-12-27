// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Box, around, boundsOf } from "./layout";
import type { LandKey } from "./model";
import { type LandInput, Stage } from "./stage";

const FRAME = { left: 20, top: 20, right: 1340, bottom: 560 };
const LANDS: readonly LandKey[] = [
  "pages",
  "api",
  "checks",
  "controllers",
  "services",
  "models",
  "shared",
];

describe("the layout around an open territory", () => {
  it("keeps the order of a request, inside the window, and nothing covers another", () => {
    for (const open of LANDS) {
      const boxes = around(FRAME, LANDS, open);
      const all = [...boxes].map(([key, box]) => ({ key, all: boundsOf([box]) }));
      expect(all).toHaveLength(7);
      const big = boxes.get(open) as Box;
      expect(big.w * big.h).toBeGreaterThan(0.55 * 1320 * 540);
      for (const { key, all: one } of all) {
        if (!one) throw new Error(key);
        expect(one.left, key).toBeGreaterThanOrEqual(FRAME.left - 1);
        expect(one.right, key).toBeLessThanOrEqual(FRAME.right + 1);
        expect(one.top, key).toBeGreaterThanOrEqual(FRAME.top - 1);
        expect(one.bottom, key).toBeLessThanOrEqual(FRAME.bottom + 1);
        for (const { key: other, all: two } of all) {
          if (key === other || !two) continue;
          const isApart =
            one.right <= two.left ||
            two.right <= one.left ||
            one.bottom <= two.top ||
            two.bottom <= one.top;
          expect(isApart, `${open}: ${key} ${other}`).toBe(true);
        }
      }
    }
    const services = around(FRAME, LANDS, "services");
    const x = (key: LandKey) => services.get(key)?.x ?? 0;
    expect(x("pages")).toBeLessThan(x("services"));
    expect(x("models")).toBeGreaterThan(x("services"));
  });
});

describe("the endless map", () => {
  let now: number;
  let frame: FrameRequestCallback | undefined;
  let stage: Stage;
  const box = (x: number): Box => ({ x, y: 300, w: 200, h: 200 });
  const land = (key: LandKey, x: number): LandInput => ({
    key,
    color: "#7aa5ff",
    box: box(x),
    isList: false,
    isOpen: false,
  });
  /** Lets time pass, until nothing moves. */
  const settle = () => {
    for (let i = 0; frame && i < 2000; i += 1) {
      const next = frame;
      frame = undefined;
      now += 16;
      next(now);
    }
    expect(frame).toBeUndefined();
  };
  const flick = (dx: number) => {
    for (let i = 0; i <= 4; i += 1) {
      stage.follow(100 + (dx * i) / 4, 100);
      now += i < 4 ? 16 : 0;
    }
  };

  beforeEach(() => {
    now = 1000;
    frame = undefined;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frame = callback;
      return 1;
    });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    stage = new Stage();
    stage.mount(document.createElement("canvas"), document.createElement("div"), () => undefined);
    stage.resize(1366, 580, 1);
    stage.update([land("pages", 200), land("api", 900)], [], []);
    settle();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("keeps the point under the pointer in its place while it zooms", () => {
    const before = stage.toMap(500, 250);
    stage.zoomAt(500, 250, 0.5);
    for (let i = 0; i < 5; i += 1) {
      const next = frame;
      now += 16;
      next?.(now);
      const point = stage.toMap(500, 250);
      expect(point.x).toBeCloseTo(before.x, 3);
      expect(point.y).toBeCloseTo(before.y, 3);
    }
    settle();
    expect(stage.zoom).toBeCloseTo(0.5, 3);
  });

  it("lets a thrown territory glide on, and knows at once where it will rest", () => {
    stage.dragLand("pages", 220, 300);
    flick(60);
    const rest = stage.throwLand("pages");
    stage.drop();
    expect(rest?.x).toBeGreaterThan(300);
    expect(stage.placeOf("pages")?.x).toBeLessThan(rest?.x ?? 0);
    settle();
    expect(stage.placeOf("pages")?.x).toBeCloseTo(rest?.x ?? 0, 0);
  });

  it("stays where it was put when it was not thrown", () => {
    stage.dragLand("pages", 220, 300);
    flick(60);
    now += 200;
    const rest = stage.throwLand("pages");
    expect(rest?.x).toBe(stage.placeOf("pages")?.x);
  });

  it("does not glide for somebody who wants less motion", () => {
    stage.setStill(true);
    stage.dragLand("pages", 220, 300);
    flick(60);
    expect(stage.throwLand("pages")?.x).toBe(stage.placeOf("pages")?.x);
  });

  it("can be caught while it glides, and that is not a click", () => {
    expect(stage.hold("pages")).toBe(false);
    stage.dragLand("pages", 220, 300);
    flick(60);
    stage.throwLand("pages");
    expect(stage.hold("pages")).toBe(true);
    expect(stage.hold("pages")).toBe(false);
  });

  it("gives back what the user saw, after it has shown something itself", () => {
    stage.zoomAt(0, 0, 0.5);
    settle();
    const before = stage.toMap(100, 100);
    stage.show({ x: 0, y: 0, z: 1 }, true);
    settle();
    expect(stage.toMap(100, 100)).toEqual({ x: 100, y: 100 });
    // Next to an open territory, nothing can be moved away.
    stage.pan(50, 50);
    stage.zoomAt(0, 0, 2);
    settle();
    expect(stage.toMap(100, 100)).toEqual({ x: 100, y: 100 });
    stage.giveBack();
    settle();
    expect(stage.toMap(100, 100).x).toBeCloseTo(before.x, 1);
  });
});
