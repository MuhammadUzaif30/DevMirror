// @vitest-environment jsdom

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
import type { AnalysisRun, FlowDetail } from "@devmirror/shared";
import { App } from "../App";
import { CSRF_HEADER, setCsrfToken } from "../api";
import medislot from "../../samples/medislot.sample.json";
import states from "../../samples/states.sample.json";

configure({ asyncUtilTimeout: 5_000 });
vi.setConfig({ testTimeout: 30_000 });

const RUN = "0b0e7a52-6f7b-4c38-9d5e-0d3b2f1c4a10";
const NEW_RUN = "2b0e7a52-6f7b-4c38-9d5e-0d3b2f1c4a10";
const REPOSITORY = "1b0e7a52-6f7b-4c38-9d5e-0d3b2f1c4a10";
const HOSTILE = "octo/<img src=x onerror=alert(1)>\u202e";
const BOOK = "fb17f0a92121b";
const BASE = `/api/v1/analysis/${RUN}`;
const PERSONAL = `/api/v1/repositories/${REPOSITORY}/personalization?analysis=${RUN}`;

const FOUND = { state: "ready", pages: 9, routes: 29, flows: 26, limited: false };
const run = (own: object = {}) =>
  ({
    id: RUN,
    repositoryId: REPOSITORY,
    name: "octo/hello",
    status: "COMPLETED",
    stage: null,
    errorCode: null,
    retryAt: null,
    cancelRequested: false,
    summary: { flows: FOUND },
    ...own,
  }) as unknown as AnalysisRun;

/** An answer of the API: a body, a status with a code, or nothing at all. */
type Answer = object | [status: number, code: string] | "offline";
let api: Record<string, Answer>;
let asked: { request: string; init: RequestInit }[];

const flows = medislot.flows as unknown as Record<string, FlowDetail>;

beforeEach(() => {
  asked = [];
  api = {
    "GET /api/v1/auth/me": { user: { displayName: "Ada" }, csrfToken: "csrf-value" },
    "GET /api/v1/health": { status: "ok", service: "api" },
    "GET /api/v1/analysis": { runs: [] },
    [`GET ${BASE}`]: run(),
    [`GET ${BASE}/overview`]: medislot.overview,
    [`GET ${BASE}/loose-ends`]: medislot.looseEnds,
    [`GET ${BASE}/start-here`]: medislot.startHere,
    [`GET ${PERSONAL}`]: { repositoryId: REPOSITORY, version: 2, items: [] },
    ...Object.fromEntries(
      Object.entries(flows).map(([id, flow]) => [`GET ${BASE}/flows/${id}`, flow]),
    ),
  };
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    const request = `${init.method} ${path}`;
    asked.push({ request, init });
    const answer = api[request] ?? [404, "NOT_FOUND"];
    if (answer === "offline") throw new TypeError("Failed to fetch");
    return Array.isArray(answer)
      ? new Response(JSON.stringify({ error: { code: answer[1] as string } }), {
          status: answer[0] as number,
        })
      : new Response(JSON.stringify(answer), { status: 200 });
  });
  localStorage.clear();
  localStorage.setItem("devmirror:overview-guide-seen", "1");
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  Element.prototype.scrollBy = () => undefined;
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: !query.includes("color-scheme"),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  setCsrfToken(undefined);
  window.history.replaceState(null, "", "/");
});

function open(search = "", id = RUN) {
  window.history.replaceState(null, "", `/project/${id}${search}`);
  return render(<App />);
}
const ready = () => screen.findByRole("tablist", { name: "Views of the project" });
const settle = () => act(async () => undefined);
const times = (request: string) => asked.filter((one) => one.request === request).length;
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

