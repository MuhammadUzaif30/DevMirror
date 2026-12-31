// @vitest-environment jsdom

import type { AnalysisGraphResponse, AnalysisRun } from "@devmirror/shared";
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { displayText } from "../analysis-text";
import { Link } from "../Link";
import MapPage from "./MapPage";
import { MAX_DRAWN_NODES } from "./layout";
import {
  ACCOUNT,
  RUN,
  completedRun,
  edge,
  file,
  fileId,
  folder,
  graph,
  outsideLink,
} from "./test-data";

// Whole pages with hundreds of boxes: on a busy machine they need longer than the
// usual second to appear.
configure({ asyncUtilTimeout: 5_000 });
vi.setConfig({ testTimeout: 20_000 });

const HOSTILE = "<img src=x onerror=alert(1)>\u202e.ts";

let wide: boolean;
let calls: string[];
let answers: Record<string, () => Response | Promise<Response>>;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const refused = (status: number, code: string) => () => json(status, { error: { code } });
const graphPath = (folderPath: string) =>
  `/api/v1/analysis/${RUN}/graph?${new URLSearchParams({ level: "folder", within: folderPath })}`;

function serve(run: AnalysisRun, ...graphs: AnalysisGraphResponse[]) {
  answers[`/api/v1/analysis/${RUN}`] = () => json(200, run);
  for (const one of graphs) answers[graphPath(one.within)] = () => json(200, one);
}

beforeEach(() => {
  wide = true;
  calls = [];
  answers = {};
  window.history.replaceState(null, "", `/map/${RUN}`);
  vi.stubGlobal("fetch", async (path: string) => {
    calls.push(path);
    const answer = answers[path];
    if (!answer) throw new Error(`Unexpected request ${path}`);
    return answer();
  });
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("min-width") && wide,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const open = (search = "") => {
  window.history.replaceState(null, "", `/map/${RUN}${search}`);
  return render(<MapPage account={ACCOUNT} runId={RUN} />);
};
const address = () => new URLSearchParams(window.location.search);
const box = (name: RegExp) => screen.findByRole("button", { name });

const top = graph({
  nodes: [folder("api", 3, 7), folder("web", 2), file("main.ts", 1)],
  edges: [
    edge(1, 0, "IMPORTS", { detected: 3, inferred: 1 }),
    edge(1, 0, "CALLS", { detected: 5 }),
    edge(0, 1, "CALLS", { uncertain: 2 }),
    edge(2, 0, "HANDLES", { detected: 1 }),
  ],
});
const api = graph({
  within: "api",
  nodes: [folder("api/db", 1), file("api/a.ts", 2), file("api/b.ts", 3)],
  edges: [edge(1, 2, "IMPORTS", { detected: 1 })],
  outside: {
    total: 12,
    links: [
      outsideLink(1, "web/app.ts", 4, "in", "IMPORTS", { detected: 4 }),
      outsideLink(1, "main.ts", 1, "out", "CALLS", { uncertain: 1 }),
    ],
  },
});

/** "source -> target" of everything that is drawn or listed. */
const drawnArrows = (container: HTMLElement) =>
  [...container.querySelectorAll(".react-flow__edge")]
    .map((one) => (one.getAttribute("data-id") ?? "").replace("\0", " -> "))
    .sort();
const listedArrows = (container: HTMLElement) =>
  [...container.querySelectorAll("[data-list-node]")]
    .flatMap((item) => {
      const uses = [...item.querySelectorAll("div > h3")].find((one) => one.textContent === "Uses");
      return [...(uses?.parentElement?.querySelectorAll("button") ?? [])].map(
        (one) => `${item.getAttribute("data-list-node")} -> ${one.textContent}`,
      );
    })
    .sort();

describe("the way to the first map", () => {
  it("shows the top folders as boxes with what they use", async () => {
    serve(completedRun(), top);
    const { container } = open();
    expect(
      await box(
        /^Folder api, 3 files, uses 1 folder, used by 1 folder, 1 file on this map, 7 references not resolved$/,
      ),
    ).toBeTruthy();
    expect(await box(/^Folder web, 2 files/)).toBeTruthy();
    expect(await box(/^File main\.ts/)).toBeTruthy();
    expect(drawnArrows(container)).toEqual(["api -> web", "main.ts -> api", "web -> api"]);
    expect(address().get("in")).toBe("");
    await waitFor(() => expect(document.title).toBe("octo/hello · DevMirror"));
    expect(screen.getByText(/calls and routes can be missing/)).toBeTruthy();
  });

  it("goes down to the first folder with a choice, without a step in the history", async () => {
    serve(
      completedRun(),
      graph({ nodes: [folder("packages", 5)] }),
      graph({ within: "packages", nodes: [folder("packages/one", 5)] }),
      graph({
        within: "packages/one",
        nodes: [folder("packages/one/a"), folder("packages/one/b")],
      }),
    );
    const before = window.history.length;
    open();
    expect(await box(/^Folder a,/)).toBeTruthy();
    expect(address().get("in")).toBe("packages/one");
    expect(window.history.length).toBe(before);
    // The way back up is there, and does not lead down again.
    fireEvent.click(screen.getByRole("link", { name: "octo/hello" }));
    expect(await box(/^Folder packages,/)).toBeTruthy();
    expect(address().get("in")).toBe("");
  });

  it("opens a folder, and Back returns to where the reader was", async () => {
    serve(completedRun(), top, api);
    open();
    fireEvent.click(await box(/^Folder api/));
    expect(await box(/^File a\.ts/)).toBeTruthy();
    expect(address().get("in")).toBe("api");
    // The keyboard goes on in the new folder.
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("aria-label")).toBe("Map of api"),
    );

    const requests = calls.length;
    // The map that was left is not kept: only then does its folder say that Back has worked.
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Folder api/ })).toBeNull());
    act(() => window.history.back());
    // Not "web": next to the contents of api, the map shows that folder as well.
    expect(await box(/^Folder api/)).toBeTruthy();
    expect(address().get("in")).toBe("");
    expect(calls.length).toBe(requests);
  });

  it("selects a file, in the address too", async () => {
    serve(completedRun(), top, api);
    const { container } = open("?in=api");
    fireEvent.click(await box(/^File a\.ts/));
    expect(address().get("file")).toBe(fileId(2));
    expect((await box(/^File a\.ts/)).getAttribute("aria-pressed")).toBe("true");
    // Also what connects it with other folders, each by its own line.
    const near = [...container.querySelectorAll(".react-flow__edge.is-near")];
    expect(near.map((one) => one.getAttribute("data-id")?.replace("\0", " -> ")).sort()).toEqual([
      "api/a.ts -> api/b.ts",
      "api/a.ts -> main.ts",
      "web -> api/a.ts",
    ]);
  });
});

