// @vitest-environment jsdom

import type {
  AnalysisFile,
  AnalysisGraphResponse,
  AnalysisRelation,
  AnalysisSourceResponse,
} from "@devmirror/shared";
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
import MapPage from "./MapPage";
import { RUN, completedRun, edge, file, fileId, folder, graph } from "./test-data";
import { graphUrl } from "./model";

const BASE = `/api/v1/analysis/${RUN}`;
// Whole pages with hundreds of boxes: on a busy machine they need longer than the
// usual second to appear.
configure({ asyncUtilTimeout: 5_000 });
vi.setConfig({ testTimeout: 20_000 });

const HOSTILE = "<img src=x onerror=alert(1)>\u202e.ts";
const SOURCE = [
  'import { b } from "./b";',
  "<script>document.title = 'x'</script><img src=x onerror=alert(1)>",
  '<a href="javascript:alert(1)">https://example.test</a> &lt; \u202e\u0007',
  "b();",
  "",
].join("\n");

let wide: boolean;
let calls: string[];
let answers: Record<string, () => Response | Promise<Response>>;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const page = (total: number, rest: object) => ({ page: 1, pageSize: 100, total, ...rest });

const detailsOf = (n: number, path: string, change: Partial<AnalysisFile> = {}): AnalysisFile => ({
  id: fileId(n),
  path,
  language: "typescript",
  sizeBytes: 10,
  lineCount: 4,
  generated: false,
  parseStatus: "parsed",
  referenceStatus: "resolved",
  referenceCounts: { call_member: 2 },
  ...change,
});

const relation = (change: Partial<AnalysisRelation> = {}): AnalysisRelation => ({
  type: "IMPORTS",
  method: "relative",
  confidence: "detected",
  group: null,
  typeOnly: false,
  count: 1,
  source: { fileId: fileId(2), path: "api/a.ts", symbol: null },
  target: { kind: "file", fileId: fileId(3), path: "lib/b.ts", symbol: null },
  evidence: { fileId: fileId(2), path: "api/a.ts", startLine: 1, endLine: 1 },
  ...change,
});

const source = (change: Partial<AnalysisSourceResponse> = {}): AnalysisSourceResponse => ({
  repository: "octo/hello",
  commitSha: "a".repeat(40),
  path: "api/a.ts",
  text: SOURCE,
  matches: true,
  ...change,
});

function serveGraph(...graphs: AnalysisGraphResponse[]) {
  for (const one of graphs) answers[graphUrl(RUN, one.within)] = () => json(200, one);
}

function serveFile(details: AnalysisFile, parts: Record<string, unknown> = {}) {
  answers[`${BASE}/files?file=${details.id}`] = () => json(200, page(1, { files: [details] }));
  const relations = `${BASE}/relations?file=${details.id}`;
  const urls: Record<string, [string, object]> = {
    imports: [`${relations}&direction=out&type=IMPORTS,RE_EXPORTS&page=1`, { relations: [] }],
    usedBy: [`${relations}&direction=in&page=1`, { relations: [] }],
    calls: [`${relations}&direction=out&type=CALLS,EXTENDS,IMPLEMENTS&page=1`, { relations: [] }],
    handled: [`${relations}&direction=out&type=HANDLES&page=1`, { relations: [] }],
    routes: [`${BASE}/routes?file=${details.id}&page=1`, { routes: [] }],
    symbols: [`${BASE}/symbols?file=${details.id}&page=1`, { symbols: [] }],
  };
  for (const [name, [url, empty]] of Object.entries(urls)) {
    answers[url] = () => json(200, parts[name] ?? page(0, empty));
  }
}

const sourceUrl = (n: number) => `${BASE}/source?file=${fileId(n)}`;

