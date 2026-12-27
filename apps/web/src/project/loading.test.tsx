// @vitest-environment jsdom

import { act, cleanup, configure, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FlowDetail } from "@devmirror/shared";
import ProjectPage from "./ProjectPage";
import { sampleSource } from "./sample";
import { type ProjectSource, SourceError } from "./source";
import { LANES } from "./use-flows";

configure({ asyncUtilTimeout: 5_000 });
vi.setConfig({ testTimeout: 30_000 });

const BOOK = "fb17f0a92121b";
/** What was asked for and has no answer yet. */
let waiting: Map<string, { answer: () => void; fail: () => void }>;
let asked: string[];
let most: number;

beforeEach(() => {
  waiting = new Map();
  asked = [];
  most = 0;
  localStorage.clear();
  localStorage.setItem("devmirror:overview-guide-seen", "1");
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  Element.prototype.scrollBy = () => undefined;
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

/** MediSlot as the API gives it: the overview first, each request on its own. */
async function open(search = "") {
  window.history.replaceState(null, "", `/project/1${search}`);
  const sample = sampleSource("medislot") as ProjectSource;
  const whole = await sample.load();
  const own = new Map(whole.flows.map((flow) => [flow.id, flow]));
  const flow = (id: string) =>
    new Promise<FlowDetail>((resolve, reject) => {
      asked.push(id);
      waiting.set(id, {
        answer: () => {
          waiting.delete(id);
          resolve(own.get(id) as FlowDetail);
        },
        fail: () => {
          waiting.delete(id);
          reject(new SourceError({ isOffline: true }));
        },
      });
      most = Math.max(most, waiting.size);
    });
  const source = { ...sample, load: async () => ({ ...whole, flows: [] }), flow };
  render(<ProjectPage source={source} />);
  await screen.findByRole("tablist", { name: "Views of the project" });
  await act(async () => undefined);
  return whole;
}

const answerAll = async (but: readonly string[] = []) => {
  while (waiting.size > 0) {
    await act(async () => {
      for (const [id, { answer, fail }] of [...waiting]) (but.includes(id) ? fail : answer)();
    });
  }
};
const flowTab = () => fireEvent.click(screen.getByRole("tab", { name: "Request flow" }));

it("shows the Overview at once, and asks for six requests at a time", async () => {
  const { overview } = await open();
  expect(within(screen.getByRole("region", { name: "Pages" })).getByRole("button")).toBeTruthy();
  expect(waiting.size).toBe(LANES);
  flowTab();
  expect(screen.getByRole("status").textContent).toBe("Loading what the requests do...");
  await answerAll();
  expect(most).toBe(6);
  expect([...asked].sort()).toEqual(overview.flows.map(({ id }) => id).sort());
  expect(screen.queryByText(/Loading what/)).toBeNull();
  expect(screen.getByRole("button", { name: /^Book an appointment/ })).toBeTruthy();
});

it("keeps every territory as it was while they arrive", async () => {
  await open();
  const text = () => screen.getByRole("group", { name: "Overview" }).textContent;
  const before = text();
  await act(async () => [...waiting.values()].slice(0, 5).forEach(({ answer }) => answer()));
  expect(text()).toBe(before);
  await answerAll();
  expect(text()).toBe(before);
});

it("begins with the request of the address, and shows it before the others", async () => {
  await open(`?tab=flow&flow=${BOOK}`);
  expect(asked[0]).toBe(BOOK);
  expect(screen.queryByRole("alert")).toBeNull();
  await act(async () => waiting.get(BOOK)?.answer());
  expect(waiting.size).toBe(LANES);
  expect(document.querySelector(".df-count")?.textContent).toMatch(/^1 of/);
});

it("says what could not be loaded, and asks only for that again", async () => {
  await open(`?tab=flow&flow=${BOOK}`);
  const lost = [BOOK, asked[1] ?? ""];
  await answerAll(lost);
  expect(screen.getByRole("alert").textContent).toBe("This request could not be loaded.");
  expect(screen.getByText(/^2 requests could not be loaded\./)).toBeTruthy();
  asked = [];
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await act(async () => undefined);
  expect([...asked].sort()).toEqual([...lost].sort());
  await answerAll();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(document.querySelector(".df-count")?.textContent).toMatch(/^1 of/);
});

it("tells a request that never existed from one that is on its way", async () => {
  await open("?tab=flow&flow=f000000000000");
  expect(screen.getByRole("alert").textContent).toContain("does not exist in this version");
  await answerAll();
});
