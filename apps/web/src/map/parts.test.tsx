// @vitest-environment jsdom

import type { AnalysisGraphResponse } from "@devmirror/shared";
import {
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
import MapPage from "./MapPage";
import { MAX_DRAWN_ARROWS } from "./layout";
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

// The parts of the map that open something: finding, the reach of a change, the card
// next to the mouse and the inside of a file. Names are what an attacker can choose.
configure({ asyncUtilTimeout: 5_000 });
vi.setConfig({ testTimeout: 20_000 });

const HOSTILE = "<img src=x onerror=alert(1)>\u202e.ts";
const BASE = `/api/v1/analysis/${RUN}`;
const wholeUrl = `${BASE}/graph?${new URLSearchParams({ level: "file", within: "" })}`;
const topUrl = `${BASE}/graph?${new URLSearchParams({ level: "folder", within: "" })}`;

let answers: Record<string, () => Response | Promise<Response>>;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const top = graph({
  nodes: [folder("api", 2, 7), folder("web", 1), file("main.ts", 1)],
  edges: [edge(1, 0, "IMPORTS", { detected: 1 }), edge(2, 0, "IMPORTS", { detected: 1 })],
});
/** web and main.ts import api/a.ts, which imports the hostile one. */
const whole = graph({
  level: "file",
  nodes: [
    file("api/a.ts", 2),
    file(`api/${HOSTILE}`, 3, 4),
    file("main.ts", 1),
    file("web/app.ts", 4),
  ],
  edges: [
    edge(0, 1, "IMPORTS", { detected: 1 }),
    edge(2, 0, "IMPORTS", { detected: 1 }),
    edge(3, 0, "IMPORTS", { detected: 1 }),
  ],
});

/** Everything about one file. */
function describeFile(n: number, path: string) {
  const id = fileId(n);
  answers[`${BASE}/files?file=${id}`] = () =>
    json({
      commitSha: "a".repeat(40),
      page: 1,
      pageSize: 100,
      total: 1,
      files: [
        {
          id,
          path,
          language: "typescript",
          sizeBytes: 10,
          lineCount: 3,
          generated: false,
          parseStatus: "parsed",
          referenceStatus: "resolved",
          referenceCounts: {},
        },
      ],
    });
}

beforeEach(() => {
  answers = {
    [BASE]: () => json(completedRun()),
    [topUrl]: () => json(top),
    [wholeUrl]: () => json(whole),
    [`${BASE}/graph?${new URLSearchParams({ level: "folder", within: "api" })}`]: () =>
      json(graph({ within: "api", nodes: [file("api/a.ts", 2), file(`api/${HOSTILE}`, 3, 4)] })),
  };
  describeFile(3, `api/${HOSTILE}`);
  describeFile(2, "api/a.ts");
  describeFile(1, "main.ts");
  vi.stubGlobal("fetch", async (path: string) => {
    const answer = answers[path];
    // Details that a test does not care about are empty.
    return answer
      ? answer()
      : json({ symbols: [], relations: [], routes: [], total: 0, page: 1, pageSize: 100 });
  });
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("min-width"),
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
  // jsdom has the element, but not these two.
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function close() {
    this.removeAttribute("open");
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const open = (search = "?in=") => {
  window.history.replaceState(null, "", `/map/${RUN}${search}`);
  return render(<MapPage account={ACCOUNT} runId={RUN} />);
};
const address = () => new URLSearchParams(window.location.search);
const box = (name: RegExp | string) => screen.findByRole("button", { name });
/** Until it is shown. While the map is still being laid out, it forgets what is under the mouse. */
const hover = async (one: HTMLElement, seen: () => Element | null) => {
  for (let left = 3; ; left -= 1) {
    fireEvent.mouseEnter(one);
    try {
      return await waitFor(() => expect(seen()).toBeTruthy(), { timeout: 900 });
    } catch (error) {
      if (left === 0) throw error;
    }
  }
};
const key = (name: string, more = {}) =>
  fireEvent.keyDown(document.activeElement ?? document.body, { key: name, ...more });
const find = async () => {
  key("k", { ctrlKey: true });
  return within(await screen.findByRole("dialog", { name: "Find a file" }));
};

describe("finding a file", () => {
  it("shows names as text only, and opens what is chosen", async () => {
    const { container } = open();
    await box(/^Folder api/);
    const dialog = await find();
    expect(document.activeElement).toBe(dialog.getByRole("combobox"));
    fireEvent.change(dialog.getByRole("combobox"), { target: { value: "img" } });
    const option = await dialog.findByRole("option");
    expect(option.textContent).toBe(`${displayText(HOSTILE)}api`);
    expect(option.textContent).not.toContain("\u202e");
    expect(container.querySelector("img")).toBeNull();
    key("Enter");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(address().get("file")).toBe(fileId(3));
    expect(address().get("in")).toBe("api");
  });

  it("keeps the keys to itself, and gives the keyboard back", async () => {
    open(`?in=&file=${fileId(2)}`);
    const start = await box(/^Folder web/);
    start.focus();
    await find();
    // Wherever the keyboard is by then.
    fireEvent.keyDown(document.body, { key: "r" });
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(address().get("reach")).toBeNull();
    expect(address().get("file")).toBe(fileId(2));
    key("Escape");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(start);
    expect(address().get("file")).toBe(fileId(2));
  });

  it("never leaves Ctrl K to the browser, however long it is held", async () => {
    open();
    await box(/^Folder api/);
    // False: the browser is told to do nothing.
    expect(key("k", { ctrlKey: true })).toBe(false);
    await screen.findByRole("dialog");
    expect(key("k", { ctrlKey: true, repeat: true })).toBe(false);
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
  });

  it("says that the names could not be loaded, and tries again", async () => {
    answers[wholeUrl] = () => json({ error: { code: "INTERNAL" } }, 500);
    const files = `${BASE}/files?page=1`;
    answers[files] = () => json({ error: { code: "INTERNAL" } }, 500);
    open();
    await box(/^Folder api/);
    const dialog = await find();
    expect((await dialog.findByRole("alert")).textContent).toContain("could not be loaded");
    answers[files] = () =>
      json({ page: 1, pageSize: 100, files: [{ id: fileId(2), path: "api/a.ts" }] });
    fireEvent.click(dialog.getByRole("button", { name: "Try again" }));
    expect(document.activeElement).toBe(dialog.getByRole("combobox"));
    expect(await dialog.findByText("1 file to search")).toBeTruthy();
    expect(dialog.queryByRole("alert")).toBeNull();
  });
});

describe("the numbers of a file", () => {
  it("are counted if all links are there", async () => {
    open(`?in=&file=${fileId(2)}`);
    expect(await screen.findByText(/^2 files use it, and it uses 1 other\.$/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Used by ?2$/ })).toBeTruthy();
  });

  it("are left out, and it says why, if there are more links than can be loaded", async () => {
    answers[wholeUrl] = () => json({ ...whole, truncated: true });
    open(`?in=&file=${fileId(2)}`);
    expect(await screen.findByText(/has too many links to count them here/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Used by" })).toBeTruthy();
    // Nothing is hidden because of a number that is not known.
    expect(screen.getByRole("link", { name: /^See what a change reaches/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Show neighbors" })).toBeTruthy();
  });

  it("are not blamed on the size of the project if they could not be loaded", async () => {
    answers[wholeUrl] = () => json({}, 500);
    open(`?in=&file=${fileId(2)}`);
    // The map says what is wrong.
    await within(await screen.findByRole("note")).findByRole("button", { name: "Try again" });
    expect(screen.getByRole("button", { name: "Used by" })).toBeTruthy();
    expect(screen.queryByText(/too many links/)).toBeNull();
  });
});

describe("the help", () => {
  it("comes by itself once, and after that with its button", async () => {
    localStorage.removeItem("devmirror-map-guide");
    open();
    const help = await screen.findByRole("region", { name: "How to read this" });
    fireEvent.click(within(help).getByRole("button", { name: "Got it" }));
    expect(screen.queryByRole("region", { name: "How to read this" })).toBeNull();
    cleanup();
    open();
    await box(/^Folder api/);
    expect(screen.queryByRole("region", { name: "How to read this" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Help" }));
    expect(screen.getByRole("region", { name: "How to read this" })).toBeTruthy();
  });
});

describe("what a change reaches", () => {
  it("counts step by step, with names as text, and keeps the keyboard", async () => {
    const { container } = open(`?in=&file=${fileId(3)}`);
    const link = await screen.findByRole("link", { name: /^See what a change reaches/ });
    link.focus();
    fireEvent.click(link);
    expect(await screen.findByText("Can affect 3 of 4 code files")).toBeTruthy();
    const card = screen.getByRole("complementary");
    expect(within(card).getByRole("heading").textContent).toBe(
      `If ${displayText(HOSTILE)} changes`,
    );
    expect(
      within(card)
        .getAllByRole("listitem")
        .map((one) => one.textContent),
    ).toEqual(["11 step1 file: a.ts", "22 steps2 files: main.tsapp.ts"]);
    // The number is the same sign as on the lines: it is not read out twice.
    expect(
      [...card.querySelectorAll("li > :first-child")].map((one) => [
        one.textContent,
        one.getAttribute("aria-hidden"),
      ]),
    ).toEqual([
      ["1", "true"],
      ["2", "true"],
    ]);
    expect(within(card).getByText(/could not resolve is missing here/)).toBeTruthy();
    expect(container.querySelector("img")).toBeNull();
    // The link is gone: the keyboard is at what took its place, and the other way round.
    expect(document.activeElement).toBe(card);
    key("Escape");
    await screen.findByRole("link", { name: /^See what a change reaches/ });
    expect(address().get("reach")).toBeNull();
    expect(address().get("file")).toBe(fileId(3));
    expect(document.activeElement).toBe(screen.getByRole("complementary"));
  });

  it("R shows it, and is pressed once however long it is held", async () => {
    open(`?in=&file=${fileId(3)}`);
    await screen.findByRole("link", { name: /^See what a change reaches/ });
    const before = window.history.length;
    key("r");
    for (let i = 0; i < 5; i += 1) key("r", { repeat: true });
    expect(address().get("reach")).toBe("1");
    expect(window.history.length).toBe(before + 1);
  });

  it("says so if it could not be loaded, and that a cut answer is the least", async () => {
    answers[wholeUrl] = () => json({}, 500);
    const near = `${BASE}/neighbors?file=${fileId(3)}&depth=5`;
    answers[near] = () => json({}, 500);
    open(`?in=&file=${fileId(3)}&reach=1`);
    const alert = await screen.findByText(/^Could not be loaded/);
    answers[near] = () =>
      json({
        commitSha: "a".repeat(40),
        nodes: [
          { id: fileId(3), path: `api/${HOSTILE}`, depth: 0, unresolved: 0 },
          { id: fileId(2), path: "api/a.ts", depth: 1, unresolved: 0 },
        ],
        edges: [edge(1, 0, "IMPORTS", { detected: 1 })],
        truncated: true,
      });
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Can affect at least 1 file")).toBeTruthy();
  });
});

describe("on the map", () => {
  it("the card next to the mouse shows names as text, and what is not resolved", async () => {
    const { container } = open();
    await hover(await box(new RegExp(`^File ${displayText("<img src=x")}`)), () =>
      container.querySelector(".dm-card"),
    );
    const text = container.querySelector(".dm-card")?.textContent ?? "";
    expect(text).toContain(displayText(HOSTILE));
    expect(text).toContain("Used bya.ts1 import");
    expect(text).toContain("Uses0 files on this map");
    expect(text).toContain("4 references not resolved");
    expect(container.querySelector("img")).toBeNull();
  });

  it("the card says which folders they are in, also if there are many", async () => {
    // More folders than colors: a color alone would not tell.
    const homes = Array.from({ length: 10 }, (_, i) => `f${i}`);
    answers[topUrl] = () =>
      json(
        graph({
          nodes: [file("main.ts", 0), ...homes.map((home) => folder(home, 2))],
          edges: homes.map((_, i) => edge(i + 1, 0, "IMPORTS", { detected: 2 })),
        }),
      );
    answers[wholeUrl] = () =>
      json(
        graph({
          level: "file",
          nodes: [
            file("main.ts", 0),
            ...homes.flatMap((home, i) => [
              file(`${home}/a.ts`, 10 + i * 2),
              file(`${home}/b.ts`, 11 + i * 2),
            ]),
          ],
          edges: homes.flatMap((_, i) => [
            edge(i * 2 + 1, 0, "IMPORTS", { detected: 1 }),
            edge(i * 2 + 2, 0, "IMPORTS", { detected: 1 }),
          ]),
        }),
      );
    const { container } = open();
    await hover(await box(/^File main\.ts, uses 0 files, used by 20 files/), () =>
      container.querySelector(".dm-card"),
    );
    expect(container.querySelector(".dm-card")?.textContent).toContain(
      "Used by20 filesf0 2f1 2f2 2f3 2and 6 more folders",
    );
  });

  it("says what is missing in a folder, and never a plain 0 next to it", async () => {
    for (const level of ["folder", "file"] as const) {
      answers[`${BASE}/graph?${new URLSearchParams({ level, within: "api" })}`] = () =>
        json(
          graph({
            level,
            within: "api",
            nodes: [file("api/a.ts", 2), file("api/b.ts", 3)],
            outside: {
              total: 5_000,
              links: [outsideLink(0, "main.ts", 1, "in", "IMPORTS", { detected: 100 })],
            },
          }),
        );
    }
    // Too large to load all of it at once.
    const run = completedRun();
    answers[BASE] = () => json({ ...run, summary: { ...run.summary, files: 900 } });
    const { container } = open("?in=api");
    const lonely = await box(/^File b\.ts/);
    expect(lonely.getAttribute("aria-label") ?? lonely.textContent).toMatch(
      /uses none of the loaded files, used by none of the loaded files/,
    );
    expect(screen.getByRole("note").textContent).toContain(
      "4,900 less frequent relationships with the outside are missing here",
    );
    await hover(lonely, () => container.querySelector(".dm-card"));
    const text = container.querySelector(".dm-card")?.textContent ?? "";
    expect(text).toContain("Used bynone loaded, there can be more");
    expect(text).toContain("Usesnone loaded, there can be more");
  });

  it("says that there is more in the folders than can be loaded at once", async () => {
    answers[wholeUrl] = () => json({ ...whole, truncated: true });
    open();
    expect((await screen.findByRole("note")).textContent).toContain(
      "There is more between the files in these folders than can be loaded at once",
    );
  });

  it("says on each area how much is not resolved", async () => {
    open();
    expect((await box(/^Folder api/)).textContent).toContain("2 files, 7 unresolved");
  });

  it("Enter selects a file and opens its source only when it is pressed again", async () => {
    open();
    const one = await box(/^File main\.ts/);
    one.focus();
    // The browser clicks for the first one.
    fireEvent.click(one);
    await waitFor(() => expect(address().get("file")).toBe(fileId(1)));
    key("Enter", { repeat: true });
    expect(address().get("source")).toBeNull();
    key("Enter");
    expect(address().get("source")).toBe(fileId(1));
  });

  it("the inside of a file shows names as text, and says that calls are missing", async () => {
    const id = fileId(3);
    const symbol = {
      id: "s1",
      name: "<b>\u202e",
      qualifiedName: "<b>\u202e",
      kind: "function",
      exported: true,
      startLine: 1,
      endLine: 3,
    };
    answers[`${BASE}/symbols?file=${id}&page=1`] = () =>
      json({ page: 1, pageSize: 100, total: 1, symbols: [symbol] });
    answers[`${BASE}/relations?file=${id}&direction=out&type=CALLS,EXTENDS,IMPLEMENTS&page=1`] =
      () => json({}, 500);
    const { container } = open(`?in=&file=${id}`);
    await waitFor(() => expect(container.querySelector(".dm-ring")).toBeTruthy());
    const text = container.querySelector(".dm-ring")?.textContent ?? "";
    expect(text).toContain(displayText(HOSTILE).slice(0, 25));
    expect(text).toContain(displayText("<b>\u202e"));
    expect(text).not.toContain("\u202e");
    expect(container.querySelector(".dm-ring b")).toBeNull();
    expect(text).toContain("not all calls are drawn");
    expect(container.querySelector("img")).toBeNull();
  });

  it("the inside of a file marks what is uncertain, and what does not fit", async () => {
    const id = fileId(3);
    const symbol = (name: string, startLine: number) => ({
      id: name,
      name,
      qualifiedName: name,
      kind: "function",
      exported: true,
      startLine,
      endLine: startLine + 8,
    });
    const [one, two] = [symbol("one", 1), symbol("two", 10)];
    const call = (confidence: string) => ({
      id: confidence,
      type: "CALLS",
      confidence,
      source: { fileId: id, path: "x", symbol: one },
      target: { kind: "file", fileId: id, path: "x", symbol: two },
      evidence: { line: 2 },
    });
    const calls = `${BASE}/relations?file=${id}&direction=out&type=CALLS,EXTENDS,IMPLEMENTS&page=1`;
    answers[`${BASE}/symbols?file=${id}&page=1`] = () =>
      json({ page: 1, pageSize: 100, total: 2, symbols: [one, two] });
    answers[calls] = () =>
      json({
        page: 1,
        pageSize: 100,
        total: 101,
        relations: [call("detected"), call("uncertain")],
      });
    const { container } = open(`?in=&file=${id}`);
    await waitFor(() => expect(container.querySelectorAll(".dm-chord")).toHaveLength(2));
    const chords = [...container.querySelectorAll(".dm-chord")].map((chord) => chord.textContent);
    expect(chords).toEqual(["", "?"]);
    expect(container.querySelector(".dm-ring")?.textContent).toContain("not all calls are drawn");
  });

  it.each([
    ["the wheel, nothing selected", "?in=", "wheel"],
    ["the wheel, a file of a folder selected", `?in=&file=${fileId(2)}`, "wheel"],
    ["the button, nothing selected", "?in=", "button"],
  ])("stays where the reader moved it when the rest comes late: %s", async (_, search, by) => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 1200, 800),
    );
    let answer: (response: Response) => void = () => undefined;
    answers[wholeUrl] = () => new Promise<Response>((resolve) => (answer = resolve));
    const { container } = open(search);
    await box(/^Folder web/);
    const camera = () =>
      container.querySelector<HTMLElement>(".react-flow__viewport")?.style.transform ?? "";
    // The first look at all of it comes first.
    await new Promise((resolve) => setTimeout(resolve, 300));
    const start = camera();
    if (by === "button") fireEvent.click(screen.getByRole("button", { name: /zoom in/i }));
    else {
      const pane = container.querySelector(".react-flow__pane") ?? document.body;
      fireEvent.wheel(pane, { deltaY: -200, clientX: 300, clientY: 300 });
    }
    await waitFor(() => expect(camera()).not.toBe(start));
    // The end of the move is known a moment later.
    await new Promise((resolve) => setTimeout(resolve, 400));
    const moved = camera();
    answer(json(whole));
    await box(/^File main\.ts, .*used by|^File a\.ts/);
    await waitFor(() => expect(container.querySelector('[data-node="api/a.ts"]')).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(camera()).toBe(moved);
  });

  it("offers to load again what is in the folders", async () => {
    answers[wholeUrl] = () => json({}, 500);
    open();
    const note = await screen.findByRole("note");
    expect(note.textContent).toContain("What is in some folders could not be loaded.");
    expect(screen.queryByRole("button", { name: /^File a\.ts/ })).toBeNull();
    answers[wholeUrl] = () => json(whole);
    fireEvent.click(within(note).getByRole("button", { name: "Try again" }));
    expect(await box(/^File a\.ts/)).toBeTruthy();
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("keeps the keyboard where it is when what is in the folders comes late", async () => {
    let answer: (response: Response) => void = () => undefined;
    answers[wholeUrl] = () => new Promise<Response>((resolve) => (answer = resolve));
    open();
    const early = await box(/^Folder web/);
    early.focus();
    answer(json(whole));
    await box(/^File a\.ts/);
    await waitFor(() => expect(document.activeElement?.getAttribute("data-node")).toBe("web"));
  });

  it("never draws more lines than it may, and says what is missing", async () => {
    // Each file of a uses 5 of b: one line between the folders, and threads for one file.
    const n = 58;
    const names = ["a", "b"].flatMap((home) =>
      Array.from({ length: n }, (_, i) => `${home}/f${i}.ts`),
    );
    const id = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
    const nodes = names.map((path, i) => ({ ...file(path, 0), id: id(i) }));
    const inner = names
      .slice(0, n)
      .flatMap((_, i) =>
        [1, 2, 3, 4, 5].map((d) => edge(i, (i + d) % n, "CALLS", { detected: 1 })),
      );
    const hub = Array.from({ length: n }, (_, i) => edge(0, n + i, "CALLS", { detected: 1 }));
    const others = Array.from({ length: n }, (_, i) => edge(i, n, "IMPORTS", { detected: 1 }));
    const big: AnalysisGraphResponse = graph({
      level: "file",
      nodes,
      edges: [...inner, ...hub, ...others],
    });
    answers[wholeUrl] = () => json(big);
    answers[topUrl] = () =>
      json(
        graph({
          nodes: [folder("a", n), folder("b", n)],
          edges: [edge(0, 1, "CALLS", { detected: n }), edge(0, 1, "IMPORTS", { detected: n })],
        }),
      );
    const { container } = open();
    await hover(await box(/^File f0\.ts, uses 63 files/), () =>
      container.querySelector(".dm-more"),
    );
    const drawn = container.querySelectorAll(".react-flow__edge").length;
    const threads = container.querySelectorAll(".dm-direct > g").length;
    expect(threads).toBeGreaterThan(0);
    expect(drawn + threads).toBeLessThanOrEqual(MAX_DRAWN_ARROWS);
    const [, missing] =
      /^(\d+) more lines? of it/.exec(container.querySelector(".dm-more")?.textContent ?? "") ?? [];
    expect(Number(missing)).toBeGreaterThan(0);
  });
});
