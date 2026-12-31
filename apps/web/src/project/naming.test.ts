import { describe, expect, it } from "vitest";
import { startOf } from "./flow-start";
import { damageFrom } from "./breaking";
import { shortOf } from "./explain";
import { buildMap } from "./model";
import { namesOf } from "./naming";
import { sampleSource } from "./sample";
import type { ProjectData, ProjectSource } from "./source";

const load = (name: string) => (sampleSource(name) as ProjectSource).load();
const without = (data: ProjectData): ProjectData => ({
  ...data,
  purposes: [],
  pages: [],
  actions: [],
  routes: [],
  steps: [],
});
const entriesOf = (data: ProjectData) =>
  [...startOf(data).values()].flatMap((all) => all.flatMap(({ entries }) => entries));

describe("one name everywhere", () => {
  it.each(["medislot", "thumbify"])(
    "is the same on the map and in the Request flow: %s",
    async (project) => {
      for (const data of [await load(project), without(await load(project))]) {
        const names = namesOf(data);
        for (const { flow, start, label } of entriesOf(data)) {
          expect(label).toBe(names.action(flow.id, start.id));
        }
        const map = buildMap(data);
        const pages = new Set(data.overview.pages.map(({ id }) => names.page(id)));
        for (const { land, name } of map.items.values()) {
          // Two with the same name say in brackets which one is meant.
          if (land === "pages") expect(pages).toContain(name.replace(/ \([^()]+\)$/, ""));
        }
      }
    },
  );

  it("is a readable one, also where nobody has written any", async () => {
    const data = without(await load("medislot"));
    const all = [
      ...data.overview.pages.map(({ id }) => namesOf(data).page(id)),
      ...entriesOf(data).map(({ label }) => label),
    ];
    for (const name of all) {
      expect(name).not.toMatch(/[a-z][A-Z]|Page$|\(\w+s\)$|^Landing$|_/);
      expect(name).toMatch(/^[A-Z]/);
    }
    expect(all).not.toContain("Update me (users)");
  });
});

describe("what a list says about each item", () => {
  it.each(["medislot", "thumbify"])("is not the same on every line: %s", async (project) => {
    for (const data of [await load(project), without(await load(project))]) {
      const map = buildMap(data);
      for (const land of ["checks", "controllers", "services"] as const) {
        const items = [...map.items.values()].filter((one) => one.land === land);
        const said = items.map((item) => shortOf(data, map, item));
        expect(said.join(" ")).not.toContain("Runs before the controller");
        expect(new Set(said).size).toBeGreaterThan(items.length / 2);
      }
    }
  });
});

describe("the parts that could be affected", () => {
  it("say in brackets which of two is meant", async () => {
    const data = await load("medislot");
    const map = buildMap(data);
    const check = [...map.items.values()].find(({ name }) => name === "validate.js");
    if (!check) throw new Error("The sample has changed.");
    const names = damageFrom(map, check, null).parts.map(({ name }) => name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain("Create an account (API)");
  });
});