beforeEach(() => {
  wide = true;
  calls = [];
  answers = { [BASE]: () => json(200, completedRun()) };
  serveGraph(
    graph({
      nodes: [folder("api", 1), folder("lib", 1)],
      edges: [edge(0, 1, "IMPORTS", { detected: 1 })],
    }),
    graph({ within: "api", nodes: [file("api/a.ts", 2, 2)] }),
    graph({ within: "lib", nodes: [file("lib/b.ts", 3)] }),
  );
  serveFile(detailsOf(2, "api/a.ts"), {
    imports: page(3, {
      relations: [
        relation(),
        relation({
          target: { kind: "package", name: "express" },
          evidence: { fileId: fileId(2), path: "api/a.ts", startLine: 3, endLine: 4 },
        }),
        relation({
          count: 2,
          confidence: "inferred",
          target: { kind: "package", name: "depd" },
          evidence: { fileId: fileId(2), path: "api/a.ts", startLine: 7, endLine: 7 },
        }),
      ],
    }),
    calls: page(1, {
      relations: [
        relation({
          type: "CALLS",
          confidence: "uncertain",
          group: 1,
          target: {
            kind: "file",
            fileId: fileId(3),
            path: "lib/b.ts",
            symbol: { id: fileId(9), kind: "function", qualifiedName: "b" },
          },
          evidence: { fileId: fileId(2), path: "api/a.ts", startLine: 4, endLine: 4 },
        }),
      ],
    }),
    routes: page(1, {
      routes: [
        {
          id: fileId(8),
          framework: "express",
          method: "GET",
          path: "/items",
          complete: false,
          fileId: fileId(2),
          evidence: { path: "api/a.ts", startLine: 2, endLine: 2 },
          handlers: [],
        },
      ],
    }),
    symbols: page(1, {
      symbols: [
        {
          id: fileId(9),
          kind: "function",
          name: "main",
          qualifiedName: "main",
          startLine: 2,
          endLine: 4,
          exported: true,
        },
      ],
    }),
  });
  serveFile(detailsOf(3, "lib/b.ts", { referenceCounts: {} }), {
    usedBy: page(2, {
      relations: [
        relation({ type: "CALLS", source: { fileId: fileId(3), path: "lib/b.ts", symbol: null } }),
        relation(),
      ],
    }),
  });
  answers[sourceUrl(2)] = () => json(200, source());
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

const open = (search: string) => {
  window.history.replaceState(null, "", `/map/${RUN}${search}`);
  return render(<MapPage account={<span>account</span>} runId={RUN} />);
};
const address = () => new URLSearchParams(window.location.search);
const details = () => screen.getByRole("complementary", { name: "Details" });
const section = async (name: string) =>
  within(await screen.findByRole("complementary", { name: "Details" })).findByRole("region", {
    name,
  });
/** What React does after it has changed the page is done too, for what must not happen. */
const settled = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));
/** Ready once it has the keyboard: only then does the page listen for Escape as well. */
const sourcePanel = async () => {
  const panel = await screen.findByRole("region", { name: /^Source of/ });
  await waitFor(() => expect(document.activeElement).toBe(panel));
  return panel;
};

