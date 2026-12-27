// @vitest-environment jsdom

import type {
  AnalysisParseSummary,
  AnalysisRelation,
  AnalysisRelationSummary,
  AnalysisRun,
  AnalysisSymbol,
} from "@devmirror/shared";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ANALYSIS_ERROR_CODES } from "../../api/src/analysis/errors";
import { Analyses, POLL_INTERVAL_MS, REQUEST_TIMEOUT_MS } from "./Analyses";
import {
  displayText,
  failureMessage,
  parseSummary,
  relationSummary,
  requestErrorMessage,
  unresolvedLines,
} from "./analysis-text";
import { CSRF_HEADER, setCsrfToken } from "./api";

const TOKEN = "test-csrf-value-not-a-secret";
const RUN = "00000000-0000-4000-8000-000000000001";
const REPOSITORY = "00000000-0000-4000-8000-000000000002";

function run(overrides: Partial<AnalysisRun> = {}): AnalysisRun {
  return {
    id: RUN,
    repositoryId: null,
    name: "octo/hello",
    status: "PENDING",
    stage: null,
    commitSha: null,
    branch: null,
    engineVersion: null,
    starts: 0,
    errorCode: null,
    retryAt: null,
    summary: null,
    reused: false,
    resultId: RUN,
    retryable: false,
    cancelRequested: false,
    createdAt: "2026-12-22T00:00:00.000Z",
    completedAt: null,
    ...overrides,
  };
}

const FILE = "00000000-0000-4000-8000-000000000003";
const file = { id: FILE, language: "typescript", sizeBytes: 1, lineCount: 1, generated: false };
const parsed = (overrides: Partial<AnalysisParseSummary["files"]> = {}): AnalysisParseSummary => ({
  files: {
    parsed: 1,
    partial: 0,
    skipped: 0,
    timed_out: 0,
    too_complex: 0,
    limit_reached: 0,
    not_parsed: 0,
    ...overrides,
  },
  symbols: 1234,
  skippedNames: 0,
});

const none = { detected: 0, inferred: 0, uncertain: 0 };
const related = (overrides: Partial<AnalysisRelationSummary> = {}): AnalysisRelationSummary => ({
  files: { resolved: 3, limit_reached: 0, timed_out: 0 },
  types: {
    IMPORTS: { detected: 1_000, inferred: 2, uncertain: 0 },
    RE_EXPORTS: none,
    CALLS: { detected: 234, inferred: 1, uncertain: 4 },
    EXTENDS: none,
    IMPLEMENTS: none,
    HANDLES: none,
  },
  packages: 1,
  routes: 2,
  calls: { resolved: 300, ambiguous: 2, external: 1_500, unresolved: 70 },
  unresolved: {},
  ...overrides,
});

const completed = (files = 1, parse?: AnalysisParseSummary, relations?: AnalysisRelationSummary) =>
  run({
    status: "COMPLETED",
    repositoryId: REPOSITORY,
    commitSha: "a".repeat(40),
    summary: {
      entries: 5,
      directories: 2,
      files,
      caseCollisions: 0,
      extractedBytes: 1,
      commitVerified: true,
      skipped: { binary: 3, symlink: 0 },
      ...(parse && { parse }),
      ...(relations && { relations }),
    },
  });

let runs: AnalysisRun[];
let calls: { method: string; path: string; init: RequestInit & { headers: Headers } }[];
let answers: Record<string, () => Response | Promise<Response>>;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  runs = [];
  calls = [];
  answers = {};
  setCsrfToken(TOKEN);
  vi.stubGlobal("fetch", async (path: string, init: RequestInit & { headers: Headers }) => {
    const method = init.method ?? "GET";
    calls.push({ method, path, init });
    const answer = answers[`${method} ${path}`];

    if (answer) return answer();
    if (`${method} ${path}` === "GET /api/v1/analysis") return json(200, { runs });
    throw new Error(`Unexpected request ${method} ${path}`);
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  setCsrfToken(undefined);
});

/** Fake timers for AbortSignal.timeout too, which vitest does not replace. */
function useFakeTimeouts(): void {
  vi.useFakeTimers();
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException("timeout", "TimeoutError")), ms);
    return controller.signal;
  });
}

/** Never answers; ends only when the page gives the request up, as fetch does. */
const stalled = (init: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    init.signal?.addEventListener("abort", () => reject(init.signal?.reason as Error));
  });

