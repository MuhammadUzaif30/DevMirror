import { describe, expect, it } from "vitest";
import { explain } from "./explain";
import { type Item, buildMap } from "./model";
import { sampleSource } from "./sample";
import type { ProjectSource } from "./source";
import { tourOf } from "./tour";

async function sample(name: string, website?: string) {
  const data = await (sampleSource(name) as ProjectSource).load();
  const first = buildMap(data);
  const other = first.sites.find(({ id }) => first.siteNames.get(id) === website)?.id;
  return { data, map: other === undefined ? first : buildMap(data, other) };
}
const ADMIN = "Admin website";

describe("the explanation of a shape", () => {
  it("has a purpose and facts for everything in both samples, and never a bare count", async () => {
    for (const { data, map } of [
      await sample("thumbify"),
      await sample("medislot"),
      await sample("medislot", ADMIN),
    ]) {
      for (const item of map.items.values()) {
        expect(item.purpose?.text, item.key).toBeTruthy();
        const groups = explain(data, map, item);
        expect(groups.length, item.key).toBeGreaterThan(0);
        for (const { facts, title } of groups) {
          expect(facts.length, `${item.key} ${title}`).toBeGreaterThan(0);
          for (const { text } of facts) expect(text).not.toMatch(/\d+ (requests|routes)/);
        }
      }
    }
  });

  it("names every function of a controller, with the route it answers", async () => {
    const { data, map } = await sample("medislot");
    const admin = map.items.get("controllers:backend/src/controllers/admin.js") as Item;
    const facts = explain(data, map, admin).find(
      ({ title }) => title === "What each function does",
    )?.facts;
    expect(facts?.map(({ name }) => name)).toEqual(
      expect.arrayContaining([
        "login",
        "addDoctor",
        "listDoctors",
        "setAvailability",
        "listAppointments",
        "cancel",
        "dashboard",
      ]),
    );
    expect(facts?.every(({ text }) => text !== "")).toBe(true);
  });

  it("says what a model stores, and who changes and reads it", async () => {
    const { data, map } = await sample("medislot");
    const groups = explain(data, map, map.items.get("models:Doctor") as Item);
    const of = (title: string) => groups.find((group) => group.title === title)?.facts ?? [];
    expect(of("What is stored")[0]?.text.split("\n")).toContain("speciality");
    expect(of("Who changes it").map(({ name }) => name)).toContain("admin.js");
    expect(of("Who reads it").map(({ name }) => name)).toContain("doctors.js");
  });

  it("does not say what one button does if another one of the page does something else", async () => {
    const textOf = async (isAlike: boolean) => {
      const { data: shared, map } = await sample("medislot");
      const data = structuredClone(shared);
      const about = { fields: [], sentence: "", place: null, certain: true };
      for (const { starts, targets } of data.flows) {
        const second = { ...starts[0]!, id: "second" };
        starts.push(second);
        for (const target of targets) {
          for (const { screen } of target.endings) {
            screen.effects = [
              { ...about, kind: "message", text: "Only here" },
            ] as unknown as typeof screen.effects;
          }
          const screens = target.endings.map(({ screen }) => ({ ...screen, effects: [] }));
          target.otherScreens = isAlike ? [] : [{ startIds: ["second"], screens }];
        }
      }
      const pages = [...map.items.values()].filter(({ land }) => land === "pages");
      return JSON.stringify(pages.map((item) => explain(data, map, item)));
    };
    expect(await textOf(true)).toContain("The user sees “Only here”");
    expect(await textOf(false)).not.toContain("Only here");
  });

  it('says "could" for a message, a page or fresh data that only comes sometimes', async () => {
    const textsOf = async (certain: boolean) => {
      const { data, map } = await sample("medislot");
      const about = { text: null, fields: [], sentence: "", place: null, certain };
      for (const { targets } of data.flows)
        for (const { endings } of targets)
          for (const { screen } of endings)
            screen.effects = [
              { ...about, kind: "message", text: "Only here" },
              { ...about, kind: "go_to" },
              { ...about, kind: "reload" },
            ] as unknown as typeof screen.effects;
      return JSON.stringify([...map.items.values()].map((item) => explain(data, map, item)));
    };
    const sure = ["The user sees “Only here”", "Another page opens.", "The page loads fresh data."];
    const open = [
      "The user could see “Only here”",
      "Another page can open.",
      "The page can load fresh data.",
    ];
    for (const [certain, said, unsaid] of [
      [true, sure, open],
      [false, open, sure],
    ] as const) {
      const text = await textsOf(certain);
      for (const one of said) expect(text).toContain(one);
      for (const one of unsaid) expect(text).not.toContain(one);
    }
  });

  it("shows at most three failures at once", async () => {
    const { data, map } = await sample("medislot");
    for (const item of map.byLand.get("pages") ?? []) {
      const wrong = explain(data, map, item).find(({ title }) => title === "What can go wrong");
      expect(wrong?.facts.length ?? 0, item.name).toBeLessThanOrEqual(3);
    }
  });
});

describe("the tour", () => {
  it("has five stops in the selected website, each with a text and something to show", async () => {
    for (const [name, site, folder] of [
      ["thumbify", undefined, "client/"],
      ["medislot", undefined, "frontend/"],
      ["medislot", ADMIN, "admin/"],
    ] as const) {
      const { data, map } = await sample(name, site);
      const { stops, next } = tourOf(data, map);
      expect(stops).toHaveLength(5);
      expect(stops[0]?.path.startsWith(folder)).toBe(true);
      expect(stops[1]?.path.startsWith(folder)).toBe(true);
      for (const { item, lit, text, why } of stops) {
        expect(text).not.toBe("");
        expect(why).not.toBe("");
        expect(lit.items.size).toBeGreaterThan(0);
        if (item) expect(map.items.get(item.key)).toBe(item);
      }
      expect(next && map.items.has(next.item.key)).toBe(true);
    }
  });

  it("ends at a possible loose end, if there is one", async () => {
    const { data, map } = await sample("thumbify");
    expect(tourOf(data, map).next?.item.name).toBe("Contact");
  });

  it("has only the stops that a project has", async () => {
    const { data, map } = await sample("java");
    expect(tourOf(data, map).stops.length).toBeLessThan(5);
  });
});
