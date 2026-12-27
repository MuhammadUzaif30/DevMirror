import { describe, expect, it } from "vitest";
import { startOf } from "./flow-start";
import { buildMap, sitesOf } from "./model";
import { namesOf } from "./naming";
import { inOrder } from "./order";
import { sampleSource } from "./sample";
import type { ProjectData } from "./source";

const back = <T>(list: readonly T[]) => [...list].reverse();

/** The same project, with every list the other way round. */
function turned(data: ProjectData): ProjectData {
  const { overview } = data;
  return {
    ...data,
    flows: back(data.flows),
    overview: {
      ...overview,
      apps: back(overview.apps),
      pages: back(overview.pages).map((page) => ({ ...page, flowIds: back(page.flowIds) })),
      shared: back(overview.shared),
      routes: back(overview.routes),
      flows: back(overview.flows),
      models: back(overview.models),
      roles: back(overview.roles),
    },
  };
}

// The contract promises no order, and the API sends another one than the samples have.
describe.each(["medislot", "thumbify"])("%s in another order", (key) => {
  const arranged = (data: ProjectData): ProjectData => {
    const overview = inOrder(data.overview);
    return {
      ...data,
      overview,
      flows: overview.flows.flatMap(({ id }) => data.flows.filter((flow) => flow.id === id)),
    };
  };
  const load = async () => {
    const data = (await sampleSource(key)?.load()) as ProjectData;
    const bare = { ...data, purposes: [], pages: [], actions: [], routes: [], steps: [] };
    return [arranged(bare), arranged(turned(bare))] as const;
  };
  const names = (data: ProjectData, site: string | undefined) =>
    [...buildMap(data, site).items.values()].map(({ land, name }) => `${land} ${name}`).sort();

  it("is the same project again", async () => {
    const [one, other] = await load();
    expect(other).toEqual(one);
  });

  it("keeps everything, and has the front page first", async () => {
    const before = ((await sampleSource(key)?.load()) as ProjectData).overview;
    const after = inOrder(before);
    const ids = (list: readonly { id: string }[]) => list.map(({ id }) => id).sort();
    for (const list of ["apps", "pages", "shared", "routes", "flows", "models"] as const) {
      expect(ids(after[list])).toEqual(ids(before[list]));
    }
    expect(after.roles).toHaveLength(before.roles.length);
    expect(after.pages[0]?.path).toBe("/");
  });

  it("has the same website first, with the same map", async () => {
    const [one, other] = await load();
    const sites = sitesOf(one.overview).map(({ id }) => id);
    expect(sitesOf(other.overview).map(({ id }) => id)).toEqual(sites);
    for (const site of sites) expect(names(other, site)).toEqual(names(one, site));
  });

  it("begins the list of actions in the same way", async () => {
    const [one, other] = await load();
    const list = (data: ProjectData) =>
      [...startOf(data)].map(([site, groups]) => [
        site,
        groups.map(({ name, entries }) => [name, entries.map(({ label, page }) => [label, page])]),
      ]);
    const byId = (data: ProjectData) => new Map(list(data).map(([a, b]) => [a, b]));
    expect(byId(other)).toEqual(byId(one));
  });

  it("calls everything the same", async () => {
    const [one, other] = await load();
    const all = (data: ProjectData) => {
      const { page, route } = namesOf(data);
      return one.overview.pages
        .map(({ id }) => page(id))
        .concat(one.overview.routes.map(({ id }) => route(id)));
    };
    expect(all(other)).toEqual(all(one));
  });
});
