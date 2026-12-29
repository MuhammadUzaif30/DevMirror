// @vitest-environment jsdom

import { cleanup, configure, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FlowGap, ProjectApp } from "@devmirror/shared";
import { damageFrom } from "./breaking";
import { closedBy, closedOf } from "./closed";
import { explain } from "./explain";
import { SIMPLE, layoutOf } from "./flow-layout";
import { noteAt, placeWords, textsOf } from "./flow-text";
import { type View, journeyOf } from "./journey";
import { type Frame, homes, widthFor } from "./layout";
import { type Item, LANDS, type LandKey, buildMap } from "./model";
import ProjectPage from "./ProjectPage";
import { sampleSource } from "./sample";
import type { ProjectData, ProjectSource } from "./source";
import { tourOf } from "./tour";
import { wayOf } from "./way";

configure({ asyncUtilTimeout: 5_000 });
vi.setConfig({ testTimeout: 20_000 });

const load = (name: string) => (sampleSource(name) as ProjectSource).load();
const [java, medislot] = await Promise.all([load("java"), load("medislot")]);

type Overview = ProjectData["overview"];
const like = (data: ProjectData, overview: Partial<Overview>, own: Partial<ProjectData> = {}) => ({
  ...data,
  ...own,
  overview: { ...data.overview, ...overview },
});

/** The same pages, with a gap of another kind at the end of every request. */
function endingAt(gap: Pick<FlowGap, "code" | "sentence">, apps: ProjectApp[]): ProjectData {
  const reason = { ...gap, place: null };
  return like(
    java,
    {
      apps,
      reasons: [reason],
      flows: java.overview.flows.map((flow) => ({ ...flow, gap: reason })),
    },
    {
      flows: java.flows.map((flow) => ({
        ...flow,
        targets: flow.targets.map((target) => ({ ...target, gap: target.gap && reason })),
        request: { ...flow.request, gap: flow.request.gap && reason },
      })),
    },
  );
}
const website = java.overview.apps.filter(({ kind }) => kind === "frontend");
const backend = java.overview.apps.filter(({ kind }) => kind === "backend");
const silent = (data: ProjectData) =>
  like(
    data,
    { flows: [], pages: data.overview.pages.map((page) => ({ ...page, flowIds: [] })) },
    { flows: [] },
  );

const nest = endingAt(
  {
    code: "unsupported_backend",
    sentence: "NestJS backend, not supported yet. The trace stops at the server.",
  },
  [...backend.map((app) => ({ ...app, folder: "", technologies: ["NestJS"] })), ...website],
);
const elsewhere = endingAt(
  {
    code: "no_backend",
    sentence: "This repository has no server that could answer, so the trace stops here.",
  },
  website,
);
const serverOnly = like(
  medislot,
  {
    apps: medislot.overview.apps.filter(({ kind }) => kind === "backend"),
    pages: [],
    shared: [],
    flows: [],
    routes: medislot.overview.routes.map((route) => ({ ...route, flowIds: [] })),
  },
  { flows: [], startHere: null, looseEnds: [] },
);

const shown = (data: ProjectData) => {
  const { byLand } = buildMap(data);
  return LANDS.filter((land) => (byLand.get(land)?.length ?? 0) > 0);
};
const itemOf = (data: ProjectData, land: LandKey) => {
  const map = buildMap(data);
  const item = map.byLand.get(land)?.[0];
  if (!item) throw new Error(`nothing in ${land}`);
  return { map, item };
};
const said = (data: ProjectData, map: ReturnType<typeof buildMap>, item: Item) =>
  explain(data, map, item).flatMap(({ facts, title }) => [title, ...facts.map(({ text }) => text)]);

