// @vitest-environment jsdom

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
import { App } from "../App";
// The page loads these three later. Here they are loaded before the first test, where no clock
// runs: they are large, and the first test would be too slow on a busy computer.
import "../project/ProjectPage";
import "./example-source";
import "./example.json";

configure({ asyncUtilTimeout: 5_000 });
vi.setConfig({ testTimeout: 20_000 });

let isWide: boolean;

beforeEach(() => {
  isWide = true;
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
  // jsdom draws nothing, and does not scroll.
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
});

const answer = (status: number, body: unknown = { error: { code: "X" } }) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

function open(me: () => Promise<Response> = () => answer(401)) {
  const fetch = vi.fn<(path: string) => Promise<Response>>(() => me());
  vi.stubGlobal("fetch", fetch);
  render(<App />);
  return fetch;
}
const heading = () => screen.queryByRole("heading", { level: 1, name: /^Open a MERN project/ });
const example = () => within(screen.getByRole("region", { name: "Example project" }));
const click = (element: HTMLElement) => fireEvent.click(element);
const press = (name: string | RegExp) => click(example().getByRole("button", { name }));
const ready = () => screen.findByRole("region", { name: "Pages" });
const show = (name: string) => click(screen.getByRole("button", { name }));

describe("the homepage", () => {
  it.each([
    ["never answers", () => new Promise<Response>(() => undefined)],
    ["cannot be reached", () => Promise.reject(new TypeError("no network"))],
    ["says that nobody is signed in", () => answer(401)],
    ["says that signing in is not set up", () => answer(503)],
    ["fails", () => answer(500)],
  ])("is there with its example if the API %s", async (_, me) => {
    const fetch = open(me);
    expect(heading()).not.toBeNull();
    await ready();
    expect(heading()).not.toBeNull();
    expect(window.location.pathname).toBe("/");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("link", { name: "Sign in" }).getAttribute("href")).toBe("/sign-in");
    expect(fetch.mock.calls.map(([path]) => path)).toEqual(["/api/v1/auth/me"]);
  });

  it("hides itself as long as somebody could be signed in, and is gone if so", async () => {
    let reply: (response: Response) => void = () => undefined;
    const pages = () => new Promise<Response>((resolve) => (reply = resolve));
    open(pages);
    const root = heading()?.closest(".dh-page");
    expect(root?.classList.contains("is-asking")).toBe(true);
    // Nor is the example loaded for somebody who does not need it.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(screen.getByText("Loading the example...")).toBeTruthy();
    reply(
      new Response(JSON.stringify({ user: { id: "u1", displayName: "Test" }, csrfToken: "x" })),
    );
    expect(await screen.findByRole("heading", { name: "Your projects" })).toBeTruthy();
    expect(heading()).toBeNull();
  });

  it("shows itself when it is clear that nobody is", async () => {
    open();
    await waitFor(() => expect(document.querySelector(".is-asking")).toBeNull());
    expect(heading()).not.toBeNull();
  });

  it("asks again for somebody who goes on to sign in after a failure", async () => {
    let isBroken = true;
    const fetch = open(() => answer(isBroken ? 500 : 401));
    await ready();
    isBroken = false;
    click(screen.getByRole("link", { name: "Sign in" }));
    expect(await screen.findByRole("link", { name: "Sign in with Google" })).toBeTruthy();
    expect(screen.queryByText("DevMirror is unavailable")).toBeNull();
    expect(fetch.mock.calls).toHaveLength(2);
  });

  it("goes to the login page, and back", async () => {
    open();
    click(screen.getByRole("link", { name: "Sign in" }));
    expect(await screen.findByRole("heading", { name: "Sign in to DevMirror" })).toBeTruthy();
    click(screen.getByRole("link", { name: "DevMirror, to the homepage" }));
    expect(heading()).not.toBeNull();
  });

  it("has one main part and one first heading", async () => {
    open();
    await ready();
    expect(screen.getAllByRole("main")).toHaveLength(1);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 2, name: "Thumbify" })).toBeTruthy();
  });
});