describe("the details of a file", () => {
  it("say what it imports, what uses it, and what is not known", async () => {
    open(`?in=api&file=${fileId(2)}`);
    const imports = await section("Imports");
    expect(await within(imports).findByRole("link", { name: "lib/b.ts" })).toBeTruthy();
    expect(within(imports).getByText("External packages", { exact: false })).toBeTruthy();
    expect(within(imports).getByText("express")).toBeTruthy();
    // Next to a package stands only what is not usual, how sure it is above all.
    expect(imports.textContent).toContain("depdline 7 (2 times, inferred)");
    expect(imports.textContent).toMatch(/expresslines 3-4$|expresslines 3-4depd/);
    // A package is no file: there is nothing to go to.
    expect(within(imports).queryByRole("link", { name: "express" })).toBeNull();
    expect((await section("Calls and base types")).textContent).toContain(
      "line 4: calls b, uncertain, one of several candidates",
    );
    expect((await section("Routes")).textContent).toContain(
      "GET .../itemsline 2, more may stand before this path, handler not found",
    );
    expect((await section("Symbols")).textContent).toContain("main function, exported");
    expect((await section("Not resolved")).textContent).toContain("2 calls");
    expect((await section("Used by")).textContent).toContain("Nothing found that uses this file");
  });

  it("lead to the other file on the map of its folder", async () => {
    open(`?in=api&file=${fileId(2)}`);
    fireEvent.click(
      await within(await section("Imports")).findByRole("link", { name: "lib/b.ts" }),
    );
    expect(
      await within(await section("Used by")).findByRole("link", { name: "api/a.ts" }),
    ).toBeTruthy();
    expect(address().get("in")).toBe("lib");
    expect(address().get("file")).toBe(fileId(3));
    // What the file does within itself is told apart, after its users.
    expect((await section("Used by")).textContent).toMatch(
      /^Used by2 relationshipsapi\/a\.ts.*Within this fileline 1: calls, detected$/,
    );
  });

  it("take the keyboard along when the link that was followed is gone", async () => {
    open(`?in=api&file=${fileId(2)}`);
    const link = await within(await section("Imports")).findByRole("link", { name: "lib/b.ts" });
    link.focus();
    fireEvent.click(link);
    await section("Used by");
    await screen.findByRole("button", { name: /^File b\.ts/ });
    await settled();
    expect(document.activeElement).toBe(details());
  });

  it("do not count what a file does within itself as its users", async () => {
    serveFile(detailsOf(3, "lib/b.ts"), {
      usedBy: page(1, {
        relations: [
          relation({
            type: "CALLS",
            source: { fileId: fileId(3), path: "lib/b.ts", symbol: null },
          }),
        ],
      }),
    });
    open(`?in=lib&file=${fileId(3)}`);
    const usedBy = await section("Used by");
    await within(usedBy).findByText("Nothing found in other files");
    expect(usedBy.textContent).toContain("1 relationship");
    expect(usedBy.textContent).toContain("Within this file");
  });

  it("show the routes that a file handles, at the line of the route's file", async () => {
    serveFile(detailsOf(3, "lib/b.ts"), {
      handled: page(1, {
        relations: [
          relation({
            type: "HANDLES",
            source: {
              fileId: fileId(3),
              path: "lib/b.ts",
              symbol: { id: fileId(9), kind: "function", qualifiedName: "list" },
            },
            target: { kind: "route", id: fileId(8), method: "GET", path: "/items", complete: true },
            evidence: { fileId: fileId(2), path: "api/a.ts", startLine: 2, endLine: 2 },
          }),
        ],
      }),
    });
    open(`?in=lib&file=${fileId(3)}`);
    const handled = await section("Handles routes");
    expect(handled.textContent).toContain("GET /itemsline 2 of api/a.ts, by list, detected");
    fireEvent.click(within(handled).getByRole("link", { name: "line 2" }));
    expect(address().get("source")).toBe(fileId(2));
    // It is there only for files that have some.
    cleanup();
    open(`?in=api&file=${fileId(2)}`);
    await section("Symbols");
    expect(within(details()).queryByRole("region", { name: "Handles routes" })).toBeNull();
  });

  it("keep names apart from the words around them", async () => {
    const name = "\u05d0\u05d1";
    serveFile(detailsOf(3, "lib/b.ts"), {
      calls: page(1, {
        relations: [
          relation({
            type: "CALLS",
            count: 3,
            target: {
              kind: "file",
              fileId: fileId(2),
              path: "api/a.ts",
              symbol: { id: fileId(9), kind: "function", qualifiedName: name },
            },
          }),
        ],
      }),
    });
    open(`?in=lib&file=${fileId(3)}`);
    const calls = await section("Calls and base types");
    expect((await within(calls).findByText(name)).tagName).toBe("BDI");
    expect(calls.textContent).toContain(`calls ${name}, 3 times, detected`);
  });

  it("say so if the file is not of this analysis", async () => {
    answers[`${BASE}/files?file=${fileId(7)}`] = () => json(404, { error: { code: "NOT_FOUND" } });
    open(`?in=api&file=${fileId(7)}`);
    expect(await screen.findByText("This file is not part of this analysis.")).toBeTruthy();
    // The map is there, and nothing was asked about a file that is not there.
    expect(await screen.findByRole("button", { name: /^File a\.ts/ })).toBeTruthy();
    expect(calls.filter((path) => path.includes("relations"))).toEqual([]);
  });

  it("close with Escape, and the keyboard is on the box again", async () => {
    open(`?in=api&file=${fileId(2)}`);
    const box = await screen.findByRole("button", { name: /^File a\.ts/ });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(address().get("file")).toBeNull();
    expect(document.activeElement).toBe(box);
  });

  it("take the place of the list on a narrow screen, and give it back", async () => {
    wide = false;
    open("?in=api");
    fireEvent.click(await screen.findByRole("button", { name: "File a.ts" }));
    expect(await section("Imports")).toBeTruthy();
    expect(screen.queryByRole("list", { name: /Folders and files in/ })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(details()));
    fireEvent.click(screen.getByRole("button", { name: /Close the details/ }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "File a.ts" }));
  });
});

