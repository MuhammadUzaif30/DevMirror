import { describe, expect, it } from "vitest";
import { damageFrom, damageOf } from "./breaking";
import { HEAD, type Box, makeRoom } from "./layout";
import { importantOf } from "./labels";
import { type Item, type ProjectMap, buildMap, flowsOf, focusOn, followPaths } from "./model";
import {
  change,
  itemWho,
  personalOf,
  record,
  redo,
  startHistory,
  toPersonal,
  undo,
} from "./personal";
import { sampleSource } from "./sample";
import type { ProjectSource } from "./source";

async function sample(name: string, site?: string) {
  const source = sampleSource(name) as ProjectSource;
  const data = await source.load();
  return { source, data, map: buildMap(data, site) };
}
const names = ({ byLand }: ProjectMap, land: Parameters<typeof byLand.get>[0]) =>
  (byLand.get(land) ?? []).map(({ name }) => name);
const get = ({ items }: ProjectMap, key: string) => items.get(key) as Item;

describe("the map of a project", () => {
  it("has every page, route and model once, in its territory", async () => {
    const { data, map } = await sample("thumbify");
    expect(map.byLand.get("api")).toHaveLength(data.overview.routes.length);
    expect(names(map, "models").sort()).toEqual(["Thumbnail", "User"]);
    expect(names(map, "services").sort()).toEqual(["session.ts", "usage.ts"]);
    expect(map.others).toHaveLength(39);
    expect(map.tests).toHaveLength(0);
  });

  it("shows one page behind many URLs as one shape, with all of them", async () => {
    const { data, map } = await sample("thumbify");
    const info = [...map.items.values()].filter(({ code }) => code === "InfoPage");
    expect(info).toHaveLength(1);
    expect(info[0]?.addresses.map(({ path }) => path)).toEqual(
      data.overview.pages.filter(({ name }) => name === "InfoPage").map(({ path }) => path),
    );
  });

  it("shows the pages of one website at a time, and always the whole server", async () => {
    const first = await sample("medislot");
    const other = first.map.sites.find(({ id }) => id !== first.map.site);
    const second = await sample("medislot", other?.id);
    expect(first.map.sites).toHaveLength(2);
    expect(names(first.map, "pages")).toContain("One doctor");
    expect(names(second.map, "pages")).toContain("Add a doctor");
    expect(names(second.map, "pages")).not.toContain("One doctor");
    expect(names(second.map, "api")).toEqual(names(first.map, "api"));
  });

  it("names the websites after who uses them, where the project says so", async () => {
    const { map } = await sample("medislot");
    expect([...map.siteNames.values()]).toEqual(["Patient website", "Admin website"]);
  });

  it("tells files with the same name apart, in all territories", async () => {
    const { map } = await sample("medislot");
    const all = [...map.items.values()].filter(({ land }) => land !== "pages" && land !== "api");
    const same = all.map(({ name }) => name).filter((name, i, every) => every.indexOf(name) !== i);
    expect(same).toEqual([]);
    expect(all.map(({ name }) => name)).toEqual(
      expect.arrayContaining(["auth.js (check)", "auth.js (service)", "payments.js (controller)"]),
    );
  });

  it("tells shapes with the same name apart", async () => {
    const { map } = await sample("medislot");
    expect(names(map, "api")).toEqual(
      expect.arrayContaining([
        "Cancel an appointment (as admin)",
        "Cancel an appointment (as doctor)",
        "Cancel an appointment (as patient)",
      ]),
    );
    expect(new Set(names(map, "api")).size).toBe(names(map, "api").length);
  });

  it("connects a service with what calls it and with what it saves, from the traced steps", async () => {
    const { map } = await sample("thumbify");
    const usage = "services:server/services/usage.ts";
    const users = map.links.filter(({ to }) => to === usage).map(({ from }) => from);
    const used = map.links.filter(({ from }) => from === usage).map(({ to }) => to);
    expect(users.sort()).toEqual([
      "controllers:server/controllers/ThumbnailController.ts",
      "controllers:server/controllers/UserController.ts",
    ]);
    expect(used.sort()).toEqual(["models:Thumbnail", "models:User"]);
  });

  it("has the checks in the order in which they run, between the route and the controller", async () => {
    for (const name of ["thumbify", "medislot"]) {
      const { data, map } = await sample(name);
      expect(map.byLand.get("checks")?.length).toBeGreaterThan(0);
      let withChecks = 0;
      let without = 0;
      let compared = 0;
      for (const route of data.overview.routes) {
        const own = [...map.paths].filter(
          ([, path]) => path[0] === `api:${route.method} ${route.path}`,
        );
        expect(own.length, route.path).toBeGreaterThan(0);
        // One file can check twice: that is one shape, twice in the way.
        const traced = route.checks.flatMap(({ place }) =>
          place && map.items.has(`checks:${place.path}`) ? [`checks:${place.path}`] : [],
        );
        for (const [, path] of own) {
          const last = path.at(-1) ?? "";
          const hasController = last.startsWith("controllers:");
          expect(path.slice(1, hasController ? -1 : undefined), route.path).toEqual(traced);
        }
        // The traced steps say the same.
        for (const { steps } of data.flows
          .flatMap(({ targets }) => targets)
          .filter(({ routeId }) => routeId === route.id)) {
          const ran = steps.flatMap(({ depth, kind, place }) =>
            depth === 0 && kind === "check" && place && map.items.has(`checks:${place.path}`)
              ? [`checks:${place.path}`]
              : [],
          );
          expect(ran, route.path).toEqual(traced);
          compared += 1;
        }
        if (traced.length > 0) withChecks += 1;
        else without += 1;
      }
      expect(withChecks).toBeGreaterThan(0);
      expect(compared).toBeGreaterThan(5);
      if (name === "thumbify") expect(without).toBeGreaterThan(0);
    }
  });

  it("does not send a request through checks that it does not have", async () => {
    const { data, map } = await sample("thumbify");
    const webhook = data.overview.routes.find(({ purpose }) => purpose === "webhook");
    const path =
      [...map.paths.values()].find(
        ([route]) => route === `api:${webhook?.method} ${webhook?.path}`,
      ) ?? [];
    expect(path.map((key) => key.split(":")[0])).toEqual(["api", "controllers"]);
    expect(
      map.links.some(
        ({ from, threads, to }) => from === path[0] && to === path[1] && threads.size > 0,
      ),
    ).toBe(true);
  });

  it("keeps the way of a request together when the checks are hidden", async () => {
    const { map } = await sample("thumbify");
    const isShown = (key: string) => !key.startsWith("checks:");
    const links = followPaths(
      map.links.filter(({ from, to }) => isShown(from) && isShown(to)),
      map.paths,
      isShown,
    );
    for (const path of map.paths.values()) {
      const [from, to] = [path[0], path.find((key) => key.startsWith("controllers:"))];
      if (from === undefined || to === undefined) continue;
      expect(
        links.some((link) => link.from === from && link.to === to && link.threads.size > 0),
      ).toBe(true);
    }
  });

  it("has only parts of the pages in Shared UI", async () => {
    for (const name of ["thumbify", "medislot"]) {
      const { map } = await sample(name);
      const checks = new Set((map.byLand.get("checks") ?? []).map(({ path }) => path));
      for (const { path } of map.byLand.get("shared") ?? []) {
        expect(checks.has(path), path).toBe(false);
        expect(path).toMatch(/^(client|frontend|admin)\//);
      }
    }
  });

  it("names some important dots, always the same ones, never all", async () => {
    for (const name of ["thumbify", "medislot"]) {
      const { data, map } = await sample(name);
      const start = new Set(data.startHere?.files.map(({ path }) => path));
      const ranks = importantOf(map, start);
      const turned = new Map([...map.byLand].map(([land, all]) => [land, [...all].reverse()]));
      const again = importantOf({ byLand: turned, links: [...map.links].reverse() }, start);
      expect([...again].sort()).toEqual([...ranks].sort());
      expect(new Set(ranks.values()).size).toBe(ranks.size);
      for (const [land, items] of map.byLand) {
        const named = items.filter(({ key }) => ranks.has(key));
        if (items.length > 1) expect(named.length, land).toBeLessThanOrEqual(items.length / 2);
        // What takes part in no request is never one of them, except where the app starts.
        for (const item of named) {
          const isStart = start.has(item.path) || item.addresses.some(({ path }) => path === "/");
          expect(flowsOf(item).size > 0 || isStart, item.name).toBe(true);
        }
      }
    }
  });

  it("lights up only what shares a request, with the distance", async () => {
    const { map } = await sample("thumbify");
    const { items } = focusOn(map, "api:POST /api/auth/login");
    expect(items.get("pages:client/src/components/Login.tsx:Login")).toBe(1);
    expect(items.get("models:User")).toBe(2);
    expect(items.has("models:Thumbnail")).toBe(false);
    expect(items.has("api:POST /api/auth/register")).toBe(false);
  });

  it("puts a loose end on its page", async () => {
    const { data, map } = await sample("thumbify");
    const marked = [...map.items.values()].filter(({ looseEnds }) => looseEnds.length > 0);
    expect(marked.map(({ name }) => name)).toEqual(["Contact"]);
    expect(marked[0]?.looseEnds).toEqual(data.looseEnds);
  });

  it("keeps what was cut from a large project", async () => {
    const { map } = await sample("large");
    expect(map.limits.get("pages")).toMatchObject({ shown: 2, total: 240 });
  });
});

describe("what could break", () => {
  it("follows the requests backwards, never to what is only used", async () => {
    const { map } = await sample("thumbify");
    const { items, parts, sentence, unseen } = damageFrom(
      map,
      get(map, "services:server/services/usage.ts"),
      null,
    );
    expect(items.get("controllers:server/controllers/UserController.ts")).toBe(1);
    expect(items.get("api:GET /api/user/usage")).toBe(2);
    expect(items.get("pages:client/src/pages/Billing.tsx:Billing")).toBe(3);
    expect([...items.keys()].filter((key) => key.startsWith("models:"))).toEqual([]);
    expect(sentence).toBe("Could affect 4 pages and 2 flows");
    // Nearest first, each with what it uses.
    expect(parts).toHaveLength(items.size);
    const steps = parts.map(({ id }) => items.get(id) ?? 0);
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
    expect(parts[0]?.reason).toBe("It uses usage.ts directly.");
    expect(parts.at(-1)?.reason).toMatch(/^It uses .+, which could be affected\.$/);
    expect(unseen).toContain("not listed here");
  });

  it("does not break a check that only comes before the broken controller", async () => {
    const { map } = await sample("thumbify");
    const controller = get(map, "controllers:server/controllers/ThumbnailController.ts");
    const broken = damageFrom(map, controller, null);
    expect([...broken.items.keys()].filter((key) => key.startsWith("checks:"))).toEqual([]);
    expect([...broken.items.keys()].some((key) => key.startsWith("api:"))).toBe(true);
    // The other way round: without the check, no request gets through.
    const check = get(map, "checks:server/configs/rateLimits.ts");
    const keys = [...damageFrom(map, check, null).items.keys()];
    expect(keys.some((key) => key.startsWith("api:"))).toBe(true);
    expect(keys.some((key) => key.startsWith("controllers:"))).toBe(false);
  });

  it("says so when nothing uses it", async () => {
    const { map } = await sample("thumbify");
    const login = get(map, "pages:client/src/components/Login.tsx:Login");
    const { flows, items, parts, sentence } = damageFrom(map, login, null);
    expect([items.size, flows.length, parts.length]).toEqual([0, 0, 0]);
    expect(sentence).toBe("Nothing was found that uses it");
  });

  it("takes the answer of the change check where there is one", async () => {
    const { source, map } = await sample("medislot");
    const item = get(map, "services:backend/src/services/appointments.js");
    const answer = await source.changeCheck(item.fileId as string, "closeAppointment");
    expect(await source.changeCheck(item.fileId as string, "bookAppointment")).toBeNull();
    if (!answer) throw new Error("The sample has no answer.");
    const damage = damageOf(map, item, answer);
    expect(damage.sentence).toBe("Could affect 1 page and 2 flows");
    // This one goes to one of two routes, and nobody knows which: it is named, but not counted.
    expect(damage.possible).toHaveLength(1);
    expect(answer.possibleFlows).toHaveLength(1);
    expect(damage.flows.map(({ id }) => id)).toEqual(answer.flows.map(({ flowId }) => flowId));
    expect(damage.flows.every(({ shapes }) => shapes.length > 0)).toBe(true);
    expect(damage.items.get("controllers:backend/src/controllers/admin.js")).toBe(2);
    expect(damage.items.get("pages:frontend/src/pages/Appointments.jsx:Appointments")).toBe(4);
    expect(damage.elsewhere).toEqual(["Admin website"]);
    expect(damage.unaffected).toBe("187 other files and 23 other flows");
    expect(damage.unseen).toBe(answer.untraced.sentence);
    // Every affected file has a line, with the reason of the answer.
    for (const { path, sentence } of answer.affected) {
      const own = damage.parts.filter(({ id }) => id.startsWith(`${path} `));
      expect(
        own.map(({ reason }) => reason),
        path,
      ).toContain(sentence);
    }
    // Two functions are called "cancel": their files tell them apart.
    const names = damage.parts.map(({ name }) => name);
    expect(names).toContain("cancel in admin.js");
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("what a user changes", () => {
  it("is found by path and role, and gone when nothing is left of it", async () => {
    const { map } = await sample("thumbify");
    const who = itemWho(get(map, "models:User"));
    const noted = change(toPersonal([]), who, { note: "People" });
    expect(personalOf(noted, who)).toMatchObject({ note: "People", hidden: false, color: null });
    expect(change(noted, who, { note: "" }).size).toBe(0);
  });

  it("can be undone and redone, until something else is changed", () => {
    const who = { path: "a.js", role: "service" } as const;
    const one = change(new Map(), who, { note: "one" });
    const two = change(one, who, { note: "two" });
    const history = record(record(startHistory(new Map()), one), two);
    expect(undo(history).now).toBe(one);
    expect(redo(undo(history)).now).toBe(two);
    expect(undo(undo(undo(history))).now.size).toBe(0);
    expect(redo(record(undo(history), new Map())).now.size).toBe(0);
  });
});

describe("making room", () => {
  const box = (x: number, y: number, w: number, h: number, more = {}): Box => ({
    x,
    y,
    w,
    h,
    ...more,
  });
  const overlaps = (boxes: ReadonlyMap<string, Box>) => {
    const all = [...boxes];
    return all.flatMap(([a, one], i) =>
      all.slice(i + 1).flatMap(([b, two]) => {
        const [ha, hb] = [one.head ?? HEAD, two.head ?? HEAD];
        const x = (one.w + two.w) / 2 - Math.abs(one.x - two.x);
        const y = (one.h + two.h + ha + hb) / 2 - Math.abs(one.y - ha / 2 - (two.y - hb / 2));
        return x > 1 && y > 1 ? [`${a} ${b}`] : [];
      }),
    );
  };

  it("leaves what is held where it is, and moves the others out of the way", () => {
    const boxes = new Map([
      ["held", box(500, 300, 230, 170)],
      ["other", box(600, 320, 230, 170)],
    ]);
    const placed = makeRoom(boxes, "held");
    expect(placed.get("held")).toMatchObject({ x: 500, y: 300 });
    expect(overlaps(placed)).toEqual([]);
  });

  it("finds a place for everything after a drop into a crowd", () => {
    const boxes = new Map([
      ["pages", box(117, 282, 236, 240)],
      ["api", box(404, 312, 230, 310)],
      ["controllers", box(692, 240, 236, 180)],
      ["services", box(556, 505, 230, 170)],
      ["models", box(1266, 287, 236, 170)],
      ["shared", box(731, 594, 550, 78, { head: 0, side: 150 })],
    ]);
    expect(overlaps(boxes)).not.toEqual([]);
    expect(overlaps(makeRoom(boxes, "services"))).toEqual([]);
  });
});
