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
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ExplanationState } from "@devmirror/shared";
import ProjectPage from "./ProjectPage";
import { PREVIEW_STATES, previewSource } from "./sample";
import type { ProjectSource } from "./source";
import { SOON_MS } from "./use-texts";

/** Kept from before the clock is stopped. */
const realTimeout = globalThis.setTimeout;

configure({ asyncUtilTimeout: 5_000 });
vi.setConfig({ testTimeout: 20_000 });

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("devmirror:overview-guide-seen", "1");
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
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

async function open(state: ExplanationState | null, own: Partial<ProjectSource> = {}) {
  const source = { ...previewSource(state), ...own };
  // The first answer is there: its file has to be loaded, too.
  let answered = state === null || own.explanations !== undefined;
  const { explanations } = source;
  if (!answered && explanations) {
    source.explanations = async (known, signal) => {
      const found = await explanations(known, signal);
      answered = true;
      return found;
    };
  }
  render(<ProjectPage source={source} />);
  await screen.findByRole("region", { name: "Pages" });
  await waitFor(() => expect(answered).toBe(true));
  await act(async () => undefined);
}
const about = () => within(screen.getByRole("region", { name: "About this project" }));
const region = (name: string) => within(screen.getByRole("region", { name }));
const openLand = (name: string) =>
  fireEvent.click(region(name).getByRole("button", { expanded: false }));
const row = (land: string, name: RegExp) => region(land).getByRole("button", { name });
const AI = "Written by AI";
const FACT = /^A MERN project/;

it("shows the facts at once, and never waits for a text", async () => {
  await open("ready", { explanations: () => new Promise(() => undefined) });
  expect(about().getByText(FACT)).toBeTruthy();
  openLand("Pages");
  expect(row("Pages", /^Login/)).toBeTruthy();
  expect(screen.queryByText(AI)).toBeNull();
});

/** Without what the map is doing at this moment, and the made-up ids. */
const page = () => document.body.innerHTML.replace(/_r_\w+_| style="[^"]*"/g, "");

it.each([
  ["AI is off", "off" as const, {}],
  ["the address fails", "ready" as const, { explanations: () => Promise.reject(new Error("no")) }],
])("is the same page as without AI when %s", async (_why, state, own) => {
  await open(null);
  const before = page();
  cleanup();
  localStorage.clear();
  localStorage.setItem("devmirror:overview-guide-seen", "1");
  await open(state, own);
  expect(page()).toBe(before);
});

it("begins with what the project is for, and says who wrote it", async () => {
  await open("ready");
  expect(about().queryByText(FACT)).toBeNull();
  expect(about().getByText(AI)).toBeTruthy();
});

it("has the text of an opened page first, then its facts, and its name in the code", async () => {
  await open("ready");
  openLand("Pages");
  fireEvent.click(row("Pages", /^YouTube preview/));
  const card = region("Pages").getByRole("region", { name: /^About / });
  const text = card.querySelector(".dp-purpose");
  const facts = card.querySelector(".dp-facts");
  expect(text?.textContent).toContain(AI);
  expect(facts?.textContent).not.toBe("");
  expect(
    (text as Element).compareDocumentPosition(facts as Element) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

it.each(PREVIEW_STATES)("%s: works, and says how far it is in one line", async (state) => {
  await open(state);
  const line = document.querySelectorAll(".dp-progress");
  expect(line).toHaveLength(state === "off" || state === "ready" ? 0 : 1);
  openLand("Models");
  expect(region("Models").getAllByRole("listitem").length).toBeGreaterThan(0);
});

it("changes no text while a card is open, and closes nothing when it does", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  await open("running");
  openLand("Models");
  fireEvent.click(row("Models", /^User/));
  const card = () => region("Models").getByRole("region", { name: /^About / });
  const before = card().textContent;
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SOON_MS);
      // The samples come from files: that is not a timer.
      for (let turn = 0; turn < 20; turn += 1) {
        await new Promise((resolve) => realTimeout(resolve));
      }
    });
  }
  expect(document.querySelector(".dp-progress")?.textContent).toContain("Show the new texts");
  expect(card().textContent).toBe(before);
  expect(before).not.toContain(AI);
  // The next thing that is opened has its text, and this one stays open until then.
  fireEvent.click(row("Models", /^Thumbnail/));
  expect(card().textContent).toContain(AI);
});

it("stops the writing behind the three dots, after a question", async () => {
  const stopExplanations = vi.fn(async () => true);
  await open("running", { stopExplanations });
  fireEvent.click(screen.getByRole("button", { name: "Stop the AI texts", hidden: true }));
  expect(stopExplanations).not.toHaveBeenCalled();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Stop writing" })));
  expect(stopExplanations).toHaveBeenCalledOnce();
});

it("says it in the same place if the texts could not be stopped, and asks again", async () => {
  await open("running", { stopExplanations: async () => Promise.reject(new Error("no")) });
  fireEvent.click(screen.getByRole("button", { name: "Stop the AI texts", hidden: true }));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Stop writing" })));
  expect(screen.getByRole("alert").textContent).toMatch(/did not work/);
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
});

it("leaves the keyboard a place after stopping", async () => {
  await open("running", { stopExplanations: async () => true });
  fireEvent.click(screen.getByRole("button", { name: "Stop the AI texts", hidden: true }));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Stop writing" })));
  expect(document.activeElement?.className).toBe("dp-dots");
});

it("has the quiet line for the keyboard also while something is pointed at", async () => {
  await open("partial");
  openLand("Models");
  fireEvent.focus(row("Models", /^User/));
  expect(screen.getByRole("button", { name: "Close the message about AI texts" })).toBeTruthy();
});

it("says that names in the facts are by an AI, if nothing else on the card does", async () => {
  await open("ready");
  openLand("Checks");
  fireEvent.click(row("Checks", /^rateLimits/));
  const card = within(region("Checks").getByRole("region", { name: /^About / }));
  expect(card.getAllByText(/written by AI/i).length).toBeGreaterThan(0);
});

it("shows a text with code in it as plain text", async () => {
  const { explanations, ...own } = previewSource("ready");
  let hasAnswer = false;
  await open("ready", {
    ...own,
    explanations: async (known, signal) => {
      const found = await explanations?.(known, signal);
      if (!found) return null;
      hasAnswer = true;
      const text = "<img src=x onerror=alert(1)>\u202e";
      return {
        ...found,
        answer: { ...found.answer, about: { text, writtenBy: "ai" } },
      };
    },
  });
  await waitFor(() => expect(hasAnswer).toBe(true));
  await act(async () => undefined);
  expect(about().getByText("<img src=x onerror=alert(1)>\\u{202e}")).toBeTruthy();
  expect(document.querySelector("img")).toBeNull();
});