describe("the source", () => {
  it("opens from a reference, with its lines marked, and gives the keyboard back", async () => {
    const { container } = open(`?in=api&file=${fileId(2)}`);
    const calledAt = await within(await section("Calls and base types")).findByRole("link", {
      name: "line 4",
    });
    calledAt.focus();
    fireEvent.click(calledAt);
    const panel = await sourcePanel();
    expect(address().get("source")).toBe(fileId(2));
    expect(address().get("line")).toBe("4");
    expect(document.activeElement).toBe(panel);
    expect(await within(panel).findByText("4 lines, line 4 is marked")).toBeTruthy();
    expect(container.querySelector("mark")?.textContent).toBe("b();\n");
    expect(container.querySelector<HTMLElement>(".dm-marked")?.style.top).toBe("60px");
    expect(
      within(panel)
        .getByRole("link", { name: /Open on GitHub/ })
        .getAttribute("href"),
    ).toBe(`https://github.com/octo/hello/blob/${"a".repeat(40)}/api/a.ts?plain=1#L4`);
    // The map under it is out of reach, the details are not.
    expect(container.querySelector(".react-flow")?.closest("[inert]")).toBeTruthy();
    expect(details().closest("[inert]")).toBeNull();

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("region", { name: /^Source of/ })).toBeNull());
    expect(address().get("source")).toBeNull();
    expect(address().get("file")).toBe(fileId(2));
    expect(document.activeElement).toBe(calledAt);
  });

  it("leaves nothing behind that Back would open again", async () => {
    window.history.replaceState(null, "", "/before");
    window.history.pushState(null, "", "/");
    open(`?in=api&file=${fileId(2)}`);
    // A second reference takes the place of the first.
    fireEvent.click(await screen.findByRole("link", { name: "Read the source" }));
    await sourcePanel();
    fireEvent.click(
      await within(await section("Symbols")).findByRole("link", { name: "lines 2-4" }),
    );
    // Escape twice in a row goes back once. Counted: jsdom would make one step of two.
    const back = vi.spyOn(window.history, "back");
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(back).toHaveBeenCalledTimes(1);
    back.mockRestore();
    await waitFor(() => expect(address().get("source")).toBeNull());
    await settled();
    expect(window.location.pathname).toBe(`/map/${RUN}`);
    expect(address().get("file")).toBe(fileId(2));
    act(() => window.history.back());
    await waitFor(() => expect(window.location.pathname).toBe("/before"));
  });

  it("stays in the app when it was opened by its address", async () => {
    window.history.replaceState(null, "", "/before");
    window.history.pushState(null, "", "/");
    open(`?in=api&source=${fileId(2)}`);
    await sourcePanel();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(address().get("source")).toBeNull());
    expect(window.location.pathname).toBe(`/map/${RUN}`);
    expect(address().get("in")).toBe("api");
  });

  it("keeps the keyboard when the details next to it close", async () => {
    open(`?in=api&file=${fileId(2)}&source=${fileId(2)}`);
    const panel = await sourcePanel();
    const close = await screen.findByRole("button", { name: /Close the details/ });
    close.focus();
    fireEvent.click(close);
    expect(document.activeElement).toBe(panel);
  });

  it("covers a map that could not be loaded too", async () => {
    answers[graphUrl(RUN, "api")] = () => json(500, {});
    const { container } = open(`?in=api&source=${fileId(2)}`);
    await sourcePanel();
    const board = container.querySelector<HTMLElement>("[data-under]")!;
    await waitFor(() => expect(board.querySelector("button")).toBeTruthy());
    expect(board.inert || board.hasAttribute("inert")).toBe(true);
  });

  it("says that a line does not exist", async () => {
    open(`?in=api&source=${fileId(2)}&line=999`);
    expect(
      await within(await sourcePanel()).findByText("4 lines, there is no line 999"),
    ).toBeTruthy();
  });

  it("is not shown with so many lines that the page would stand still", async () => {
    answers[sourceUrl(2)] = () => json(200, source({ text: "\n".repeat(100_001) }));
    const { container } = open(`?in=api&source=${fileId(2)}&line=3`);
    const panel = await sourcePanel();
    expect(await within(panel).findByText("Too many lines to show")).toBeTruthy();
    expect(within(panel).getByRole("link", { name: /Open on GitHub/ })).toBeTruthy();
    expect(container.querySelector(".dm-text")).toBeNull();
  });

  it("closes with Back too", async () => {
    open(`?in=api&file=${fileId(2)}`);
    fireEvent.click(await screen.findByRole("link", { name: "Read the source" }));
    await sourcePanel();
    act(() => window.history.back());
    await waitFor(() => expect(screen.queryByRole("region", { name: /^Source of/ })).toBeNull());
  });

  it("is asked for once for several references of a file", async () => {
    open(`?in=api&file=${fileId(2)}&source=${fileId(2)}&line=1`);
    const panel = await sourcePanel();
    await within(panel).findByText(/line 1 is marked/);
    fireEvent.click(
      await within(await section("Symbols")).findByRole("link", { name: "lines 2-4" }),
    );
    expect(await within(panel).findByText(/lines 2 to 4 are marked/)).toBeTruthy();
    expect(calls.filter((path) => path === sourceUrl(2))).toHaveLength(1);
  });

  it("is asked for again once it was closed: the repository may be private by now", async () => {
    open(`?in=api&file=${fileId(2)}`);
    fireEvent.click(await screen.findByRole("link", { name: "Read the source" }));
    await within(await sourcePanel()).findByText("4 lines");
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("region", { name: /^Source of/ })).toBeNull());
    answers[sourceUrl(2)] = () => json(410, { error: { code: "SOURCE_UNAVAILABLE" } });
    fireEvent.click(screen.getByRole("link", { name: "Read the source" }));
    expect(await within(await sourcePanel()).findByText("Source unavailable")).toBeTruthy();
    expect(document.querySelector(".dm-text")).toBeNull();
  });

  it("is text and nothing else", async () => {
    const { container } = open(`?in=api&source=${fileId(2)}&line=3`);
    const panel = await sourcePanel();
    await within(panel).findByText(/line 3 is marked/);
    const code = panel.querySelector(".dm-text")!;
    // Everything in it is text, a mark, or the name of a character that cannot be seen.
    expect(
      [...code.querySelectorAll("*")].map(({ tagName, className }) => `${tagName} ${className}`),
    ).toEqual(["MARK ", "SPAN dm-unseen", "SPAN dm-unseen"]);
    expect(code.textContent).toBe(SOURCE.replace("\u202e", "U+202E").replace("\u0007", "U+0007"));
    expect(container.querySelector("script, img, iframe")).toBeNull();
    expect([...panel.querySelectorAll("a")]).toHaveLength(1);
    expect(document.title).toContain("octo/hello");
  });

  it("shows the name of the file as text too", async () => {
    answers[sourceUrl(2)] = () => json(200, source({ path: `api/${HOSTILE}` }));
    const { container } = open(`?in=api&source=${fileId(2)}`);
    const panel = await sourcePanel();
    expect(await within(panel).findByText(/onerror=alert\(1\)>\\u\{202e\}\.ts/)).toBeTruthy();
    expect(container.querySelector("img")).toBeNull();
    expect(within(panel).getByRole("link").getAttribute("href")).toContain("/api/%3Cimg%20src%3Dx");
  });

  it("warns if it is not what was analyzed, and only then", async () => {
    answers[sourceUrl(2)] = () => json(200, source({ matches: false }));
    open(`?in=api&source=${fileId(2)}`);
    expect(await screen.findByText(/line numbers may be off/)).toBeTruthy();
    cleanup();
    answers[sourceUrl(2)] = () => json(200, source());
    open(`?in=api&source=${fileId(2)}`);
    await within(await sourcePanel()).findByText("4 lines");
    expect(screen.queryByText(/line numbers may be off/)).toBeNull();
  });

  it("can be empty", async () => {
    answers[sourceUrl(2)] = () => json(200, source({ text: "" }));
    open(`?in=api&source=${fileId(2)}&line=3`);
    expect(await screen.findByText("This file is empty.")).toBeTruthy();
  });

  it.each([
    [404, "NOT_FOUND", "Not found", false, false],
    [410, "SOURCE_UNAVAILABLE", "Source unavailable", false, false],
    [422, "SOURCE_NOT_TEXT", "Not shown as text", false, true],
    [422, "SOURCE_TOO_LARGE", "Too large to show", false, true],
    [429, "SOURCE_LIMIT_REACHED", "Too many files in a short time", true, true],
    [503, "SOURCE_BUSY", "Busy", true, true],
    [503, "GITHUB_NOT_CONFIGURED", "No connection to GitHub", true, true],
    [503, "GITHUB_RATE_LIMITED", "GitHub's limit is reached", true, true],
    [503, "GITHUB_UNAVAILABLE", "GitHub did not answer", true, true],
    [503, "SOURCE_OFFLINE", "The source could not be loaded", true, true],
    [500, "<b>unheard</b>", "The source could not be loaded", true, true],
  ])("%i %s: %s", async (status, code, title, retry, onGitHub) => {
    answers[sourceUrl(2)] = () => json(status, { error: { code } });
    open(`?in=api&source=${fileId(2)}`);
    const panel = await sourcePanel();
    expect(await within(panel).findByText(title)).toBeTruthy();
    await waitFor(() => expect(panel.textContent).toContain("api/a.ts"));
    expect(within(panel).queryByRole("link", { name: /Open on GitHub/ }) !== null).toBe(onGitHub);
    const again = within(panel).queryByRole("button", { name: "Try again" });
    expect(again !== null).toBe(retry);
    expect(panel.textContent).not.toContain("unheard");

    // The map is still there, and the source comes with the next try.
    expect(document.querySelector(".react-flow")).toBeTruthy();
    if (again) {
      answers[sourceUrl(2)] = () => json(200, source());
      fireEvent.click(again);
      expect(await within(panel).findByText("4 lines")).toBeTruthy();
    }
  });

  it("covers a narrow screen: nothing behind it can be reached", async () => {
    wide = false;
    const { container } = open(`?in=api&file=${fileId(2)}&source=${fileId(2)}`);
    const panel = await sourcePanel();
    await within(panel).findByText("4 lines");
    const reachable = [...container.querySelectorAll("a, button, input")].filter(
      (one) => !one.closest("[inert]") && !panel.contains(one),
    );
    expect(reachable.map((one) => one.outerHTML)).toEqual([]);
  });
});

