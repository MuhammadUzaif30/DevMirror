// @vitest-environment jsdom

import { act, cleanup, configure, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ProjectPage from "./ProjectPage";
import { previewSource } from "./sample";
import type { ProjectSource } from "./source";

configure({ asyncUtilTimeout: 5_000 });
vi.setConfig({ testTimeout: 20_000 });
let isWide: boolean;

beforeEach(() => {
  isWide = true;
  localStorage.clear();
  localStorage.setItem("devmirror:overview-guide-seen", "1");
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  Element.prototype.scrollBy = () => undefined;
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("min-width") && isWide,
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

async function open(own: Partial<ProjectSource> = {}) {
  const savePersonal = vi.fn(async () => 1);
  render(<ProjectPage source={{ ...previewSource(null), savePersonal, ...own }} />);
  await screen.findByRole("region", { name: "Pages" });
  fireEvent.click(button("Quiz me"));
  return savePersonal;
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const card = (at: number) =>
  screen.getByRole("region", { name: new RegExp(`^Question ${at} of [345]$`) });
const isAsked = () => screen.queryByRole("region", { name: /^Question 1 of/ }) !== null;
const choices = (at: number) => within(within(card(at)).getByRole("list")).getAllByRole("button");

it("asks its questions one after the other, shows why, and saves nothing", async () => {
  const savePersonal = await open();
  const count = Number(card(1).getAttribute("aria-label")?.at(-1));
  for (let at = 1; at <= count; at += 1) {
    expect(document.activeElement).toBe(card(at));
    expect(screen.queryByText("This is it")).toBeNull();
    expect(within(card(at)).queryByRole("button", { name: /^(Next|Finish|Open)/ })).toBeNull();
    const [first, second] = choices(at);
    fireEvent.click(first as HTMLElement);
    const said = card(at).textContent;
    // One answer only.
    fireEvent.click(second as HTMLElement);
    expect(card(at).textContent).toBe(said);
    expect(said).toMatch(/This is it.*Not quite\. The answer: |Your answer, right.*Right\./);
    const next = button(at === count ? "Finish" : "Next");
    expect(document.activeElement).toBe(next);
    fireEvent.click(next);
  }
  expect(screen.getByRole("heading", { name: "That was the last one" })).toBeTruthy();
  fireEvent.click(button("More questions"));
  expect(card(1)).toBeTruthy();
  expect(savePersonal).not.toHaveBeenCalled();
  expect(Object.keys(localStorage).filter((key) => key.includes("quiz"))).toEqual([]);
});

it("opens the thing with one click, and comes back to the same question", async () => {
  await open();
  fireEvent.click(choices(1)[0] as HTMLElement);
  const said = card(1).textContent;
  const name = (button(/^Open /).textContent ?? "").slice(5);
  fireEvent.click(button(/^Open /));
  expect(screen.getAllByRole("heading", { name }).length).toBeGreaterThan(0);
  expect(isAsked()).toBe(false);
  fireEvent.click(button("Back to the quiz"));
  expect(card(1).textContent).toBe(said);
});

it("can be left at any moment, with the keyboard, too", async () => {
  await open();
  fireEvent.keyDown(card(1), { key: "Escape" });
  expect(isAsked()).toBe(false);
  expect(document.activeElement).toBe(button("Quiz me"));
  fireEvent.click(button("Quiz me"));
  fireEvent.click(within(card(1)).getByRole("button", { name: "Close" }));
  expect(isAsked()).toBe(false);
});

it("shows the answer in the list of a small screen", async () => {
  isWide = false;
  await open();
  expect(document.querySelector(".dp-row.is-selected")).toBeNull();
  fireEvent.click(choices(1)[0] as HTMLElement);
  expect(document.querySelector(".dp-row.is-selected")).not.toBeNull();
});

it("says so if too little is certain, instead of asking", async () => {
  const { load } = previewSource(null);
  await open({
    load: async () => {
      const data = await load();
      return { ...data, overview: { ...data.overview, state: "partial" } };
    },
  });
  expect(screen.getByRole("heading", { name: "No quiz for this project" })).toBeTruthy();
  expect(screen.getByText(/^Too little of it is certain from the code/)).toBeTruthy();
});

it("waits for the requests, and then starts by itself", async () => {
  const { load } = previewSource(null);
  const data = await load();
  let go = () => undefined as void;
  const ready = new Promise<void>((resolve) => (go = resolve));
  await open({
    load: async () => ({ ...data, flows: [] }),
    flow: async (id) => {
      await ready;
      const flow = data.flows.find((one) => one.id === id);
      if (!flow) throw new Error(id);
      return flow;
    },
  });
  expect(screen.getByRole("heading", { name: "One moment" })).toBeTruthy();
  // What was opened in the meantime stays open.
  const pages = within(screen.getByRole("region", { name: "Pages" }));
  fireEvent.click(pages.getByRole("button", { expanded: false }));
  go();
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(pages.queryByRole("button", { name: /^Login/ })).not.toBeNull();
  fireEvent.click(button("Back to the quiz"));
  expect(await screen.findByRole("region", { name: /^Question 1 of/ })).toBeTruthy();
});
