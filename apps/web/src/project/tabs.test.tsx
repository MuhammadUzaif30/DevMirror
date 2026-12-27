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
  const view = render(
    <ProjectPage source={{ ...(sampleSource(name) as ProjectSource), ...own }} />,
  );
  await screen.findByRole("tablist", { name: "Views of the project" });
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
    expect(document.activeElement?.textContent).toBe("Change check");
    expect(search().get("tab")).toBe("change");
    key("ArrowRight");
    click(screen.getByRole("tab", { name: "Overview" }));
    expect(await screen.findByRole("region", { name: "Pages" })).toBeTruthy();
    click(screen.getByRole("tab", { name: "Request flow" }));
    expect(count(container)).toBe("3 of 7");
    expect(search().get("step")).toBe("3");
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
    expect(screen.getByRole("heading", { name: /What happens when someone/ })).toBeTruthy();
    expect(heading()).toBe("When someone opens the page, to count the doctors in each field");
    expect(screen.getByRole("region", { name: "On every page" })).toBeTruthy();
    click(button(/^clicks Book an appointment/));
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
    expect(screen.getByRole("heading", { name: /What happens when/ })).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toMatch(/not exist/);
    expect(button("Watch it happen")).toBeTruthy();
  });

  it("filters the requests with the website", async () => {
    await open("medislot", BOOK);
    click(button("Admin website"));
    expect(search().get("flow")).toBeNull();
    expect(document.body.textContent).not.toContain("clicks Book an appointment");
  });

  it("comes from an explanation in the Overview", async () => {
    const container = await open("medislot");
    const pages = within(await screen.findByRole("region", { name: "Pages" }));
    click(pages.getByRole("button", { expanded: false }));
    click(pages.getByRole("button", { name: /^DoctorDetail/ }));
    click(button("See what happens"));
    expect(search().get("tab")).toBe("flow");
    const list = container.querySelector(".df-actions");
    expect(list?.textContent).toContain("DoctorDetail takes part when someone...");
    expect(list?.textContent).toContain("clicks Book an appointment");
    expect(list?.textContent).not.toContain("creates an account");
    click(button("Show everything"));
    expect(list?.textContent).toContain("creates an account");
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
    [...container.querySelectorAll("[data-entry]")].map(({ textContent }) => textContent);
  const press = (name: string) =>
    fireEvent.keyDown(document.activeElement as Element, { key: name });

  it("shows the action that is pointed at, and keeps the last one", async () => {
    const container = await open("thumbify", "tab=flow");
    point(/^clicks Delete on a thumbnail/);
    expect(heading()).toBe("When someone clicks Delete on a thumbnail");
    const preview = container.querySelector(".df-preview") as HTMLElement;
    for (const text of ["My thumbnails", "Needs a login", "1 way to succeed", "8 ways to fail"]) {
      expect(preview.textContent).toContain(text);
    }
    fireEvent.pointerLeave(container.querySelector(".df-scroll") as HTMLElement);
    expect(heading()).toBe("When someone clicks Delete on a thumbnail");
    expect(search().get("flow")).toBeNull();
    click(button("Watch it happen"));
    expect(search().get("flow")).toBe("f8b56ba9b04a2");
  });

  it("does not count what the pointer crosses on its way to the preview", async () => {
    await open("thumbify", "tab=flow");
    point(/^clicks Delete on a thumbnail/, 100, 300);
    point(/^opens the page with all/, 160, 310);
    fireEvent.pointerLeave(document.querySelector(".df-scroll") as HTMLElement);
    await act(async () => new Promise((done) => setTimeout(done, 250)));
    expect(heading()).toBe("When someone clicks Delete on a thumbnail");
  });

  it("goes with the arrows, and Enter opens", async () => {
    const container = await open("thumbify", "tab=flow");
    const all = entries(container);
    key("ArrowDown");
    expect(document.activeElement?.textContent).toBe(all[0]);
    press("ArrowDown");
    press("ArrowDown");
    expect(document.activeElement?.textContent).toBe(all[2]);
    expect(heading()).toBe(`When someone ${all[2]}`);
    press("End");
    expect(heading()).toBe(`When someone ${all.at(-1)}`);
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
    expect(entries(container)[0]).toBe("clicks Delete on a thumbnail");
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
    click(button(/^clicks Add doctor/));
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
    expect(document.activeElement?.textContent).toBe("clicks Book an appointment");
    // The arrows belong to the list now.
    press("ArrowDown");
    expect(count(container)).toBe("1 of 7");
    press("Escape");
    expect(drawer.hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(strip);
    click(strip);
    click(button("creates an account"));
    expect(drawer.hasAttribute("inert")).toBe(true);
    expect(search().get("flow")).toBe("f103b5f79dbb4");
  });

  it("shows the preview below the action on a phone", async () => {
    isWide = false;
    const container = await open("thumbify", "tab=flow");
    const action = button(/^clicks Delete on a thumbnail/);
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
      code: () => Promise.resolve(HOSTILE),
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
    const code = vi.fn().mockRejectedValueOnce(new Error("no")).mockResolvedValue("const a = 1;");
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

describe("the change check", () => {
  const CLOSE = `tab=change&path=${encodeURIComponent("backend/src/services/appointments.js")}&symbol=closeAppointment`;

  it("has its groups in order, and says what it cannot see", async () => {
    await open("medislot", CLOSE);
    await screen.findByRole("heading", { name: "Check first" });
    expect(screen.getAllByRole("heading", { level: 3 }).map((one) => one.textContent)).toEqual([
      "Check first",
      "Check next",
      "What users could notice",
      "Tests to run",
      "Not affected, as far as the code shows",
      "What DevMirror cannot see",
    ]);
    const group = (name: string) => within(screen.getByRole("region", { name }));
    expect(group("Check first").getAllByRole("listitem")).toHaveLength(2);
    expect(group("Check next").getAllByRole("listitem")).toHaveLength(9);
    expect(group("Tests to run").getByText("No test covers this.")).toBeTruthy();
    expect(screen.getByText(/This is not saved/)).toBeTruthy();
    const tick = group("Check first").getAllByRole("checkbox")[0] as HTMLInputElement;
    click(tick);
    expect(tick.checked).toBe(true);
    click(group("What users could notice").getAllByRole("button")[0] as HTMLElement);
    expect(search().get("tab")).toBe("flow");
    expect(search().get("flow")).toBeTruthy();
  });

  it("lights the dot of a line, and the line of a dot", async () => {
    const container = await open("medislot", CLOSE);
    const line = (await screen.findByRole("button", { name: /^cancelMine/ })).closest("li");
    fireEvent.pointerEnter(line as HTMLElement);
    expect(container.querySelectorAll(".dc-dot.is-lit")).toHaveLength(2);
    expect(container.querySelector(".dc-label")?.textContent).toBe("cancelMine");
    fireEvent.pointerLeave(line as HTMLElement);
    fireEvent.pointerEnter(container.querySelector(".dc-dot") as Element);
    expect(container.querySelectorAll(".dc-line.is-pointed")).toHaveLength(1);
  });

  it("says when the sample has no answer, and invents none", async () => {
    await open(
      "medislot",
      `tab=change&path=${encodeURIComponent("backend/src/services/appointments.js")}`,
    );
    expect(await screen.findByText("Not in the sample data.")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Check first" })).toBeNull();
  });

  it("says when the list is cut, and can ask again after a failure", async () => {
    const own = sampleSource("medislot") as ProjectSource;
    let isFirst = true;
    await open("medislot", CLOSE, {
      changeCheck: async (fileId, symbol) => {
        if (isFirst) {
          isFirst = false;
          throw new Error("no");
        }
        const check = await own.changeCheck(fileId, symbol);
        return check && { ...check, truncated: true };
      },
    });
    click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/This list is not complete/)).toBeTruthy();
  });

  it("opens with the item that was broken in the Overview", async () => {
    await open("medislot");
    const land = within(await screen.findByRole("region", { name: "Services" }));
    click(land.getByRole("button", { expanded: false }));
    click(land.getByRole("button", { name: /^appointments\.js/ }));
    click(screen.getAllByRole("button", { name: /Break this/ })[0] as HTMLElement);
    click(await screen.findByRole("button", { name: "Show the list" }));
    expect(search().get("tab")).toBe("change");
    expect(search().get("path")).toBe("backend/src/services/appointments.js");
  });
});