describe("the files around one file", () => {
  const near = (steps: number) => `${BASE}/neighbors?file=${fileId(2)}&depth=${steps}`;

  beforeEach(() => {
    const nodes = [
      { id: fileId(2), path: "api/a.ts", depth: 0, unresolved: 2 },
      { id: fileId(3), path: "lib/b.ts", depth: 1, unresolved: 0 },
      { id: fileId(4), path: "lib/c.ts", depth: 2, unresolved: 0 },
    ];
    const edges = [edge(0, 1, "IMPORTS", { detected: 1 }), edge(1, 2, "CALLS", { inferred: 2 })];
    const answer = { commitSha: "a".repeat(40), truncated: false };
    answers[near(1)] = () =>
      json(200, { ...answer, depth: 1, nodes: nodes.slice(0, 2), edges: edges.slice(0, 1) });
    answers[near(2)] = () => json(200, { ...answer, depth: 2, nodes, edges, truncated: true });
  });

  it("are drawn around it, step by step, and lead back", async () => {
    open(`?in=api&file=${fileId(2)}`);
    fireEvent.click(await screen.findByRole("link", { name: "Show neighbors" }));
    expect(
      await screen.findByRole("button", { name: /^File api\/a\.ts, Start, uses 1/ }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: /^File lib\/b\.ts, 1 step away/ })).toBeTruthy();
    expect(address().get("around")).toBe(fileId(2));
    expect(screen.queryByRole("link", { name: "Show neighbors" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "2 steps" }));
    expect(
      await screen.findByRole("button", { name: /^File lib\/c\.ts, 2 steps away/ }),
    ).toBeTruthy();
    expect(address().get("steps")).toBe("2");
    expect(screen.getByRole("note").textContent).toContain("the nearest were loaded");
    expect(document.querySelectorAll(".react-flow__edge")).toHaveLength(2);

    fireEvent.click(screen.getByRole("link", { name: "Back to api" }));
    expect(await screen.findByRole("button", { name: /^File a\.ts/ })).toBeTruthy();
    expect(address().get("around")).toBeNull();
  });

  it("are the same in the list", async () => {
    open(`?in=api&view=list&around=${fileId(2)}&steps=2`);
    const list = await screen.findByRole("list", { name: /Folders and files in/ });
    expect(
      within(list)
        .getAllByRole("button", { name: /^File / })
        .map((one) => one.textContent),
    ).toEqual(["api/a.ts", "lib/b.ts", "lib/c.ts"]);
    expect(within(list).getByText("2 steps away")).toBeTruthy();
  });
});

