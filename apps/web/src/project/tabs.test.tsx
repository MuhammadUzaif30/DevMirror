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
import ProjectPage from "./ProjectPage";
import { renderProject } from "./opened";
import { sampleSource } from "./sample";
import type { ProjectSource } from "./source";

configure({ asyncUtilTimeout: 5_000 });
vi.setConfig({ testTimeout: 30_000 });

const HOSTILE = "<img src=x onerror=alert(1)>\u202e";
const BOOK = "tab=flow&flow=fb17f0a92121b&start=a1";
let isWide: boolean;
/** Without motion every step is reached at once: most tests are not about the motion. */
let isStill: boolean;

beforeEach(() => {
  isWide = true;
  isStill = true;
  localStorage.clear();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  Element.prototype.scrollBy = () => undefined;
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("reduced-motion") ? isStill : query.includes("min-width") && isWide,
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

async function open(name: string, search = "", own: Partial<ProjectSource> = {}) {
  window.history.replaceState(null, "", `/sample/${name}${search === "" ? "" : `?${search}`}`);
  const view = await renderProject({ ...(sampleSource(name) as ProjectSource), ...own });
  screen.getByRole("tablist", { name: "Views of the project" });
  // The page listens to the keyboard once its effects have run.
  await act(async () => undefined);
  return view.container;
}
const click = (element: HTMLElement) => fireEvent.click(element);
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const key = (name: string) => fireEvent.keyDown(document.body, { key: name });
const search = () => new URLSearchParams(window.location.search);
const count = (container: HTMLElement) => container.querySelector(".df-count")?.textContent;
/** Of the preview. */
const heading = () =>
  within(screen.getByRole("region", { name: "Preview" })).getByRole("heading").textContent;
const note = (container: HTMLElement) => container.querySelector(".df-note")?.textContent ?? "";
const lookOf = (container: HTMLElement, step: RegExp) =>
  [...container.querySelectorAll<HTMLElement>("[data-step]")].find((one) =>
    step.test(one.textContent ?? ""),
  )?.dataset["look"];

describe("the tabs", () => {
  it("are real tabs, and keep what was left in each", async () => {
    const container = await open("medislot", BOOK);
    key("ArrowRight");
    key("ArrowRight");
    expect(count(container)).toBe("3 of 7");
    const flow = screen.getByRole("tab", { name: "Request flow" });
    expect(flow.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(flow, { key: "ArrowRight" });
    expect(document.activeElement?.textContent).toBe("Overview");
    expect(search().get("tab")).toBe("overview");
    key("ArrowRight");
    expect(await screen.findByRole("region", { name: "Pages" })).toBeTruthy();
    click(screen.getByRole("tab", { name: "Request flow" }));
    expect(count(container)).toBe("3 of 7");
    expect(search().get("step")).toBe("3");
  });

  it("are two, and an old link to the change check opens the Overview", async () => {
    await open("medislot", "tab=change&path=backend%2Fsrc%2Fapp.js&symbol=createApp");
    expect(screen.getAllByRole("tab").map(({ textContent }) => textContent)).toEqual([
      "Overview",
      "Request flow",
    ]);
    const overview = screen.getByRole("tab", { name: "Overview" });
    expect(overview.getAttribute("aria-selected")).toBe("true");
    expect(await screen.findByRole("region", { name: "Pages" })).toBeTruthy();
  });

  it("are always in the header, and only the tools are behind the dots", async () => {
    await open("thumbify");
    const header = within(document.querySelector("header") as HTMLElement);
    expect(header.getAllByRole("tab")).toHaveLength(2);
    const bar = screen.getByRole("navigation", { name: "Menu" });
    const dots = within(bar).getByRole("button", { name: "Menu" });
    expect(bar.dataset["is"]).toBe("closed");
    fireEvent.pointerEnter(bar, { pointerType: "mouse" });
    await waitFor(() => expect(bar.dataset["is"]).toBe("near"));
    expect(within(bar).queryByRole("tab")).toBeNull();
    for (const name of ["Other files 39", "Reset", "Undo", "Redo", "Give me a tour"]) {
      expect(within(bar).getByRole("button", { name })).toBeTruthy();
    }
    fireEvent.pointerLeave(bar, { pointerType: "mouse" });
    await waitFor(() => expect(bar.dataset["is"]).toBe("closed"));

    // Without a mouse: the keyboard goes into it, and comes back out.
    click(dots);
    expect(dots.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement?.textContent).toMatch(/^Other files/);
    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
    expect(bar.dataset["is"]).toBe("closed");
    expect(document.activeElement).toBe(dots);
    click(screen.getByRole("tab", { name: "Request flow" }));
    expect(within(bar).queryByRole("button", { name: "Reset" })).toBeNull();
    expect(within(bar).getByRole("button", { name: /^Other files/ })).toBeTruthy();
  });

  it("stand next to the name of the project, and the Overview says what it is", async () => {
    await open("medislot");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("MediSlot");
    const chosen = () => screen.getByRole("tab", { selected: true }).textContent;
    expect(chosen()).toBe("Overview");
    expect(screen.getByRole("region", { name: "About this project" }).textContent).toMatch(
      /^A MERN project/,
    );
    click(screen.getByRole("tab", { name: "Request flow" }));
    expect(chosen()).toBe("Request flow");
  });

  it("are not there for a project that cannot be traced", async () => {
    render(<ProjectPage source={sampleSource("next") as ProjectSource} />);
    await waitFor(() => expect(document.body.textContent).toMatch(/Next\.js/));
    await waitFor(() => expect(document.body.textContent).not.toMatch(/Loading/));
    expect(screen.queryByRole("tab")).toBeNull();
  });

  it("makes one entry in the history for a choice, and none for a step", async () => {
    await open("medislot", BOOK);
    const push = vi.spyOn(window.history, "pushState");
    key("ArrowRight");
    key("ArrowRight");
    expect(push).not.toHaveBeenCalled();
    click(button(/^Ending/));
    click(button(/Someone just booked/));
    expect(push).toHaveBeenCalledTimes(1);
    expect(search().get("ending")).toBe("t1.e11");
  });
});

describe("choosing a request", () => {
  it("starts with all actions and the preview of the first one", async () => {
    const container = await open("medislot", "tab=flow");
    expect(screen.getByRole("heading", { name: "All actions" })).toBeTruthy();
    // What a user does on purpose comes first, and the first one is chosen.
    expect(heading()).toBe("Book an appointment");
    expect(button(/^Book an appointment/).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("region", { name: "What happens by itself" })).toBeTruthy();
    const way = within(screen.getByRole("list", { name: "The way it takes" }));
    expect(way.getAllByRole("listitem").map(({ textContent }) => textContent)).toEqual([
      "The pageOne doctor",
      "The requestgoes to the server",
      "Checks3 checks",
      "Server work4 steps",
      "Databasewhat gets saved",
      "The answergoes back to the page",
      "Back on the pagethe user sees what came out",
    ]);
    click(button(/^Log in/));
    expect(heading()).toBe("Log in");
    click(button(/^Book an appointment/));
    expect(search().get("flow")).toBeNull();
    click(button("Watch it happen"));
    expect(count(container)).toBe("1 of 7");
    expect(document.activeElement).toBe(button(/Play/));
    expect(screen.getByText("Read from the code. Nothing was run.")).toBeTruthy();
  });

  it("asks which one when the code allows two, and plays nothing before", async () => {
    const container = await open("medislot", "tab=flow&flow=f96f237e5f97c");
    expect(screen.getByRole("heading", { name: "Which one?" })).toBeTruthy();
    expect(container.querySelector(".df-controls")).toBeNull();
    click(button(/\/api\/doctor\/login/));
    expect(search().get("target")).toBe("t2");
    expect(count(container)).toMatch(/^1 of/);
  });

  it("says when a request does not exist any more", async () => {
    await open("medislot", "tab=flow&flow=gone");
    expect(screen.getByRole("heading", { name: "All actions" })).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toMatch(/not exist/);
    expect(button("Watch it happen")).toBeTruthy();
  });

  it("filters the requests with the website", async () => {
    await open("medislot", BOOK);
    click(button("Admin website"));
    expect(search().get("flow")).toBeNull();
    const list = () => document.querySelector(".df-actions")?.textContent;
    expect(list()).toContain("Add a doctor");
    expect(list()).not.toContain("Book an appointment");
  });

  it("comes from an explanation in the Overview", async () => {
    const container = await open("medislot");
    const pages = within(await screen.findByRole("region", { name: "Pages" }));
    click(pages.getByRole("button", { expanded: false }));
    click(pages.getByRole("button", { name: /^One doctor/ }));
    click(button("See what happens"));
    expect(search().get("tab")).toBe("flow");
    const list = container.querySelector(".df-actions");
    expect(list?.textContent).toContain("One doctor takes part in");
    expect(list?.textContent).toContain("Book an appointment");
    expect(list?.textContent).not.toContain("Create an account");
    click(button("Show everything"));
    expect(list?.textContent).toContain("Create an account");
  });
});

describe("the start", () => {
  const point = (name: string | RegExp, x = 100, y = 100) =>
    fireEvent.pointerMove(button(name), { clientX: x, clientY: y, pointerType: "mouse" });
  const field = () => screen.getByRole("searchbox", { name: "Describe what you want to see" });
  const ask = async (text: string) => {
    fireEvent.change(field(), { target: { value: text } });
    await act(async () => undefined);
  };
  const entries = (container: HTMLElement) =>
    [...container.querySelectorAll("[data-entry]")].map(labelOf);
  /** The name of an action, without its page. */
  const labelOf = (one: Element | null) => one?.firstChild?.textContent;
  const press = (name: string) =>
    fireEvent.keyDown(document.activeElement as Element, { key: name });

  it("shows the action that is clicked, and does not play it yet", async () => {
    const container = await open("thumbify", "tab=flow");
    click(button(/^Delete a thumbnail/));
    expect(button(/^Delete a thumbnail/).getAttribute("aria-pressed")).toBe("true");
    expect(heading()).toBe("Delete a thumbnail");
    const preview = container.querySelector(".df-preview") as HTMLElement;
    for (const text of ["My thumbnails", "Needs a login", "1 way to succeed", "8 ways to fail"]) {
      expect(preview.textContent).toContain(text);
    }
    expect(search().get("flow")).toBeNull();
    click(button("Watch it happen"));
    expect(search().get("flow")).toBe("f8b56ba9b04a2");
  });

  it("does not change when the pointer only passes over other actions", async () => {
    await open("thumbify", "tab=flow");
    click(button(/^Delete a thumbnail/));
    point(/^See all thumbnails/, 100, 300);
    point(/^See all thumbnails/, 100, 310);
    await act(async () => new Promise((done) => setTimeout(done, 250)));
    expect(heading()).toBe("Delete a thumbnail");
  });

  it("goes with the arrows, and Enter opens", async () => {
    const container = await open("thumbify", "tab=flow");
    const all = entries(container);
    key("ArrowDown");
    expect(labelOf(document.activeElement)).toBe(all[0]);
    press("ArrowDown");
    press("ArrowDown");
    expect(labelOf(document.activeElement)).toBe(all[2]);
    expect(heading()).toBe(all[2]);
    press("End");
    expect(heading()).toBe(all.at(-1));
    press("Home");
    press("ArrowUp");
    expect(document.activeElement).toBe(field());
    await ask("delete");
    press("Enter");
    expect(search().get("flow")).toBe("f8b56ba9b04a2");
    expect(document.activeElement).toBe(button(/Play/));
  });

  it("finds while somebody types, and says when there is nothing", async () => {
    const container = await open("thumbify", "tab=flow");
    const all = entries(container);
    await ask("delete");
    expect(entries(container)[0]).toBe("Delete a thumbnail");
    await ask("weather forecast");
    expect(screen.getByText("This project has no action like that")).toBeTruthy();
    expect(entries(container)).toHaveLength(3);
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(search().get("flow")).toBeNull();
    await ask("");
    expect(entries(container)).toEqual(all);
  });

  it("says when only another website has it, and goes there", async () => {
    await open("medislot", "tab=flow");
    await ask("add doctor");
    expect(screen.getByText("Not on this website, but on another one")).toBeTruthy();
    click(button(/^Add a doctor/));
    click(button("Watch it happen"));
    expect(button("Admin website").getAttribute("aria-pressed")).toBe("true");
    expect(search().get("flow")).toBe("f118f8873468b");
  });

  it("becomes a strip that opens again", async () => {
    const container = await open("medislot", BOOK);
    const drawer = container.querySelector(".df-drawer") as HTMLElement;
    const strip = button("All actions");
    expect(drawer.hasAttribute("inert")).toBe(true);
    click(strip);
    expect(drawer.hasAttribute("inert")).toBe(false);
    expect(labelOf(document.activeElement)).toBe("Book an appointment");
    // The arrows belong to the list now.
    press("ArrowDown");
    expect(count(container)).toBe("1 of 7");
    press("Escape");
    expect(drawer.hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(strip);
    click(strip);
    click(button(/^Create an account/));
    expect(drawer.hasAttribute("inert")).toBe(true);
    expect(search().get("flow")).toBe("f103b5f79dbb4");
  });

  it("shows the preview below the action on a phone", async () => {
    isWide = false;
    const container = await open("thumbify", "tab=flow");
    const action = button(/^Delete a thumbnail/);
    click(action);
    expect(search().get("flow")).toBeNull();
    expect(action.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelectorAll(".df-preview")).toHaveLength(1);
    expect(action.nextElementSibling?.textContent).toContain("8 ways to fail");
    click(button("Watch it happen"));
    expect(search().get("flow")).toBe("f8b56ba9b04a2");
  });
});

describe("following a request", () => {
  it("goes with the keyboard, and never while somebody types", async () => {
    const container = await open("medislot", `${BOOK}&view=detailed`);
    key("End");
    expect(count(container)).toBe("17 of 17");
    expect(note(container)).toContain("The app goes to /appointments.");
    key("Home");
    expect(count(container)).toBe("1 of 17");
    key("ArrowRight");
    key("s");
    expect(search().get("view")).toBe("simple");
    expect(count(container)).toBe("1 of 7");
    click(button(/^Page/));
    const field = screen.getByRole("searchbox");
    fireEvent.keyDown(field, { key: "ArrowRight" });
    fireEvent.keyDown(field, { key: "s" });
    expect(count(container)).toBe("1 of 7");
    expect(search().get("view")).toBe("simple");
  });

  it("shows a failure in the middle, and what never ran", async () => {
    const container = await open("medislot", `${BOOK}&ending=t1.e10&view=detailed`);
    key("End");
    expect(count(container)).toBe("18 of 18");
    expect(lookOf(container, /Appointment\.create/)).toBe("never");
    expect(lookOf(container, /bookAppointment/)).toBe("failed");
    expect(lookOf(container, /findDoctor/)).toBe("done");
    expect(note(container)).toContain("This doctor isn’t taking appointments right now.");
  });

  it("goes back to the last shared step when the ending changes", async () => {
    const container = await open("medislot", `${BOOK}&view=detailed`);
    key("End");
    click(button(/^Ending/));
    click(button(/Someone just booked/));
    expect(Number(count(container)?.split(" ")[0])).toBeGreaterThanOrEqual(13);
    expect(Number(count(container)?.split(" ")[0])).toBeLessThan(16);
    expect(button(/^Play/)).toBeTruthy();
  });

  it("travels when motion is wanted, and lands at the next step", async () => {
    isStill = false;
    const container = await open("medislot", BOOK);
    key("ArrowRight");
    expect(count(container)).toBe("1 of 7");
    await waitFor(() => expect(count(container)).toBe("2 of 7"), { timeout: 4000 });
  });

  it("plays by itself without travelling when motion is not wanted", async () => {
    const container = await open("medislot", BOOK);
    expect(count(container)).toBe("1 of 7");
    vi.useFakeTimers();
    click(button(/^Play/));
    act(() => vi.advanceTimersByTime(9000));
    vi.useRealTimers();
    expect(Number(count(container)?.split(" ")[0])).toBeGreaterThan(1);
    key(" ");
    expect(button(/^Play/)).toBeTruthy();
  });

  it("reads every step once", async () => {
    const container = await open("medislot", `${BOOK}&view=detailed`);
    for (let i = 0; i < 4; i += 1) key("ArrowRight");
    const spoken = container.querySelector(".df-flow [aria-live]")?.textContent;
    expect(spoken).toMatch(/^Step 5 of 17, server: Right account\?/);
  });
});

describe("looking closer", () => {
  it("shows the code and lets a step fail and be repaired", async () => {
    const container = await open("medislot", `${BOOK}&view=detailed`);
    click(button(/Doctor\.findById/));
    const panel = within(screen.getByRole("complementary"));
    await panel.findByText(/export async function/);
    expect(container.querySelector(".df-code mark")?.textContent).toContain("Doctor.findById(id)");
    expect(panel.getByRole("link", { name: /Open on GitHub/ }).getAttribute("href")).toMatch(
      /^https:\/\/github\.com\/MuhammadUzaif30\/medislot\/blob\/98f5aa5/,
    );
    expect(panel.queryByRole("tab")).toBeNull();
    click(panel.getByRole("button", { name: /We couldn’t find that doctor/ }));
    expect(search().get("fails")).toBeTruthy();
    expect(lookOf(container, /Doctor\.findById/)).toBe("failed");
    click(button("Repair"));
    expect(search().get("fails")).toBeNull();
    expect(search().get("ending")).toBe("t1.e12");
    key("Escape");
    expect(screen.queryByRole("complementary")).toBeNull();
    expect((document.activeElement as HTMLElement).dataset["step"]).toBeTruthy();
  });

  it("shows names and code from a repository as text", async () => {
    const own = sampleSource("medislot") as ProjectSource;
    const loaded = await own.load();
    const flows = loaded.flows.map((flow) => ({
      ...flow,
      targets: flow.targets.map((target) => ({
        ...target,
        steps: target.steps.map((step) => ({ ...step, name: HOSTILE, sentence: HOSTILE })),
        endings: target.endings.map((ending) => ({ ...ending, messages: [HOSTILE] })),
      })),
    }));
    const container = await open("medislot", `${BOOK}&view=detailed&step=5`, {
      load: () => Promise.resolve({ ...loaded, flows, steps: [] }),
      code: () => Promise.resolve({ text: HOSTILE, matches: true }),
    });
    click(container.querySelector("[data-look=now]") as HTMLElement);
    await waitFor(() =>
      expect(container.querySelector(".df-text")?.textContent).toContain("onerror"),
    );
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(container.textContent).not.toContain("\u202e");
  });

  it("can load the code again after a failure", async () => {
    const code = vi
      .fn()
      .mockRejectedValueOnce(new Error("no"))
      .mockResolvedValue({ text: "const a = 1;", matches: true });
    const container = await open("medislot", `${BOOK}&view=detailed`, { code });
    click(button(/rejectOperators/));
    click(await screen.findByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(container.querySelector(".df-text")?.textContent).toBe("const a = 1;"),
    );
  });
});

describe("on a phone", () => {
  it("tells the same story, one step at a time", async () => {
    isWide = false;
    isStill = false;
    const container = await open("medislot", `${BOOK}&ending=t1.e11`);
    expect(container.querySelector(".df-stage")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Play/ })).toBeNull();
    for (let i = 0; i < 9; i += 1) {
      const next = button("Next") as HTMLButtonElement;
      if (!next.disabled) click(next);
    }
    expect(count(container)).toBe("7 of 7");
    expect(container.querySelector(".df-story")?.textContent).toContain(
      "Someone just booked that slot. Please choose another time.",
    );
  });
});

describe("Break this", () => {
  it("opens the flow that is clicked, and the card is still there afterwards", async () => {
    await open("medislot");
    const land = within(await screen.findByRole("region", { name: "Services" }));
    click(land.getByRole("button", { expanded: false }));
    click(land.getByRole("button", { name: /^appointments\.js/ }));
    click(button("Break only closeAppointment"));
    await screen.findByRole("heading", { name: "Could affect 1 page and 2 flows" });
    click(button(/^Show all/));
    const flows = within(screen.getByRole("region", { name: "What users notice first" }));
    expect(flows.getAllByRole("listitem")).toHaveLength(2);
    // One starts on the other website only: that is said.
    expect(flows.getAllByRole("button", { name: /Admin website/ })).toHaveLength(1);
    // One more goes there or to another route. Nobody knows, so it stands apart.
    const possible = within(screen.getByRole("region", { name: "Possible, but not certain" }));
    expect(possible.getAllByRole("button", { name: /Admin website/ })).toHaveLength(1);
    click(flows.getByRole("button", { name: /^Cancel an appointment.*My appointments/ }));
    expect(search().get("tab")).toBe("flow");
    expect(search().get("flow")).toBe("f8743271f4daa");
    click(screen.getByRole("tab", { name: "Overview" }));
    expect(screen.getByRole("heading", { name: /^Could affect/ })).toBeTruthy();
    key("Escape");
    expect(screen.queryByRole("heading", { name: /^Could affect/ })).toBeNull();
  });
});