describe("a finished analysis", () => {
  it("opens with its real address, and leads to the folder map and back to the list", async () => {
    open();
    await ready();
    expect(screen.getByRole("heading", { name: "Hello" })).toBeTruthy();
    expect(document.title).toBe("Hello · DevMirror");
    const link = (name: string) => screen.getByRole("link", { name }).getAttribute("href");
    expect(link("Folder map")).toBe(`/map/${RUN}`);
    expect(link("Your projects")).toBe("/");
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
  });

  it("opens one request by its address, and Back leaves it", async () => {
    open(`?tab=flow&flow=${BOOK}`);
    await ready();
    await waitFor(() => expect(document.querySelector(".df-count")?.textContent).toMatch(/^1 of/));
    await settle();
    fireEvent.click(screen.getByRole("tab", { name: "Overview" }));
    expect(window.location.search).toBe("?tab=overview");
    act(() => window.history.back());
    await waitFor(() => expect(window.location.search).toBe(`?tab=flow&flow=${BOOK}`));
    expect(window.location.pathname).toBe(`/project/${RUN}`);
    expect(document.querySelector(".df-count")?.textContent).toMatch(/^1 of/);
  });

  it("shows a hostile name as plain text", async () => {
    api[`GET ${BASE}`] = run({ name: HOSTILE });
    open();
    await ready();
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.textContent).toBe("<img src=x onerror=alert(1)>\\u{202e}");
    expect(document.querySelector("img")).toBeNull();
  });

  it("shows the parts that were traced, with the reasons for the rest", async () => {
    api[`GET ${BASE}/overview`] = states.large.overview;
    api[`GET ${BASE}/loose-ends`] = { looseEnds: [], note: null };
    api[`GET ${BASE}/start-here`] = { files: [], rule: "" };
    open();
    await ready();
    const [reason] = states.large.overview.reasons;
    expect(screen.getByText(new RegExp(reason?.sentence.slice(0, 40) ?? "-"))).toBeTruthy();
  });

  it.each([
    ["unsupported", states.unsupported],
    ["empty", states.empty],
  ])("that is %s says why, and has the folder map", async (_state, { overview }) => {
    api[`GET ${BASE}/overview`] = overview;
    open();
    expect(await screen.findByText(overview.sentence)).toBeTruthy();
    expect(screen.queryByRole("tablist")).toBeNull();
    const link = screen.getByRole("link", { name: "Open the folder map" });
    expect(link.getAttribute("href")).toBe(`/map/${RUN}`);
    // There is nothing to load for it.
    expect(asked.some(({ request }) => request.includes("/flows/"))).toBe(false);
  });

  it("saves a note that is still being typed when the tab is closed", async () => {
    open();
    await ready();
    await settle();
    const models = within(screen.getByRole("region", { name: "Models" }));
    fireEvent.click(models.getByRole("button", { expanded: false }));
    fireEvent.click(models.getByRole("button", { name: /^User/ }));
    fireEvent.click(models.getByRole("button", { name: "Add a note" }));
    api[`PUT ${PERSONAL}`] = { repositoryId: REPOSITORY, version: 3, items: [] };
    fireEvent.change(models.getByRole("textbox", { name: "Note" }), {
      target: { value: "Not finished" },
    });
    fireEvent(window, new Event("pagehide"));
    await settle();
    const sent = asked.filter(({ request }) => request === `PUT ${PERSONAL}`);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.init.keepalive).toBe(true);
    expect(JSON.parse(sent[0]?.init.body as string)).toMatchObject({
      version: 2,
      items: [{ role: "model", note: "Not finished" }],
    });
  });

  it("saves a change with the version, repeats it after a 409, and keeps both", async () => {
    open();
    await ready();
    await settle();
    const models = within(screen.getByRole("region", { name: "Models" }));
    fireEvent.click(models.getByRole("button", { expanded: false }));
    fireEvent.click(models.getByRole("button", { name: /^User/ }));
    const theirs = {
      path: "",
      role: "model",
      position: null,
      size: null,
      color: "green",
      hidden: false,
      note: "",
    };
    // Another tab saved in between: what is known here is not the latest version.
    api[`PUT ${PERSONAL}`] = [409, "PERSONALIZATION_CHANGED"];
    api[`GET ${PERSONAL}`] = {
      repositoryId: REPOSITORY,
      version: 7,
      items: [{ ...theirs, path: "/", missing: true }],
    };
    const sent = () =>
      asked
        .filter(({ request }) => request === `PUT ${PERSONAL}`)
        .map(({ init }) => ({
          csrf: new Headers(init.headers).get(CSRF_HEADER),
          ...(JSON.parse(init.body as string) as { version: number; items: object[] }),
        }));
    const loaded = times(`GET ${PERSONAL}`);
    fireEvent.click(models.getByRole("button", { name: "pink" }));
    await waitFor(() => expect(times(`GET ${PERSONAL}`)).toBeGreaterThan(loaded));
    api[`PUT ${PERSONAL}`] = { repositoryId: REPOSITORY, version: 8, items: [] };
    await waitFor(() => expect(sent().at(-1)?.version).toBe(7));
    expect(sent()[0]).toMatchObject({ csrf: "csrf-value", version: 2, items: [{ color: "pink" }] });
    expect(sent().at(-1)?.items).toMatchObject([
      { path: "/", color: "green" },
      { role: "model", color: "pink" },
    ]);
  });
});