describe("the part of the map that is seen", () => {
  const place = () => document.querySelector<HTMLElement>(".react-flow__viewport")!.style.transform;

  beforeEach(() => {
    // A wide window, and a reader who wants no motion: the map is there at once.
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 400, 300),
    );
    serveGraph(
      graph({
        within: "api",
        nodes: Array.from({ length: 40 }, (_, i) => file(`api/${i}.ts`, i + 20)),
        edges: Array.from({ length: 39 }, (_, i) => edge(i, i + 1, "IMPORTS", { detected: 1 })),
      }),
    );
    for (const n of [20, 59]) serveFile(detailsOf(n, `api/${n - 20}.ts`));
  });
  afterEach(() => vi.restoreAllMocks());

  it("follows a selection that is far away, but no filter", async () => {
    open(`?in=api&file=${fileId(20)}`);
    await screen.findByRole("button", { name: /^File 39\.ts/ });
    fireEvent.click(screen.getByRole("button", { name: "Tree" }));
    const first = place();
    const tree = await screen.findByRole("navigation", { name: "Folders and files" });
    fireEvent.click(await within(tree).findByRole("link", { name: "39.ts" }));
    await waitFor(() => expect(place()).not.toBe(first));

    // The reader zooms out, to less than what following a selection would choose.
    // In the smaller window the box counts as not seen.
    vi.mocked(Element.prototype.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 4, 3));
    const revealed = place();
    for (let i = 0; i < 4; i += 1) {
      fireEvent.click(screen.getByRole("button", { name: /zoom out/i }));
    }
    await waitFor(() => expect(place()).not.toBe(revealed));
    const second = place();
    fireEvent.click(screen.getByRole("checkbox", { name: "Calls" }));
    await settled();
    expect(place()).toBe(second);
  });
});