describe("a server that nobody can look into", () => {
  it("has its name and its reason from the data", () => {
    expect(closedOf(java.overview)).toEqual({
      name: "Java server",
      why: "DevMirror can't read Java yet",
      isHere: true,
      about: "in the folder backend, made with Java and Spring Boot",
    });
    expect(closedOf(nest.overview)).toMatchObject({
      name: "NestJS server",
      why: "DevMirror can't read NestJS yet",
      about: "made with NestJS",
    });
    expect(closedOf(elsewhere.overview)).toMatchObject({
      name: "Server",
      why: "Not in this repository",
      isHere: false,
    });
  });

  it("still has a name if the reason says it in other words", () => {
    expect(closedBy({ code: "unsupported_backend", sentence: "It stops here." })).toMatchObject({
      name: "Server",
      why: "DevMirror can't read this server yet",
    });
    expect(closedBy({ code: "path_unknown", sentence: "The address is not known." })).toBeNull();
  });

  it("is only there if it is missing: not beside routes, and not if nobody asks", () => {
    expect(closedOf(medislot.overview)).toBeNull();
    expect(closedOf(serverOnly.overview)).toBeNull();
    expect(closedOf(silent(elsewhere).overview)).toBeNull();
    // This one is in the repository, so it is shown.
    expect(closedOf(silent(java).overview)?.name).toBe("Java server");
  });
});

describe("the map of a project that is only partly readable", () => {
  it("has no territory without anything in it", () => {
    expect(shown(java)).toEqual(["pages", "api", "server"]);
    expect(shown(nest)).toEqual(["pages", "api", "server"]);
    expect(shown(elsewhere)).toEqual(["pages", "api", "server"]);
    expect(shown(silent(java))).toEqual(["pages", "server"]);
    expect(shown(silent(elsewhere))).toEqual(["pages"]);
    expect(shown(serverOnly)).toEqual(["api", "checks", "controllers", "services", "models"]);
  });

  it("shows what the pages ask for, and where all of it ends", () => {
    const map = buildMap(java);
    const [page, asked, server] = (["pages", "api", "server"] as const).map(
      (land) => map.byLand.get(land)?.[0],
    );
    expect(map.texts.api.meaning).toBe("What the pages ask for");
    expect(asked?.name).toBe("Log in");
    // The page is lit: its request goes through all three.
    for (const thread of page?.threads ?? []) {
      expect(asked?.threads.has(thread)).toBe(true);
      expect(server?.threads.has(thread)).toBe(true);
    }
    expect(page?.threads.size).toBeGreaterThan(0);
  });

  it("says where the knowledge ends, on the page, the address and the server", () => {
    for (const land of ["pages", "api", "server"] as const) {
      const { item, map } = itemOf(java, land);
      const texts = said(java, map, item);
      expect(texts, land).toContain("Where the knowledge ends");
      expect(texts.join(" "), land).toContain("DevMirror can't read Java yet");
    }
    const { item, map } = itemOf(elsewhere, "server");
    expect(said(elsewhere, map, item).join(" ")).toContain("Its code is somewhere else.");
  });

  it("explains the way of a request with the territories that exist", () => {
    expect(wayOf(buildMap(java))).toBe(
      "a page asks for an address. The Java server answers. DevMirror can't read Java yet, so nothing is shown of what happens inside.",
    );
    expect(wayOf(buildMap(elsewhere))).toContain("not in this repository");
    expect(wayOf(buildMap(silent(elsewhere)))).toBe("");
    expect(wayOf(buildMap(serverOnly))).toMatch(/^it arrives at a route, .* a model keeps/);
    expect(wayOf(buildMap(medislot))).toMatch(/^a page calls a route, /);
  });

  it("ends the tour at the closed server", () => {
    const { stops } = tourOf(java, buildMap(java));
    expect(stops.at(-1)?.item?.land).toBe("server");
  });

  it("says after a break that nothing is known about the inside", () => {
    const { item, map } = itemOf(java, "pages");
    expect(damageFrom(map, item, null).unseen).toContain("the Java server");
    const other = itemOf(medislot, "pages");
    expect(damageFrom(other.map, other.item, null).unseen).not.toContain("DevMirror can't read");
  });
});