describe("the list", () => {
  it("has the same arrows as the map, before and after a filter", async () => {
    serve(completedRun(), top);
    const { container } = open();
    await box(/^Folder api/);
    const all = drawnArrows(container);
    fireEvent.click(screen.getByRole("button", { name: "List" }));
    expect(address().get("view")).toBe("list");
    expect(listedArrows(container)).toEqual(all);
    expect(all).toHaveLength(3);

    fireEvent.click(screen.getByRole("checkbox", { name: /uncertain/ }));
    const fewer = listedArrows(container);
    expect(fewer).toEqual(["main.ts -> api", "web -> api"]);
    fireEvent.click(screen.getByRole("button", { name: "Map" }));
    expect(drawnArrows(container)).toEqual(fewer);
    expect(screen.getByRole("button", { name: "Show all" })).toBeTruthy();
  });

  it("says how many of what, and how sure", async () => {
    serve(completedRun(), top);
    open("?in=&view=list");
    const list = await screen.findByRole("list", { name: /Folders and files/ });
    expect(within(list).getAllByText("4 imports, 5 calls, at least one inferred")).toHaveLength(2);
    expect(within(list).getAllByText("up to 2 calls, at least one uncertain")).toHaveLength(2);
    expect(within(list).getByText("3 files, 7 references not resolved")).toBeTruthy();
  });

  it("takes the place of the map on a narrow screen", async () => {
    wide = false;
    serve(completedRun(), top);
    const { container } = open("?in=&view=map");
    expect(await screen.findByRole("list", { name: /Folders and files/ })).toBeTruthy();
    expect(container.querySelector(".react-flow")).toBeNull();
    expect(screen.queryByRole("button", { name: "Map" })).toBeNull();
  });
});

describe("what is not on the map", () => {
  it("counts links that leave the folder and leads to them", async () => {
    serve(completedRun(), top, api);
    open("?in=api&view=list");
    expect(
      await screen.findByText(/12 relationships with files outside of this folder/),
    ).toBeTruthy();
    expect(screen.getByText("used from here 1x, uncertain")).toBeTruthy();
    const link = within(screen.getByRole("complementary")).getByRole("link", { name: "main.ts" });
    fireEvent.click(link);
    expect(await box(/^File main\.ts/)).toBeTruthy();
    expect(address().get("in")).toBe("");
    expect(address().get("file")).toBe(fileId(1));
    expect(address().get("view")).toBe("list");
  });

  it("says when a result was cut, and when the map draws less than there is", async () => {
    const many = Array.from({ length: MAX_DRAWN_NODES + 5 }, (_, i) => folder(`f${i}`));
    serve(completedRun(), graph({ nodes: many, truncated: true }));
    const { container } = open();
    const note = await screen.findByRole("note");
    // Neither limit of the API is reached, so nothing is said about one here.
    expect(note.textContent).not.toContain("were loaded");
    expect(note.textContent).toContain(
      "leaves out the 5 least connected boxes. The list has all that was loaded",
    );
    fireEvent.click(within(note).getByRole("button", { name: /^The list has/ }));
    expect(container.querySelectorAll("[data-list-node]")).toHaveLength(many.length);
    expect(screen.getByRole("note").textContent).not.toContain("leaves out");
  });
});

