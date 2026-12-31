import { describe, expect, it } from "vitest";
import { type Area, type NameInput, placeNames, placeSome, touches } from "./names";

const WINDOW: Area = { x: 400, y: 300, w: 800, h: 600 };
const name = (key: string, x: number, y: number, w = 80): NameInput => ({
  key,
  x,
  y,
  r: 7,
  w,
  h: 17,
});

/** Texts that cover each other, a dot of another one, or something of the page. */
function covered(
  names: readonly NameInput[],
  placed: ReadonlyMap<string, Area>,
  blocked: readonly Area[],
) {
  const all = [...placed];
  return all.flatMap(([key, area], i) => [
    ...all.slice(i + 1).flatMap(([other, two]) => (touches(area, two) ? [`${key} ${other}`] : [])),
    ...names.flatMap((dot) =>
      dot.key !== key && touches(area, { ...dot, w: 2 * dot.r, h: 2 * dot.r })
        ? [`${key} on ${dot.key}`]
        : [],
    ),
    ...blocked.flatMap((one) => (touches(area, one) ? [`${key} on the page`] : [])),
  ]);
}

describe("the names of dots that light up", () => {
  it("are below their dots where there is room", () => {
    const placed = placeNames([name("a", 200, 200), name("b", 500, 300)], [], [], WINDOW);
    expect(placed?.get("a")).toMatchObject({ x: 200, isFar: false });
    expect(placed?.get("a")?.y).toBeGreaterThan(200);
  });

  it("never cover each other, another dot or a title, also in a crowd", () => {
    const names = Array.from({ length: 14 }, (_, i) =>
      name(`dot${i}`, 330 + (i % 4) * 45, 230 + Math.floor(i / 4) * 40, 60 + (i % 3) * 25),
    );
    const blocked = [{ x: 400, y: 180, w: 160, h: 40 }];
    const placed = placeNames(names, blocked, [], WINDOW);
    expect(placed?.size).toBe(14);
    expect(covered(names, placed ?? new Map(), blocked)).toEqual([]);
  });

  it("stay in the window", () => {
    const names = [name("a", 8, 300), name("b", 792, 300), name("c", 400, 592)];
    for (const area of placeNames(names, [], [], WINDOW)?.values() ?? []) {
      expect(area.x - area.w / 2).toBeGreaterThanOrEqual(0);
      expect(area.x + area.w / 2).toBeLessThanOrEqual(800);
      expect(area.y + area.h / 2).toBeLessThanOrEqual(600);
    }
  });

  it("are all shown or none: some without the others would only raise questions", () => {
    const small = { x: 400, y: 300, w: 120, h: 60 };
    const names = Array.from({ length: 8 }, (_, i) => name(`dot${i}`, 360 + i * 10, 300));
    expect(placeNames(names, [], [], small)).toBeUndefined();
  });

  it("stay on their side while a dot moves a little", () => {
    const wall = { x: 200, y: 222, w: 90, h: 20 };
    const first = placeNames([name("a", 200, 200)], [wall], [], WINDOW);
    const spot = first?.get("a")?.spot;
    expect(spot).not.toBe(0);
    // The better place is free again, but the name does not jump there.
    const second = placeNames([name("a", 202, 200)], [], [], WINDOW, first);
    expect(second?.get("a")?.spot).toBe(spot);
  });
});

describe("the names that are always there", () => {
  const home: Area = { x: 200, y: 200, w: 300, h: 300 };
  const some = (n: number, land = "a") =>
    Array.from({ length: n }, (_, i) => ({
      ...name(`${land}${i}`, 90 + (i % 5) * 55, 90 + Math.floor(i / 5) * 60),
      land,
      home,
    }));
  const dots = (names: ReturnType<typeof some>) =>
    names.map(({ key, r, x, y }) => ({ key, x, y, w: 2 * r, h: 2 * r }));

  it("leave out what has no good place, and never cover each other or a dot", () => {
    const names = some(25);
    const placed = placeSome(names, [], dots(names), WINDOW, { land: 25, all: 25 });
    expect(placed.size).toBeGreaterThan(0);
    expect(placed.size).toBeLessThan(25);
    expect(covered(names, placed, [])).toEqual([]);
  });

  it("are clearly nearer to their own dot than to any other", () => {
    // Below the first dot there is room, but the second one stands right under that place.
    const names = [{ ...name("own", 200, 200), land: "a", home }];
    const other = { key: "other", x: 200, y: 236, w: 10, h: 10 };
    const placed = placeSome(names, [], [...dots(names), other], WINDOW, { land: 1, all: 1 });
    const own = placed.get("own");
    expect(own).toBeDefined();
    expect(own?.y).toBeLessThan(210);
  });

  it("stay in their territory, and are no more than wanted", () => {
    const names = some(25);
    const placed = placeSome(names, [], dots(names), WINDOW, { land: 2, all: 16 });
    expect(placed.size).toBe(2);
    for (const { x, y, w, h } of placed.values()) {
      expect(x - w / 2).toBeGreaterThanOrEqual(home.x - home.w / 2);
      expect(x + w / 2).toBeLessThanOrEqual(home.x + home.w / 2);
      expect(y - h / 2).toBeGreaterThanOrEqual(home.y - home.h / 2);
      expect(y + h / 2).toBeLessThanOrEqual(home.y + home.h / 2);
    }
  });
});