describe("the space of the map", () => {
  const frame: Frame = { left: 0, top: 0, right: 1366, bottom: 600 };

  it("gives fewer territories more room, side by side", () => {
    expect(widthFor(frame, 2)).toBeGreaterThanOrEqual(widthFor(frame, 3));
    expect(widthFor(frame, 3)).toBeGreaterThan(widthFor(frame, 6));
    for (const data of [java, silent(java), silent(elsewhere), serverOnly]) {
      const lands = shown(data);
      const size = { w: widthFor(frame, lands.length), h: 300 };
      const boxes = homes(frame, new Map(lands.map((land) => [land, size])));
      const row = lands.map((land) => boxes.get(land)!);
      row.forEach((box, at) => {
        expect(box.x - box.w / 2).toBeGreaterThanOrEqual(frame.left);
        expect(box.x + box.w / 2).toBeLessThanOrEqual(frame.right);
        const next = row[at + 1];
        if (next) expect(box.x + box.w / 2).toBeLessThanOrEqual(next.x - next.w / 2);
      });
    }
  });
});

describe("a request to a closed server", () => {
  const way = (data: ProjectData) => {
    const flow = data.flows[0]!;
    return { flow, start: flow.starts[0]!, target: flow.targets[0]!, ending: null };
  };

  it("arrives there, and stops with the reason", () => {
    for (const view of ["simple", "detailed"] satisfies View[]) {
      const journey = journeyOf(way(java), view);
      const last = journey.visits.at(-1)!;
      const place = journey.places.get(last.place)!;
      expect(last.fate).toBe("gap");
      expect(place).toMatchObject({ area: "server", name: "Java server" });
      expect(placeWords(place, textsOf(java), null, "Login")).toEqual({
        name: "What happens here",
        detail: "is not known",
      });
      const note = noteAt(way(java), journey, journey.visits.length - 1, textsOf(java));
      expect([...note.alarm, ...note.lines].join(" ")).toContain("DevMirror can't read Java yet");
    }
  });

  it("shows no database, because nobody knows whether there is one", () => {
    const keys = (data: ProjectData) =>
      layoutOf(journeyOf(way(data), "simple"), SIMPLE).areas.map(({ key }) => key);
    expect(keys(java)).toEqual(["browser", "server"]);
    expect(keys(medislot)).toEqual(expect.arrayContaining(["browser", "server", "database"]));
  });
});

describe("the page of such a project", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    Element.prototype.scrollBy = () => undefined;
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("min-width"),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  const open = (data: ProjectData) =>
    render(
      <ProjectPage
        source={{ ...(sampleSource("java") as ProjectSource), load: () => Promise.resolve(data) }}
      />,
    );
  const map = () => within(screen.getByRole("group", { name: "Overview" }));

  it("shows the closed server without a number, and no empty territory", async () => {
    open(java);
    await screen.findByRole("region", { name: "Pages" });
    const heads = map()
      .getAllByRole("region")
      .filter((one) => one.getAttribute("aria-label") !== "How to read this")
      .map((one) => within(one).getAllByRole("button")[0]?.textContent);
    expect(heads).toEqual([
      "Pages 1What people see",
      "API 1What the pages ask for",
      "Java serverDevMirror can't read Java yet",
    ]);
  });

  it("opens the closed server at once with what is known about it", async () => {
    open(java);
    const server = within(await screen.findByRole("region", { name: "Java server" }));
    fireEvent.click(server.getByRole("button", { expanded: false }));
    expect(server.getByText("What is known")).toBeTruthy();
    expect(server.getByText(/1 request ends here, from 1 page/)).toBeTruthy();
  });

  it("says it if the pages ask for nothing, also in Request flow", async () => {
    open(silent(elsewhere));
    const why = "These pages send no request that was found, and this repository has no server.";
    expect(await screen.findByText(why)).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Request flow" }));
    const flow = within(await screen.findByRole("region", { name: "Request flow" }));
    expect(flow.getByText(why)).toBeTruthy();
    fireEvent.click(flow.getByRole("button", { name: "See the Overview" }));
    expect(screen.getByRole("tab", { name: "Overview" }).getAttribute("aria-selected")).toBe(
      "true",
    );
  });

  it("says why a server alone has no request to watch", async () => {
    open(serverOnly);
    fireEvent.click(await screen.findByRole("tab", { name: "Request flow" }));
    expect(await screen.findByText(/^This project has no pages/)).toBeTruthy();
  });
});
