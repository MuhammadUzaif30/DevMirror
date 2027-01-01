// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { damageFrom } from "./breaking";
import { explain } from "./explain";
import { Preview } from "./FlowStart";
import { type Entry, startOf } from "./flow-start";
import { type Item, buildMap } from "./model";
import { sampleSource } from "./sample";
import type { ProjectData, ProjectSource } from "./source";
import { seenFrom } from "./use-flow";

/** What is only possible is never shown like a fact: marked, or left out. */

/** The same project, but nobody knows for sure whether this route answers the request. */
function inDoubt(data: ProjectData, flowId: string): ProjectData {
  const { overview } = data;
  return {
    ...data,
    overview: {
      ...overview,
      flows: overview.flows.map((flow) =>
        flow.id === flowId ? { ...flow, routeIds: [], possibleRouteIds: flow.routeIds } : flow,
      ),
      routes: overview.routes.map((route) =>
        route.flowIds.includes(flowId)
          ? {
              ...route,
              flowIds: route.flowIds.filter((id) => id !== flowId),
              possibleFlowIds: [flowId],
            }
          : route,
      ),
    },
    flows: data.flows.map((flow) =>
      flow.id === flowId
        ? { ...flow, targets: flow.targets.map((one) => ({ ...one, certainty: "possible" })) }
        : flow,
    ),
  };
}

let sure: ProjectData;
let unsure: ProjectData;
let flowId: string;
const ROUTE = "api:GET /api/user/thumbnails";
const PAGE = "pages:client/src/pages/MyGeneration.tsx:MyGeneration";

const get = (data: ProjectData, key: string) => {
  const map = buildMap(data);
  const item = map.items.get(key) as Item;
  return { map, item, groups: explain(data, map, item) };
};
const entryOf = (data: ProjectData) =>
  [...startOf(data).values()]
    .flatMap((groups) => groups.flatMap(({ entries }) => entries))
    .find(({ flow }) => flow.id === flowId) as Entry;

afterEach(cleanup);

beforeAll(async () => {
  sure = await (sampleSource("thumbify") as ProjectSource).load();
  flowId = sure.overview.flows.find(({ paths }) => paths[0] === "/api/user/thumbnails")?.id ?? "";
  unsure = inDoubt(sure, flowId);
});

describe("a route that only possibly answers", () => {
  it("is marked where the page lists its requests, and comes last", () => {
    const opening = (data: ProjectData) =>
      get(data, PAGE).groups.find(({ title }) => title === "When it opens")?.facts ?? [];
    expect(opening(sure).filter(({ isPossible }) => isPossible)).toEqual([]);
    expect(opening(sure).length).toBeGreaterThan(1);
    const facts = opening(unsure);
    expect(facts.map(({ isPossible = false }) => isPossible)).toEqual([
      ...facts.slice(1).map(() => false),
      true,
    ]);
    expect(facts.at(-1)?.more).toContain("It is not certain that this route answers.");
    // What the user sees then is not known either.
    expect(facts.at(-1)?.more).not.toContain("The user sees");
  });

  it("is no line on the map, and the route says why", () => {
    const before = get(sure, ROUTE);
    const after = get(unsure, ROUTE);
    const lines = ({ map }: typeof before) =>
      map.links.filter(({ from, to }) => from === PAGE && to === ROUTE);
    expect(lines(before)).toHaveLength(1);
    expect(lines(after)).toHaveLength(0);
    expect(after.item.sentence).toContain("A page possibly calls it");
  });

  it("is in no number of what could break, but is named there", () => {
    const controller = "controllers:server/controllers/UserController.ts";
    const damage = (data: ProjectData) => {
      const { map, item } = get(data, controller);
      return damageFrom(map, item, null, data.overview.flows);
    };
    const [before, after] = [damage(sure), damage(unsure)];
    const ids = (all: readonly { id: string }[]) => all.map(({ id }) => id);
    expect(ids(before.flows)).toContain(flowId);
    expect(ids(before.possible)).toEqual([]);
    expect(ids(after.flows)).not.toContain(flowId);
    expect(ids(after.possible)).toEqual([flowId]);
    expect(after.flows).toHaveLength(before.flows.length - 1);
    expect(after.sentence).not.toBe(before.sentence);
  });

  it("has no picture of its way, and the preview says that it is not certain", () => {
    const show = (data: ProjectData) =>
      render(<Preview data={data} entry={entryOf(data)} isWide onOpen={() => {}} />);
    const words = "It is not certain that the request arrives at this address.";
    const first = show(sure);
    expect(screen.getByRole("list", { name: "The way it takes" })).toBeTruthy();
    expect(screen.queryByText(words)).toBeNull();
    first.unmount();
    show(unsure);
    expect(screen.queryByRole("list", { name: "The way it takes" })).toBeNull();
    expect(screen.getByText(words)).toBeTruthy();
  });
});

describe("a request that two pages start", () => {
  it("says nothing about the screen of the second one: only the first was followed", () => {
    const flow = sure.flows.find(
      ({ starts, targets }) =>
        targets.length === 1 && starts.some(({ pageId }) => pageId !== starts[0]?.pageId),
    )!;
    const [first] = flow.starts;
    const other = flow.starts.find(({ pageId }) => pageId !== first?.pageId)!;
    const [target] = flow.targets;
    expect(seenFrom(flow, first!, target!)).toBe(target);
    const said = seenFrom(flow, other, target!).endings.map(({ screen }) => screen);
    expect(said.length).toBe(target!.endings.length);
    for (const { effects, gap } of said) {
      expect(effects).toEqual([]);
      expect(gap?.sentence).toContain("did not follow");
    }
  });
});

describe("a request that leaves only in some cases", () => {
  const sometimes = (data: ProjectData): ProjectData => ({
    ...data,
    flows: data.flows.map((flow) =>
      flow.id === flowId
        ? { ...flow, starts: flow.starts.map((start) => ({ ...start, sometimes: true })) }
        : flow,
    ),
  });

  it("says so where the page opens", () => {
    const facts = (data: ProjectData) =>
      get(data, PAGE).groups.find(({ title }) => title === "When it opens")?.facts ?? [];
    const said = (data: ProjectData) =>
      facts(data).filter(({ more }) => more?.startsWith("Only in some cases."));
    expect(said(sure)).toHaveLength(0);
    expect(said(sometimes(sure))).toHaveLength(1);
  });

  it("says so as well if a click sends the same request", () => {
    const clicked = (data: ProjectData): ProjectData => ({
      ...data,
      flows: data.flows.map((flow) =>
        flow.id === flowId
          ? {
              ...flow,
              starts: flow.starts.flatMap((start) => [
                start,
                { ...start, id: `${start.id}-click`, trigger: "click" as const },
              ]),
            }
          : flow,
      ),
    });
    const said = (data: ProjectData) =>
      get(data, PAGE)
        .groups.flatMap(({ facts }) => facts)
        .flatMap(
          ({ more }) => more?.match(/^(Also|In some cases also) when the page opens\./)?.[0] ?? [],
        );
    expect(said(clicked(sure))).toEqual(["Also when the page opens."]);
    expect(said(clicked(sometimes(sure)))).toEqual(["In some cases also when the page opens."]);
  });
});