describe("the example", () => {
  it("says what a page is for, and who wrote it", async () => {
    open();
    await ready();
    show("Show me a page");
    expect(example().getByText(/^Lets people describe a thumbnail/)).toBeTruthy();
    expect(example().getAllByText("Written by AI").length).toBeGreaterThan(0);
  });

  it("shows what could break", async () => {
    open();
    await ready();
    show("Show me what could break");
    expect(await example().findByText("Could affect 4 pages and 5 flows")).toBeTruthy();
    // Only one of the five can be watched here.
    const flows = ["Generate a thumbnail", "Delete a thumbnail"].map(
      (name) => example().queryByRole("button", { name: new RegExp(`^${name}`) }) !== null,
    );
    expect(flows).toEqual([true, false]);
  });

  it("shows it on a small screen, too", async () => {
    isWide = false;
    open();
    await ready();
    show("Show me what could break");
    expect(await example().findByText("Could affect 4 pages and 5 flows")).toBeTruthy();
    show("Show me a page");
    expect(example().getByText(/^Lets people describe a thumbnail/)).toBeTruthy();
  });

  it("plays its request", async () => {
    open();
    await ready();
    show("Show me a request");
    expect(window.location.pathname).toBe("/");
    expect(await example().findByText("1 of 7")).toBeTruthy();
    press("Next");
    expect(await example().findByText("2 of 7")).toBeTruthy();
    press("Play");
    expect(example().getByRole("button", { name: "Pause" })).toBeTruthy();
  });

  it("offers nothing that needs a server", async () => {
    open();
    await ready();
    show("Show me a page");
    for (const name of [/note/i, "Hide", /^Color/, /Other files/])
      expect(example().queryByRole("button", { name })).toBeNull();
    // A page without the one request has nothing to watch.
    expect(example().getByRole("button", { name: "See what happens" })).toBeTruthy();
    click(example().getByRole("button", { name: /^Login/ }));
    expect(example().queryByRole("button", { name: "See what happens" })).toBeNull();
    // A step says where it is written, without the code and without a link.
    show("Show me a request");
    click(await example().findByRole("button", { name: "Detailed" }));
    click(example().getByRole("button", { name: /^Step \d+ of \d+: Make thumbnail/ }));
    expect(example().getByText(/^server\/controllers\/ThumbnailController\.ts:\d+/)).toBeTruthy();
    expect(example().queryByRole("link")).toBeNull();
    expect(example().queryByText(/could not be loaded|not available/i)).toBeNull();
    // Its questions need every request step by step.
    expect(screen.queryByRole("button", { name: "Quiz me" })).toBeNull();
  });

  it("asks for nothing and keeps nothing, whatever somebody does", async () => {
    const keep = vi.spyOn(Storage.prototype, "setItem");
    const fetch = open();
    await ready();
    press("Help");
    press("Got it");
    show("Show me a page");
    show("Show me what could break");
    await example().findByText("Could affect 4 pages and 5 flows");
    show("Show me a request");
    await example().findByText("1 of 7");
    press("Next");
    click(example().getByRole("tab", { name: "Overview" }));
    expect(keep).not.toHaveBeenCalled();
    expect(localStorage.length + sessionStorage.length).toBe(0);
    expect(document.cookie).toBe("");
    expect(fetch.mock.calls.map(([path]) => path)).toEqual(["/api/v1/auth/me"]);
  });

  it("leaves the wheel and the keys to the page", async () => {
    open();
    await ready();
    const stage = document.querySelector(".dp-stage") as HTMLElement;
    // fireEvent says false if somebody took it.
    await waitFor(() => expect(fireEvent.wheel(stage, { deltaY: 100, ctrlKey: true })).toBe(false));
    expect(fireEvent.wheel(stage, { deltaY: 100 })).toBe(true);
    show("Show me a request");
    await example().findByText("1 of 7");
    for (const key of [" ", "ArrowDown", "ArrowRight", "End"])
      expect(fireEvent.keyDown(document.body, { key })).toBe(true);
    expect(example().getByText("1 of 7")).toBeTruthy();
    fireEvent.keyDown(example().getByRole("button", { name: "Next" }), { key: "ArrowRight" });
    expect(await example().findByText("2 of 7")).toBeTruthy();
    click(example().getByRole("button", { name: "Detailed" }));
    const flow = document.querySelector(".df-stage") as HTMLElement;
    await waitFor(() => expect(fireEvent.wheel(flow, { deltaY: 100, ctrlKey: true })).toBe(false));
    expect(fireEvent.wheel(flow, { deltaY: 100 })).toBe(true);
  });
});