describe("while the map is on its way", () => {
  it("says nothing yet about what it leaves out", async () => {
    serve(completedRun(), graph({ nodes: [folder("a"), folder("b")], truncated: true }));
    let answer: (response: Response) => void = () => undefined;
    const query = new URLSearchParams({ level: "file", within: "" });
    answers[`/api/v1/analysis/${RUN}/graph?${query}`] = () =>
      new Promise<Response>((resolve) => (answer = resolve));
    open();
    await waitFor(() => expect(calls.some((path) => path.includes("level=file"))).toBe(true));
    await screen.findByRole("region", { name: "Map of octo/hello" });
    expect(screen.queryByRole("note")).toBeNull();
    answer(json(200, graph({ level: "file" })));
    expect(await box(/^Folder a,/)).toBeTruthy();
  });
});

describe("what the page claims", () => {
  const many = (n: number, first = 0) =>
    Array.from({ length: n }, (_, i) => file(`f${first + i}`, i));
  const links = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      edge(i % 40, (i + 1 + Math.floor(i / 40)) % 40, "CALLS", { detected: 1 }),
    );

  it("names the limit of files that was reached, and no other", async () => {
    serve(completedRun(), graph({ nodes: many(500), truncated: true }));
    open();
    expect((await screen.findByRole("note")).textContent).toContain(
      "the first 500 entries were loaded",
    );
    expect(screen.getByRole("note").textContent).not.toContain("links");
    fireEvent.click(screen.getByRole("button", { name: "About this folder" }));
    expect(screen.getByText(/^More than 500 files/)).toBeTruthy();
  });

  it("names the limit of links that was reached, and no other", async () => {
    serve(completedRun(), graph({ nodes: many(100), edges: links(2_000), truncated: true }));
    open();
    expect((await screen.findByRole("note")).textContent).toContain(
      "the 2,000 strongest were loaded",
    );
    expect(screen.getByRole("note").textContent).not.toContain("entries");
    fireEvent.click(screen.getByRole("button", { name: "About this folder" }));
    expect(screen.getByText(/^100 files/)).toBeTruthy();
  });

  it("says that the list has everything only if everything was loaded", async () => {
    serve(completedRun(), graph({ nodes: many(MAX_DRAWN_NODES + 1) }));
    open();
    expect(await screen.findByRole("button", { name: "The list has everything" })).toBeTruthy();
  });

  it("always draws the selected file, and announces what is drawn", async () => {
    const edges = links(100);
    const nodes = many(MAX_DRAWN_NODES + 30);
    const last = nodes.length - 1;
    serve(
      completedRun(),
      graph({
        nodes: nodes.map((one, i) => (i === last ? file("last.ts", 0) : { ...one, id: fileId(1) })),
        edges,
      }),
    );
    const { container } = open(`?in=&file=${fileId(0)}`);
    expect((await box(/^File last\.ts/)).getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelectorAll(".dm-box")).toHaveLength(MAX_DRAWN_NODES);
    await waitFor(() =>
      expect(container.querySelector("p[aria-live]")?.textContent).toContain(
        `${MAX_DRAWN_NODES} entries`,
      ),
    );
  });

  it("is a group for screen readers, not an application", async () => {
    serve(completedRun(), top);
    const { container } = open();
    await box(/^Folder api/);
    expect(container.querySelector(".react-flow")?.getAttribute("role")).toBe("group");
  });
});

describe("while the reader moves around", () => {
  it("filters stay, and so does the place for announcements", async () => {
    serve(completedRun(), top, api);
    const { container } = open();
    await box(/^Folder api/);
    const live = container.querySelector("p[aria-live]");
    await waitFor(() => expect(live?.textContent).toContain("octo/hello: 3 entries, 3 arrows"));
    fireEvent.click(screen.getByRole("checkbox", { name: /uncertain/ }));
    fireEvent.click(await box(/^Folder api/));
    await box(/^File a\.ts/);
    expect(screen.getByRole<HTMLInputElement>("checkbox", { name: /uncertain/ }).checked).toBe(
      false,
    );
    expect(container.querySelector("p[aria-live]")).toBe(live);
    await waitFor(() => expect(live?.textContent).toContain("api: 3 entries, 1 arrow shown"));
  });

  it("the keyboard is not lost with a button that goes away", async () => {
    serve(completedRun(), top);
    open();
    await box(/^Folder api/);
    fireEvent.click(screen.getByRole("checkbox", { name: "Calls" }));
    fireEvent.click(screen.getByRole("button", { name: "Show all" }));
    expect(document.activeElement?.getAttribute("role")).toBe("region");
  });

  it("the same place twice is one step back", async () => {
    serve(completedRun(), top, api);
    open("?in=api");
    const before = window.history.length;
    fireEvent.click(await box(/^File a\.ts/));
    fireEvent.click(await box(/^File a\.ts/));
    expect(window.history.length).toBe(before + 1);
  });
});