describe("no project to show", () => {
  const heading = (text: string | RegExp) => screen.findByText(text);

  it("because it does not exist, or was deleted", async () => {
    delete api[`GET ${BASE}`];
    open();
    expect(await heading("This project is not here")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    fireEvent.click(screen.getByRole("link", { name: "Your projects" }));
    expect(await screen.findByText(/^Enter the owner and the name/)).toBeTruthy();
  });

  it("because it was deleted while it was opened", async () => {
    api[`GET ${BASE}/overview`] = [404, "NOT_FOUND"];
    open();
    expect(await heading("This project is not here")).toBeTruthy();
  });

  it("because nobody answers: it says so, and tries again", async () => {
    api[`GET ${BASE}`] = "offline";
    open();
    expect(await heading("DevMirror cannot be reached")).toBeTruthy();
    api[`GET ${BASE}`] = run();
    api[`GET ${BASE}/overview`] = "offline";
    click("Try again");
    expect(await heading("DevMirror cannot be reached")).toBeTruthy();
    api[`GET ${BASE}/overview`] = medislot.overview;
    click("Try again");
    expect(await ready()).toBeTruthy();
  });

  it("because something is wrong with the server", async () => {
    api[`GET ${BASE}`] = [500, "INTERNAL_ERROR"];
    open();
    expect(await heading("The project could not be loaded")).toBeTruthy();
  });

  it("because it failed or was cancelled", async () => {
    api[`GET ${BASE}`] = run({ status: "FAILED", errorCode: "SCAN_FAILED", summary: null });
    const { unmount } = open();
    expect(await heading("The analysis did not work")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Folder map" })).toBeNull();
    unmount();
    api[`GET ${BASE}`] = run({ status: "CANCELLED", summary: null });
    open();
    expect(await heading("The analysis was cancelled")).toBeTruthy();
  });

  it("because it is not finished: it opens as soon as it is", async () => {
    api[`GET ${BASE}`] = run({ status: "RUNNING", stage: "SCANNING", summary: null });
    open();
    expect(await heading("This project is being analyzed")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("Reading the files");
    api[`GET ${BASE}`] = run();
    expect(await ready()).toBeTruthy();
  });

  it("because an older version made it: it offers to analyze it again", async () => {
    api[`GET ${BASE}`] = run({ summary: {} });
    api["POST /api/v1/repositories"] = [429, "DAILY_LIMIT_REACHED"];
    open();
    expect(await heading("This analysis was made by an older version of DevMirror")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open the folder map" })).toBeTruthy();
    // Nothing that an old analysis cannot answer was asked for.
    expect(asked.some(({ request }) => request.includes("/overview"))).toBe(false);
    click("Analyze again");
    expect((await screen.findByRole("alert")).textContent).toMatch(/limit|24 hours/i);
    api["POST /api/v1/repositories"] = { id: NEW_RUN };
    api[`GET /api/v1/analysis/${NEW_RUN}`] = run({ id: NEW_RUN, status: "QUEUED", summary: null });
    click("Analyze again");
    expect(await heading("This project is being analyzed")).toBeTruthy();
    expect(window.location.pathname).toBe(`/project/${NEW_RUN}`);
    const { init } = asked.findLast(({ request }) => request.startsWith("POST")) ?? {};
    expect(init?.body).toBe(JSON.stringify({ name: "octo/hello" }));
  });

  it("because the session is over: then it is the sign-in page", async () => {
    api[`GET ${BASE}/overview`] = [401, "UNAUTHENTICATED"];
    open();
    expect(await screen.findByRole("heading", { name: "Sign in to DevMirror" })).toBeTruthy();
    expect(window.location.pathname).toBe("/sign-in");
  });
});