describe("the tree", () => {
  it("can be skipped with the keyboard", async () => {
    open("?in=api");
    await screen.findByRole("button", { name: /^File a\.ts/ });
    fireEvent.click(screen.getByRole("button", { name: "Tree" }));
    fireEvent.click(screen.getByRole("button", { name: "Skip the tree" }));
    expect(document.activeElement).toBe(screen.getByRole("region", { name: "Map of api" }));
  });

  it("is open where the reader is, and opens and closes without moving the map", async () => {
    open(`?in=api&file=${fileId(2)}`);
    fireEvent.click(await screen.findByRole("button", { name: "Tree" }));
    const tree = await screen.findByRole("navigation", { name: "Folders and files" });
    const current = await within(tree).findByRole("link", { name: "a.ts" });
    expect(current.getAttribute("aria-current")).toBe("true");
    expect(within(tree).queryByRole("link", { name: "b.ts" })).toBeNull();

    const toggle = within(tree).getByRole("button", { name: "Contents of lib" });
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    // Whoever walks through the tree with the keyboard stays there.
    const lib = within(tree).getByRole("link", { name: "lib" });
    lib.focus();
    fireEvent.click(lib);
    await screen.findByRole("button", { name: /^File b\.ts/ });
    await settled();
    expect(document.activeElement).toBe(lib);
    fireEvent.click(within(tree).getByRole("link", { name: "api" }));
    const other = await within(tree).findByRole("link", { name: "b.ts" });
    expect(address().get("in")).toBe("api");
    fireEvent.click(other);
    expect(address().get("in")).toBe("lib");
    expect(address().get("file")).toBe(fileId(3));
    fireEvent.click(toggle);
    expect(within(tree).queryByRole("link", { name: "b.ts" })).toBeNull();
  });
});