describe("names from a repository", () => {
  it.each(["map", "list"])("stay plain text on the %s", async (view) => {
    serve(
      completedRun(),
      graph({
        within: HOSTILE,
        nodes: [folder(`${HOSTILE}/${HOSTILE}`), file(`${HOSTILE}/b`, 1)],
        edges: [edge(1, 0, "IMPORTS", { detected: 1 })],
        outside: {
          total: 1,
          links: [outsideLink(1, `x/${HOSTILE}`, 2, "out", "IMPORTS", { detected: 1 })],
        },
      }),
    );
    const { container } = open(`?${new URLSearchParams({ in: HOSTILE, view })}`);
    await box(/^Folder <img/);
    expect(container.querySelector("img")).toBeNull();
    expect(document.documentElement.outerHTML).not.toContain("<img");
    expect(document.body.textContent).not.toContain("\u202e");
    expect(document.body.textContent).toContain(displayText(HOSTILE));
    for (const one of container.querySelectorAll("[aria-label], [title]")) {
      expect(one.getAttribute("aria-label") ?? "").not.toContain("\u202e");
      expect(one.getAttribute("title") ?? "").not.toContain("\u202e");
    }
    await waitFor(() => expect(document.title).toContain("\\u{202e}"));
    expect(document.title).not.toContain("\u202e");
  });
});

describe("when there is no map", () => {
  it("names a result from before relationships, and does not ask for its map", async () => {
    const run = completedRun();
    delete run.summary?.relations;
    serve(run);
    open();
    expect(await screen.findByText("This result has no map yet")).toBeTruthy();
    expect(calls).toHaveLength(1);
  });

  it("names a run that is not finished", async () => {
    serve(completedRun({ status: "FAILED", summary: null }));
    const { unmount } = open();
    expect(await screen.findByText(/did not complete/)).toBeTruthy();
    unmount();
    calls = [];
    serve(completedRun({ status: "PENDING", summary: null }));
    open();
    expect(await screen.findByText(/not finished yet/)).toBeTruthy();
    expect(await screen.findByText("This analysis has no map")).toBeTruthy();
    expect(calls).toHaveLength(1);
  });

  it("says that an analysis or folder does not exist", async () => {
    answers[`/api/v1/analysis/${RUN}`] = refused(404, "NOT_FOUND");
    open();
    expect((await screen.findByRole("alert")).textContent).toContain("There is nothing here");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("tries again after a failure, wherever it was", async () => {
    serve(completedRun());
    answers[graphPath("")] = refused(503, "ANALYSIS_UNAVAILABLE");
    open();
    const again = await screen.findByRole("button", { name: "Try again" });
    serve(completedRun(), top, api);
    fireEvent.click(again);
    expect(await box(/^Folder api/)).toBeTruthy();

    answers[graphPath("api")] = () => Promise.reject(new Error("offline"));
    fireEvent.click(await box(/^Folder api/));
    // The tree has the same problem, and a button of its own.
    const map = within(document.querySelector<HTMLElement>("[data-board]")!);
    // Until then, the map before it is still there.
    await map.findByText("The map could not be loaded");
    const retry = await map.findByRole("button", { name: "Try again" });
    serve(completedRun(), top, api);
    fireEvent.click(retry);
    expect(await box(/^File a\.ts/)).toBeTruthy();
  });

  it("says that there are no files", async () => {
    serve(completedRun(), graph());
    open();
    expect(await screen.findByText("Nothing to show")).toBeTruthy();
  });
});

describe("links", () => {
  it("leave a new tab or window to the browser", () => {
    render(<Link to="/map/x">there</Link>);
    const link = screen.getByRole("link");
    let taken: boolean | undefined;
    // jsdom has no other page to go to, so nothing may happen after this.
    const last = (event: Event) => {
      taken = event.defaultPrevented;
      event.preventDefault();
    };
    window.addEventListener("click", last);

    for (const keys of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { button: 1 }]) {
      fireEvent.click(link, keys);
      expect(taken).toBe(false);
    }

    expect(window.location.pathname).toBe(`/map/${RUN}`);
    fireEvent.click(link);
    expect(taken).toBe(true);
    expect(window.location.pathname).toBe("/map/x");
    window.removeEventListener("click", last);
  });
});