const lists = () => calls.filter((call) => call.path === "/api/v1/analysis").length;

describe("Analyses", () => {
  it("submits the typed repository with the CSRF value and shows the new run", async () => {
    render(<Analyses />);
    await screen.findByText("No analyses yet.");
    answers["POST /api/v1/repositories"] = () => {
      runs = [run()];
      return json(202, { id: RUN });
    };
    fireEvent.change(screen.getByLabelText("Repository (owner/name)"), {
      target: { value: " octo/hello " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Analyze" }));

    expect(await screen.findByText("octo/hello")).toBeTruthy();
    const post = calls.find((call) => call.method === "POST")!;
    expect(post.init.body).toBe('{"name":"octo/hello"}');
    expect(post.init.headers.get(CSRF_HEADER)).toBe(TOKEN);
    expect(post.init.headers.get("Content-Type")).toBe("application/json");
  });

  it("clears the submitted text, but keeps what was typed meanwhile", async () => {
    render(<Analyses />);
    const input = screen.getByLabelText<HTMLInputElement>("Repository (owner/name)");
    const type = (value: string) => fireEvent.change(input, { target: { value } });
    answers["POST /api/v1/repositories"] = () => json(202, { id: RUN });
    type(" octo/hello ");
    fireEvent.click(screen.getByRole("button", { name: "Analyze" }));
    await waitFor(() => expect(input.value).toBe(""));

    let answer!: (response: Response) => void;
    answers["POST /api/v1/repositories"] = () => new Promise((resolve) => (answer = resolve));
    type("octo/hello");
    fireEvent.click(screen.getByRole("button", { name: "Analyze" }));
    type("octo/second");
    const before = lists();
    await act(async () => answer(json(202, { id: RUN })));
    await waitFor(() => expect(lists()).toBeGreaterThan(before));
    expect(input.value).toBe("octo/second");
  });

  it("disables Cancel and Delete while another request is under way", async () => {
    runs = [run({ status: "RUNNING" }), { ...completed(), id: REPOSITORY }];
    render(<Analyses />);
    await screen.findByRole("button", { name: "Cancel" });
    let answer!: (response: Response) => void;
    answers["POST /api/v1/repositories"] = () => new Promise((resolve) => (answer = resolve));
    const disabled = () =>
      ["Cancel", "Delete repository"].map(
        (name) => screen.getByRole<HTMLButtonElement>("button", { name }).disabled,
      );
    expect(disabled()).toEqual([false, false]);
    fireEvent.change(screen.getByLabelText("Repository (owner/name)"), {
      target: { value: "octo/hello" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Analyze" }));
    expect(disabled()).toEqual([true, true]);
    await act(async () => answer(json(202, { id: RUN })));
    await waitFor(() => expect(disabled()).toEqual([false, false]));
  });

  it("shows a fixed message for a refused submit, and keeps the text", async () => {
    render(<Analyses />);
    answers["POST /api/v1/repositories"] = () =>
      json(409, { error: { code: "ANALYSIS_ACTIVE", message: "<b>from the server</b>" } });
    const input = screen.getByLabelText<HTMLInputElement>("Repository (owner/name)");
    fireEvent.change(input, { target: { value: "octo/hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Analyze" }));

    expect((await screen.findByRole("alert")).textContent).toContain("still running");
    expect(input.value).toBe("octo/hello");
  });

  it("polls every 2 s while a run is active, and stops when it is over", async () => {
    vi.useFakeTimers();
    runs = [run({ status: "RUNNING", stage: "SCANNING" })];
    render(<Analyses />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByText(/Scanning files/)).toBeTruthy();

    runs = [completed()];
    await act(() => vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS));
    expect(screen.getByText(/^Completed/)).toBeTruthy();
    expect(screen.getByText("3 skipped: binary")).toBeTruthy();
    const before = lists();
    await act(() => vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 5));
    expect(lists()).toBe(before);
  });

  it("shows answers that take longer than the poll interval, one request at a time", async () => {
    vi.useFakeTimers();
    let open = 0;
    let most = 0;
    let current = run({ status: "RUNNING" });
    vi.stubGlobal("fetch", async () => {
      most = Math.max(most, (open += 1));
      const answer = current;
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS + 500));
      open -= 1;
      return json(200, { runs: [answer] });
    });
    render(<Analyses />);
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    expect(screen.getByText(/Contacting GitHub/)).toBeTruthy();
    current = completed();
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(screen.getByText(/^Completed/)).toBeTruthy();
    expect(most).toBe(1);
  });

  it("gives up a stalled action, so its buttons work again", async () => {
    useFakeTimeouts();
    runs = [run({ status: "RUNNING" })];
    render(<Analyses />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    answers[`POST /api/v1/analysis/${RUN}/cancel`] = () => stalled(calls.at(-1)!.init);
    const cancel = () => screen.getByRole<HTMLButtonElement>("button", { name: "Cancel" });
    fireEvent.click(cancel());
    await act(() => vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS - 100));
    expect(cancel().disabled).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(screen.getByRole("alert").textContent).toContain("The request failed");
    expect(cancel().disabled).toBe(false);
  });

  it("gives up a stalled list request and recovers with the next one", async () => {
    useFakeTimeouts();
    answers["GET /api/v1/analysis"] = () => stalled(calls.at(-1)!.init);
    render(<Analyses />);
    await act(() => vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS + 100));
    expect(screen.getByRole("alert").textContent).toContain("Trying again");
    delete answers["GET /api/v1/analysis"];
    await act(() => vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("No analyses yet.")).toBeTruthy();
  });

  it("gives up a stalled files request with a message", async () => {
    useFakeTimeouts();
    runs = [completed()];
    render(<Analyses />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    answers[`GET /api/v1/analysis/${RUN}/files?page=1`] = () => stalled(calls.at(-1)!.init);
    fireEvent.click(screen.getByRole("button", { name: "Show files" }));
    await act(() => vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS - 100));
    expect(screen.getByText("Loading files...")).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(screen.queryByText("Loading files...")).toBeNull();
    expect(screen.getByRole("alert").textContent).toBe("The files could not be loaded.");
  });

  it("ignores a poll answered after the newer refresh of an action", async () => {
    vi.useFakeTimers();
    runs = [run({ status: "RUNNING" })];
    render(<Analyses />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    const pending: ((response: Response) => void)[] = [];
    answers["GET /api/v1/analysis"] = () => new Promise((resolve) => pending.push(resolve));
    answers[`POST /api/v1/analysis/${RUN}/cancel`] = () => json(202, { id: RUN });
    await act(() => vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(pending).toHaveLength(2);
    const answer = (index: number, status: AnalysisRun["status"]) =>
      act(async () => pending[index]!(json(200, { runs: [run({ status })] })));
    await answer(1, "CANCELLED");
    expect(screen.getByText("Cancelled")).toBeTruthy();
    await answer(0, "RUNNING");
    expect(screen.getByText("Cancelled")).toBeTruthy();
  });

  it("cancels an active run", async () => {
    runs = [run({ status: "RUNNING" })];
    render(<Analyses />);
    answers[`POST /api/v1/analysis/${RUN}/cancel`] = () => {
      runs = [run({ status: "RUNNING", cancelRequested: true })];
      return json(202, { id: RUN });
    };
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(await screen.findByText(/Cancelling/)).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Cancel" }).disabled).toBe(true);
  });

  it("deletes a repository only after a confirmation", async () => {
    runs = [completed()];
    render(<Analyses />);
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    answers[`DELETE /api/v1/repositories/${REPOSITORY}`] = () => {
      runs = [];
      return json(202, { id: REPOSITORY });
    };
    const button = await screen.findByRole("button", { name: "Delete repository" });
    fireEvent.click(button);
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);

    confirm.mockReturnValue(true);
    fireEvent.click(button);
    expect(await screen.findByText("No analyses yet.")).toBeTruthy();
  });

  it("shows paths as text, with deceptive characters written out, page by page", async () => {
    runs = [completed(150)];
    const page = (number: number, path: string) => () =>
      json(200, {
        page: number,
        pageSize: 100,
        files: [{ ...file, id: String(number), path, parseStatus: "parsed" }],
      });
    answers[`GET /api/v1/analysis/${RUN}/files?page=1`] = page(1, "<img src=x>/\u202Egpj.ts");
    answers[`GET /api/v1/analysis/${RUN}/files?page=2`] = page(2, "second.ts");
    const { container } = render(<Analyses />);
    fireEvent.click(await screen.findByRole("button", { name: "Show files" }));

    const path = await screen.findByText("<img src=x>/\\u{202e}gpj.ts");
    // Repeated spaces in a path stay visible.
    expect(path.className).toBe("whitespace-pre-wrap");
    expect(container.querySelector("img")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Next page of files" }));
    expect(screen.queryByText(/gpj\.ts/)).toBeNull();
    await waitFor(() => expect(screen.getByText("second.ts")).toBeTruthy());
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Next page of files" }).disabled,
    ).toBe(true);
  });
});

describe("Symbols", () => {
  const symbol = (overrides: Partial<AnalysisSymbol> = {}): AnalysisSymbol => ({
    id: FILE,
    kind: "function",
    name: "a",
    qualifiedName: "a",
    startLine: 1,
    endLine: 1,
    exported: false,
    ...overrides,
  });
  const symbolsPath = (page: number) =>
    `GET /api/v1/analysis/${RUN}/symbols?file=${FILE}&page=${page}`;
  const symbolsPage = (page: number, total: number, symbols: AnalysisSymbol[]) => () =>
    json(200, { page, pageSize: 100, parseStatus: "parsed", total, symbols });

  /** The page with the files of one completed run shown. */
  async function open(parseStatus: string | null, parse?: AnalysisParseSummary) {
    runs = [completed(1, parse)];
    answers[`GET /api/v1/analysis/${RUN}/files?page=1`] = () =>
      json(200, { page: 1, pageSize: 100, files: [{ ...file, path: "src/a.ts", parseStatus }] });
    const result = render(<Analyses />);
    fireEvent.click(await screen.findByRole("button", { name: "Show files" }));
    await screen.findByText("src/a.ts");
    return result;
  }
  const clickFile = () => fireEvent.click(screen.getByRole("button", { name: "src/a.ts" }));

  it("a click on a file shows its symbols, kinds and lines; another click hides them", async () => {
    answers[symbolsPath(1)] = symbolsPage(1, 2, [
      symbol({ kind: "type_alias", qualifiedName: "Store.Key", exported: true }),
      // A letter that is invisible, and allowed in a name.
      symbol({ qualifiedName: "pay\u3164", startLine: 3, endLine: 9 }),
    ]);
    const { container } = await open("parsed", parsed());
    expect(calls.some(({ path }) => path.includes("/symbols"))).toBe(false);
    clickFile();
    await screen.findByText("2 symbols detected");
    const cells = [...container.querySelectorAll("table table tbody tr")].map((row) =>
      [...row.children].map((cell) => cell.textContent),
    );
    expect(cells).toEqual([
      ["Store.Key", "type alias", "yes", "1"],
      ["pay\\u{3164}", "function", "-", "3-9"],
    ]);
    clickFile();
    expect(screen.queryByText("2 symbols detected")).toBeNull();
  });

  it("pages through the symbols of a large file", async () => {
    answers[symbolsPath(1)] = symbolsPage(1, 101, [symbol({ qualifiedName: "first" })]);
    answers[symbolsPath(2)] = symbolsPage(2, 101, [symbol({ qualifiedName: "last" })]);
    await open("parsed", parsed());
    clickFile();
    await screen.findByText("first");
    const next = () =>
      screen.getByRole<HTMLButtonElement>("button", { name: "Next page of symbols" });
    fireEvent.click(next());
    expect(screen.queryByText("first")).toBeNull();
    expect(await screen.findByText("last")).toBeTruthy();
    expect(next().disabled).toBe(true);
  });

  it.each<[string | null, AnalysisParseSummary | undefined, RegExp, boolean]>([
    ["parsed", parsed(), /^The file was parsed\.$/, true],
    ["partial", parsed(), /syntax errors, so symbols may be missing/, true],
    ["limit_reached", parsed(), /only its first symbols were recorded/, true],
    ["skipped", parsed(), /is generated, so it was not parsed/, false],
    ["timed_out", parsed(), /took too long.*can vary between runs/, false],
    ["too_complex", parsed(), /nested too deeply or needs too much memory/, false],
    ["not_parsed", parsed(), /^The file was not parsed/, false],
    [null, parsed(), /JavaScript and TypeScript files only/, false],
    [null, undefined, /^This result was analyzed before symbols were supported\.$/, false],
  ])("says what became of a file (%s), and asks only if it can have symbols", async (...row) => {
    const [status, parse, text, asks] = row;
    answers[symbolsPath(1)] = symbolsPage(1, 0, []);
    await open(status, parse);
    const before = screen.queryAllByText(text).length;
    clickFile();
    expect(screen.getAllByText(text)).toHaveLength(before + 1);
    if (asks) await screen.findByText("No symbols detected");
    expect(calls.some(({ path }) => path.includes("/symbols"))).toBe(asks);
  });

  it("gives up the request of a file that is closed again", async () => {
    let signal: AbortSignal | null | undefined;
    answers[symbolsPath(1)] = () => {
      signal = calls.at(-1)!.init.signal;
      return stalled(calls.at(-1)!.init);
    };
    await open("parsed", parsed());
    clickFile();
    await screen.findByText("Loading symbols...");
    expect(signal!.aborted).toBe(false);
    clickFile();
    expect(signal!.aborted).toBe(true);
  });

  it("says so if the symbols cannot be loaded", async () => {
    answers[symbolsPath(1)] = () => json(404, { error: { code: "NOT_FOUND" } });
    await open("parsed", parsed());
    clickFile();
    expect((await screen.findByRole("alert")).textContent).toBe("The symbols could not be loaded.");
  });
});

describe("Relationships", () => {
  const listPath = (direction: "in" | "out", page = 1) =>
    `GET /api/v1/analysis/${RUN}/relations?file=${FILE}&direction=${direction}&type=IMPORTS,RE_EXPORTS&page=${page}`;
  const end = (path: string) => ({ fileId: FILE, path, symbol: null });
  const relation = (overrides: Partial<AnalysisRelation> = {}): AnalysisRelation => ({
    type: "IMPORTS",
    method: "relative",
    confidence: "detected",
    group: null,
    typeOnly: false,
    count: 1,
    source: end("src/a.ts"),
    target: { kind: "file", ...end("src/b.ts") },
    evidence: { fileId: "a", path: "src/a.ts", startLine: 1, endLine: 1 },
    ...overrides,
  });
  const list =
    (relations: AnalysisRelation[], total = relations.length, page = 1) =>
    () =>
      json(200, { commitSha: "a".repeat(40), page, pageSize: 100, total, relations });

  async function open(summary: AnalysisRun, overrides: object = {}) {
    runs = [summary];
    answers[`GET /api/v1/analysis/${RUN}/files?page=1`] = () =>
      json(200, {
        page: 1,
        pageSize: 100,
        files: [
          {
            ...file,
            path: "src/a.ts",
            parseStatus: "skipped",
            referenceStatus: "resolved",
            referenceCounts: {},
            ...overrides,
          },
        ],
      });
    render(<Analyses />);
    fireEvent.click(await screen.findByRole("button", { name: "Show files" }));
    fireEvent.click(await screen.findByRole("button", { name: "src/a.ts" }));
  }
  const rows = async (name: string) =>
    waitFor(() => {
      const found = [...screen.getByRole("region", { name }).querySelectorAll("li")];
      expect(found.length).toBeGreaterThan(0);
      return found.map((row) => row.textContent);
    });

  it("lists what a file imports and which files use it, with how sure that is", async () => {
    answers[listPath("out")] = list([
      relation({ count: 2, evidence: { fileId: "a", path: "src/a.ts", startLine: 3, endLine: 5 } }),
      relation({ type: "RE_EXPORTS", confidence: "inferred" }),
      relation({ typeOnly: true, target: { kind: "package", name: "@scope/kit" } }),
      relation({ target: { kind: "file", ...end("<img src=x>/\u202egpj.ts") } }),
    ]);
    answers[listPath("in")] = list([relation({ source: end("src/user.ts") })]);
    await open(completed(1, parsed(), related()), {
      referenceCounts: {
        import_not_found: 1,
        call_undeclared: 2,
        call_not_found: 1,
        call_builtin: 9,
      },
    });
    expect(await rows("Imports")).toEqual([
      "src/b.ts 2 times, detected, line 3-5",
      "src/b.ts re-export, inferred, line 1",
      "@scope/kit external, types only, detected, line 1",
      "<img src=x>/\\u{202e}gpj.ts detected, line 1",
    ]);
    expect(await rows("Used by")).toEqual(["src/user.ts detected, line 1"]);
    expect(document.querySelector("img")).toBeNull();
    // Built-in functions are known: they are not among what was not resolved.
    const unresolved = screen.getByText("Not resolved in this file").nextElementSibling!;
    expect([...unresolved.children].map((line) => line.textContent)).toEqual([
      "1 import of a file that was not found or not analyzed",
      "3 calls of an unknown name",
    ]);
  });

  it("pages through both lists on their own", async () => {
    answers[listPath("out")] = list([]);
    answers[listPath("in")] = list([relation({ source: end("first.ts") })], 101);
    answers[listPath("in", 2)] = list([relation({ source: end("last.ts") })], 101, 2);
    await open(completed(1, parsed(), related()));
    await screen.findByText("No imports detected");
    fireEvent.click(
      await screen.findByRole("button", { name: "Next page of files that use this one" }),
    );
    expect(await screen.findByText("last.ts")).toBeTruthy();
    expect(screen.queryByText("first.ts")).toBeNull();
    expect(screen.queryByRole("button", { name: "Next page of imports" })).toBeNull();
  });

  it("a file that was not looked at can still be used by others", async () => {
    answers[listPath("in")] = list([relation({ source: end("src/user.ts") })]);
    await open(completed(1, parsed(), related()), { referenceStatus: null, referenceCounts: null });
    expect(await rows("Used by")).toHaveLength(1);
    expect(screen.queryByText("Imports")).toBeNull();
  });

  it("says so if a list cannot be loaded", async () => {
    answers[listPath("out")] = () => json(500, {});
    answers[listPath("in")] = () => json(500, {});
    await open(completed(1, parsed(), related()));
    await waitFor(() =>
      expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toEqual([
        "The imports could not be loaded.",
        "The files that use this one could not be loaded.",
      ]),
    );
  });

  it("an older result says that relationships were not supported yet, and asks for none", async () => {
    await open(completed(1, parsed()), { referenceStatus: null, referenceCounts: null });
    const text = "This result was analyzed before relationships were supported.";
    // Once for the run and once for the file.
    expect(screen.getAllByText(text)).toHaveLength(2);
    expect(calls.some(({ path }) => path.includes("/relations"))).toBe(false);
  });

  it("loads the files again when another result takes the place of the shown one", async () => {
    answers[listPath("out")] = list([]);
    answers[listPath("in")] = list([]);
    await open({ ...completed(1, parsed(), related()), reused: true });
    await screen.findByText("No imports detected");
    const files = () => calls.filter(({ path }) => path.includes("/files")).length;
    expect(files()).toBe(1);
    runs = [
      { ...runs[0]!, resultId: REPOSITORY },
      { ...run(), id: REPOSITORY, name: "octo/other" },
    ];
    answers["POST /api/v1/repositories"] = () => json(202, { id: REPOSITORY });
    fireEvent.change(screen.getByLabelText("Repository (owner/name)"), {
      target: { value: "octo/other" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Analyze" }));
    await waitFor(() => expect(files()).toBe(2));
    // The IDs of the old files lead nowhere any more, so none stays open.
    expect(screen.queryByText("No imports detected")).toBeNull();
  });

  it("offers to analyze again only where that may help, and shows a refusal", async () => {
    runs = [
      { ...completed(1, parsed({ timed_out: 1 }), related()), retryable: true },
      { ...completed(1, parsed(), related()), id: REPOSITORY },
    ];
    render(<Analyses />);
    const button = await screen.findByRole("button", { name: "Analyze again" });
    expect(screen.getAllByText(/This result stays until the new one is complete/)).toHaveLength(1);
    answers[`POST /api/v1/analysis/${RUN}/again`] = () =>
      json(409, { error: { code: "ANALYSIS_COMPLETE" } });
    fireEvent.click(button);
    expect((await screen.findByRole("alert")).textContent).toMatch(/would find nothing more/);
    const post = calls.find(({ method }) => method === "POST")!;
    expect(post.init.headers.get(CSRF_HEADER)).toBe(TOKEN);
  });
});

describe("texts", () => {
  it("sums up the relationships, and keeps external calls apart from unresolved ones", () => {
    const lines = (relations?: AnalysisRelationSummary) =>
      relationSummary(completed(1, parsed(), relations).summary!);
    expect(lines()).toEqual(["This result was analyzed before relationships were supported."]);
    expect(lines(related())).toEqual([
      "1,241 relationships: 1,234 detected, 3 inferred, 4 uncertain",
      "Calls: 300 resolved, 2 ambiguous, 1,500 external or built-in, 70 unresolved",
      "1 external package, 2 routes",
    ]);
    expect(
      lines(related({ files: { resolved: 0, limit_reached: 1, timed_out: 2 } })).slice(3),
    ).toEqual([
      "1 file with more relationships than the limit",
      "2 files not completely resolved: the time was over",
    ]);
    expect(lines(related({ files: { resolved: 0, limit_reached: 0, timed_out: 0 } }))).toEqual([]);
  });

  it("adds up the reasons that share a text, and never shows unknown ones", () => {
    expect(
      unresolvedLines({
        call_undeclared: 1,
        call_not_found: 2,
        import_limit: 1,
        call_limit: 2,
        x: 1,
      }),
    ).toEqual([
      "3 calls of an unknown name",
      "1 import not looked at: a limit was reached",
      "2 calls not looked at: a limit was reached",
    ]);
  });

  const summaryLines = (parse?: AnalysisParseSummary) => parseSummary(completed(1, parse).summary!);

  it("sums up the parsing of a run, and never claims to have found everything", () => {
    expect(summaryLines()).toEqual(["This result was analyzed before symbols were supported."]);
    expect(summaryLines(parsed({ parsed: 0 }))).toEqual([
      "No JavaScript or TypeScript files, so no symbols detected.",
    ]);
    expect(summaryLines(parsed())).toEqual([
      "1,234 symbols detected",
      "1 JavaScript and TypeScript file, 1 parsed completely",
    ]);
    const files = { partial: 2, skipped: 3, timed_out: 1, too_complex: 6, limit_reached: 7 };
    const all = { ...parsed({ ...files, not_parsed: 4 }), skippedNames: 5 };
    expect(summaryLines(all)).toEqual([
      "1,234 symbols detected",
      "24 JavaScript and TypeScript files, 1 parsed completely",
      "2 files with syntax errors: symbols may be missing",
      "3 files not parsed: generated",
      "1 file not parsed: took too long",
      "6 files not parsed: nested too deeply, or too much memory needed",
      "7 files only partly recorded: too many symbols",
      "4 files not parsed: a limit of the analysis was reached, or no usable answer",
      "5 declarations left out: a computed, quoted, numeric or too long name, or inside one of these",
      "Time-outs can vary between runs.",
    ]);
  });

  it("has a message for every error code of a run", () => {
    const generic = failureMessage({ errorCode: "NO_SUCH_CODE", retryAt: null });
    const missing = ANALYSIS_ERROR_CODES.filter(
      (code) => failureMessage({ errorCode: code, retryAt: null }) === generic,
    );
    // Says nothing more than the generic message on purpose.
    expect(missing).toEqual(["INTERNAL_ERROR"]);
  });

  it("names the time to try again for rate limits, and never shows unknown codes", () => {
    const retryAt = "2026-12-22T10:00:00.000Z";
    expect(failureMessage({ errorCode: "GITHUB_RATE_LIMITED", retryAt })).toContain(
      "Try again after",
    );
    expect(requestErrorMessage("DAILY_LIMIT_REACHED", retryAt)).toContain("Try again after");
    expect(requestErrorMessage("<script>")).toBe("The request failed. Please try again.");
    expect(requestErrorMessage("constructor")).toBe("The request failed. Please try again.");
  });

  it("writes out blanks that look like a plain space, but not the plain space", () => {
    expect(displayText("a\u00A0b\u2800c\u3000d  e")).toBe("a\\u{a0}b\\u{2800}c\\u{3000}d  e");
  });

  it("writes out control, zero-width and bidirectional characters only", () => {
    expect(displayText("a\u200Bb\u2066c\u0007\u2028")).toBe("a\\u{200b}b\\u{2066}c\\u{7}\\u{2028}");
    expect(displayText("a\u3164\uFE0F\\u{202e}")).toBe("a\\u{3164}\\u{fe0f}\\\\u{202e}");
    expect(displayText("src/été/日本語 (1).ts")).toBe("src/été/日本語 (1).ts");
  });
});

describe("the way to the project and to the map", () => {
  it("is offered for finished analyses only", async () => {
    runs = [completed(1, parsed(), related())];
    const { unmount } = render(<Analyses />);
    const link = await screen.findByRole("link", { name: "Open octo/hello" });
    expect(link.getAttribute("href")).toBe(`/project/${RUN}`);
    const map = screen.getByRole("link", { name: "Folder map of octo/hello" });
    expect(map.getAttribute("href")).toBe(`/map/${RUN}`);
    unmount();

    runs = [run({ status: "FAILED", errorCode: "SCAN_FAILED" })];
    render(<Analyses />);
    await screen.findByText("octo/hello");
    expect(screen.queryByRole("link")).toBeNull();
  });
});
