// @vitest-environment jsdom

import { act, cleanup, configure, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PersonalItem } from "@devmirror/shared";
import ProjectPage from "./ProjectPage";
import { renderProject } from "./opened";
import { sampleSource } from "./sample";
import type { ProjectData, ProjectSource } from "./source";

configure({ asyncUtilTimeout: 5_000 });
vi.setConfig({ testTimeout: 20_000 });

const HOSTILE = "<img src=x onerror=alert(1)>\u202e";
let isWide: boolean;

beforeEach(() => {
  isWide = true;
  localStorage.clear();
  // jsdom draws nothing: the page must work without a picture.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  // Nor does it scroll.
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

const source = (name: string, own: Partial<ProjectSource> = {}): ProjectSource => ({
  ...(sampleSource(name) as ProjectSource),
  ...own,
});

async function open(name: string, own: Partial<ProjectSource> = {}) {
  await renderProject(source(name, own));
  screen.getByRole("region", { name: "Pages" });
}
const region = (name: string) => within(screen.getByRole("region", { name }));
const click = (element: HTMLElement) => fireEvent.click(element);
const openLand = (name: string) => click(region(name).getByRole("button", { expanded: false }));
/** The rows of an open territory. */
const row = (land: string, name: RegExp) => region(land).getByRole("button", { name });

describe("the overview", () => {
  it("names the six territories and Shared UI, with what each is", async () => {
    await open("thumbify");
    const heads = ["Pages", "API", "Checks", "Controllers", "Services", "Models", "Shared UI"].map(
      (name) => region(name).getByRole("button").textContent,
    );
    expect(heads).toEqual([
      "Pages 10What people see",
      "API 17Where pages send requests",
      "Checks 3Can stop a request",
      "Controllers 4Decide what happens",
      "Services 2Do the detailed work",
      "Models 2What gets saved",
      "Shared UI 5On every page",
    ]);
    // Files without a dot: 39 of them, and no tests.
    expect(screen.getByRole("button", { name: "Other files 39" })).toBeTruthy();
  });

  it("has one territory open at a time, with everything in it", async () => {
    await open("medislot");
    openLand("API");
    expect(region("API").getAllByRole("listitem")).toHaveLength(29);
    openLand("Models");
    expect(region("API").queryAllByRole("listitem")).toHaveLength(0);
    expect(region("Models").getAllByRole("listitem")).toHaveLength(3);
  });

  it("names what a selected shape is connected to in all the other territories", async () => {
    await open("thumbify");
    openLand("Services");
    click(row("Services", /^usage\.ts/));
    expect(
      region("Controllers")
        .getAllByRole("listitem")
        .map((one) => one.textContent),
    ).toEqual(["UserController.ts", "ThumbnailController.ts"]);
    expect(region("Models").getAllByRole("listitem")).toHaveLength(2);
    // How many it works together with says nothing: that sentence is gone.
    expect(screen.queryByText(/works together with \d/)).toBeNull();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(region("Controllers").queryAllByRole("listitem")).toHaveLength(0);
  });

  it("goes from a connected shape to its own territory", async () => {
    await open("thumbify");
    openLand("Services");
    click(row("Services", /^usage\.ts/));
    click(row("Models", /^User$/));
    expect(row("Models", /^User/).getAttribute("aria-expanded")).toBe("true");
  });

  it("says who may open a page", async () => {
    await open("medislot");
    click(screen.getByRole("button", { name: "Admin website" }));
    openLand("Pages");
    expect(row("Pages", /^Add a doctor/).textContent).toContain("Only admin");
    expect(row("Pages", /^Doctor's profile/).textContent).toContain("Only doctor");
  });

  it("has every text of an opened list in full: name, text, then address and lock", async () => {
    const data = await source("thumbify").load();
    const long = `${"A long text that nobody cuts. ".repeat(12)}This is its end.`;
    const [one, other, ...purposes] = data.purposes.filter(({ role }) => role === "api_route");
    const load = async () =>
      ({
        ...data,
        purposes: [{ ...one, text: long }, { ...other, writtenBy: "person" }, ...purposes],
      }) as ProjectData;
    await open("thumbify", { load });
    openLand("API");
    const list = document.querySelector(".dp-list") as Element;
    expect(list.querySelectorAll(".dp-ai")).toHaveLength(1);
    expect(list.firstElementChild?.textContent).toBe("Written by AI, if nothing else is said");
    const rows = [...list.querySelectorAll(".dp-row-words")];
    expect(rows).toHaveLength(17);
    const words = (row: Element | undefined) =>
      [...(row?.children ?? [])].map(({ textContent }) => textContent);
    const [, text, where] = words(rows.find(({ textContent }) => textContent?.includes(long)));
    expect(text).toBe(long);
    expect(where?.startsWith(one?.path ?? "?")).toBe(true);
    const byPerson = rows.filter(({ textContent }) =>
      textContent?.includes("Text by a person, name by AI"),
    );
    expect(byPerson).toHaveLength(1);
    expect(byPerson[0]?.textContent).toContain(other?.text);
  });

  it("never calls the words of an AI something else", async () => {
    const data = await source("thumbify").load();
    const isAuth = ({ path }: { path: string }) => path.endsWith("AuthControllers.ts");
    const [own] = data.purposes.filter(isAuth);
    const marks = async (change: Partial<ProjectData>) => {
      await open("thumbify", { load: async () => ({ ...data, ...change }) as ProjectData });
      openLand("Controllers");
      const text = [...document.querySelectorAll(".dp-list .dp-row-words")]
        .map(({ textContent }) => textContent ?? "")
        .find((one) => one.startsWith("AuthControllers"));
      cleanup();
      return text;
    };
    const purposes = data.purposes.filter((one) => !isAuth(one));
    // Nobody describes it: it is made of the names of its routes.
    expect(await marks({ purposes })).toContain("Some of these names were written by AI");
    expect(await marks({ purposes, actions: [], routes: [] })).toContain("Read from the code");
    const byPerson = [...purposes, { ...own, writtenBy: "person" }] as ProjectData["purposes"];
    expect(await marks({ purposes: byPerson })).toContain("Written by a person");
  });

  it("explains what is selected: what it is for, who says so, and what it does", async () => {
    await open("thumbify");
    openLand("Pages");
    expect(region("Pages").getByText(/A page is one screen of the website/)).toBeTruthy();
    click(row("Pages", /^Preview/));
    const card = within(region("Pages").getByRole("region", { name: "About Preview" }));
    expect(
      card.getByText("Shows how your thumbnail and title would look on a YouTube page."),
    ).toBeTruthy();
    expect(card.getByText("Written by AI")).toBeTruthy();
    expect(card.getByText("Who may open it")).toBeTruthy();
    // A login check that was not recognised looks the same as none.
    expect(
      card.getByText("Everyone, as far as the code shows. No login check was found."),
    ).toBeTruthy();
    for (const name of ["Break this", "Add a note", "Hide"]) {
      expect(card.getByRole("button", { name })).toBeTruthy();
    }
  });

  it("shows the facts alone where nobody has written what it is for", async () => {
    const load = async () => ({ ...(await source("thumbify").load()), purposes: [] });
    await open("thumbify", { load });
    openLand("Models");
    click(row("Models", /^User/));
    expect(region("Models").getByText("What is stored")).toBeTruthy();
    expect(screen.queryByText("Written by AI")).toBeNull();
    expect(document.querySelector(".dp-explain .dp-purpose")).toBeNull();
  });

  it("keeps the failures that every page has behind More", async () => {
    await open("medislot");
    openLand("Pages");
    click(row("Pages", /^My appointments/));
    const wrong = () => region("Pages").getByRole("region", { name: "What can go wrong" });
    const before = within(wrong()).getAllByRole("listitem").length;
    expect(before).toBeLessThanOrEqual(3);
    click(within(wrong()).getByRole("button", { name: "More" }));
    expect(within(wrong()).getAllByRole("listitem").length).toBeGreaterThan(before);
  });

  it("shows text from a repository as text", async () => {
    const load = async () => {
      const data = await source("thumbify").load();
      const [page, next, ...pages] = data.overview.pages;
      return {
        ...data,
        // Nobody has written a name: then the one of the code is used.
        pages: [],
        overview: { ...data.overview, pages: [page, { ...next, name: HOSTILE }, ...pages] },
      } as ProjectData;
    };
    await open("thumbify", { load });
    openLand("Pages");
    const all = region("Pages").queryByRole("button", { name: /^Show all/ });
    if (all) click(all);
    expect(region("Pages").getByText("<img src=x onerror=alert(1)>\\u{202e}")).toBeTruthy();
    expect(document.querySelector("img")).toBeNull();
  });
});

describe("the tour", () => {
  const tour = () => within(screen.getByRole("region", { name: "Tour" }));
  const title = () => tour().getByRole("heading").textContent;

  it("goes through five stops with the buttons and the arrow keys, and closes", async () => {
    await open("thumbify");
    click(screen.getByRole("button", { name: "Give me a tour" }));
    expect(title()).toContain("App.tsx");
    expect(tour().getByText(/Stop 1 of 5/)).toBeTruthy();
    click(tour().getByRole("button", { name: "Next" }));
    expect(title()).toBe("Login");
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect(title()).toContain("server.ts");
    fireEvent.keyDown(document.body, { key: "ArrowLeft" });
    expect(title()).toBe("Login");
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Tour" })).toBeNull();
  });

  it("follows the selected website, and ends with one thing to look at", async () => {
    await open("medislot");
    click(screen.getByRole("button", { name: "Admin website" }));
    click(screen.getByRole("button", { name: "Give me a tour" }));
    expect(title()).toContain("admin/src/App.jsx");
    for (let i = 0; i < 4; i += 1) fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect(tour().getByText(/Stop 5 of 5/)).toBeTruthy();
    click(tour().getByRole("button", { name: "Show me" }));
    expect(screen.queryByRole("region", { name: "Tour" })).toBeNull();
    expect(screen.getByRole("region", { name: /^About (?!this project)/ })).toBeTruthy();
  });
});

describe("loose ends", () => {
  it("are announced once, and only shown on the shape afterwards", async () => {
    await open("thumbify");
    click(screen.getByRole("button", { name: "Show me" }));
    expect(row("Pages", /^Contact/).getAttribute("aria-expanded")).toBe("true");
    expect(region("Pages").getByText("Possible loose end.")).toBeTruthy();
    expect(screen.queryByText("1 possible loose end found")).toBeNull();
    cleanup();
    await open("thumbify");
    expect(screen.queryByText("1 possible loose end found")).toBeNull();
  });

  it("are not mentioned when there are none", async () => {
    await open("medislot");
    expect(screen.queryByText(/loose end/)).toBeNull();
  });
});

const LANDS = /^(Pages|API|Checks|Controllers|Services|Models|Shared UI)$/;

describe("Break this", () => {
  const card = (name: string) => within(screen.getByRole("region", { name }));
  const breakUsage = (what: RegExp) => {
    openLand("Services");
    click(row("Services", /^usage\.ts/));
    click(row("Services", what));
  };

  it("says at once what could be affected and why, and can be repaired", async () => {
    await open("thumbify");
    breakUsage(/^Break only getDailyUsage$/);
    await screen.findByRole("heading", { name: "Could affect 4 pages and 2 flows" });
    // The card says it. There is no second message.
    expect(screen.queryByText(/What turns red could be affected/)).toBeNull();
    const own = card("What getDailyUsage could affect");
    expect(own.getAllByRole("listitem")).toHaveLength(6);
    // First what people do, in the words of the Request flow. The reason is said once.
    expect(own.getAllByRole("button", { name: /thumbnail/i })[0]?.textContent).toMatch(
      /^Generate a thumbnail/,
    );
    expect(own.getAllByText("All of them go through getDailyUsage.")).toHaveLength(1);
    expect(own.getAllByText("They use getDailyUsage directly.")).toHaveLength(1);
    expect(own.getByText(/64 other files and 13 other flows/)).toBeTruthy();
    expect(own.getByText("What DevMirror cannot see:")).toBeTruthy();
    expect(own.queryByRole("checkbox")).toBeNull();
    click(own.getByRole("button", { name: "Show all 11" }));
    expect(own.getAllByRole("heading", { level: 4 }).map((one) => one.textContent)).toEqual([
      "What users notice first",
      "In the code, nearest first",
      "Tests to run",
    ]);
    expect(own.getAllByRole("listitem")).toHaveLength(11);
    expect(own.getByText("No test covers this.")).toBeTruthy();
    click(own.getByRole("button", { name: "Repair" }));
    expect(screen.queryByRole("heading", { name: /Could affect/ })).toBeNull();
    expect(document.querySelector(".is-hurt")).toBeNull();

    click(row("Services", /^Break this$/));
    await screen.findByRole("heading", { name: "Could affect 4 pages and 2 flows" });
    expect(card("What usage.ts could affect").getByText(/requests on this map/)).toBeTruthy();
    expect(region("Models").queryAllByRole("listitem")).toHaveLength(0);
  });

  it("keeps every territory beside the card, and every dot a dot on the closed map", async () => {
    await open("thumbify");
    breakUsage(/^Break this$/);
    await screen.findByRole("heading", { name: /Could affect/ });
    const stage = document.querySelector<HTMLElement>(".dp-stage");
    const taken = Number.parseFloat(stage?.style.getPropertyValue("--taken") ?? "");
    expect(taken).toBeGreaterThan(280);
    click(screen.getByRole("button", { name: "Close Services" }));
    // No names in between that the red lines could run through.
    expect(document.querySelectorAll(".dp-land .dp-row")).toHaveLength(0);
    expect(screen.getAllByRole("region", { name: LANDS })).toHaveLength(7);
    click(screen.getByRole("button", { name: "Repair" }));
    expect(stage?.style.getPropertyValue("--taken")).toBe("0px");
  });

  it("lights up the shape of the line that is pointed at", async () => {
    await open("thumbify");
    breakUsage(/^Break only getDailyUsage$/);
    await screen.findByRole("heading", { name: /Could affect/ });
    const own = card("What getDailyUsage could affect");
    const line = own.getByText("getUsage").closest("li") as HTMLElement;
    fireEvent.pointerEnter(line);
    const lit = () => [...document.querySelectorAll(".dp-row.is-pointed")];
    expect(lit().map(({ textContent }) => textContent)).toEqual(["UserController.ts"]);
    fireEvent.pointerLeave(line);
    expect(lit()).toHaveLength(0);
    fireEvent.focus(line);
    expect(lit()).toHaveLength(1);
  });

  it("says when the list is cut", async () => {
    const real = source("thumbify");
    await open("thumbify", {
      changeCheck: async (fileId, symbol) => {
        const check = await real.changeCheck(fileId, symbol);
        return check && { ...check, truncated: true };
      },
    });
    breakUsage(/^Break only getDailyUsage$/);
    expect(await screen.findByText(/This list is not complete/)).toBeTruthy();
  });

  it("says so when the check fails, and claims nothing", async () => {
    await open("thumbify", { changeCheck: () => Promise.reject(new Error("offline")) });
    openLand("Services");
    click(row("Services", /^usage\.ts/));
    click(row("Services", /^Break this$/));
    expect((await screen.findByRole("alert")).textContent).toContain("could not be checked");
    expect(screen.queryByText(/could be affected|Could affect/)).toBeNull();
  });

  it("drops an answer that comes after something else was asked", async () => {
    const waiting: ((value: null) => void)[] = [];
    await open("thumbify", { changeCheck: () => new Promise((done) => waiting.push(done)) });
    openLand("Services");
    click(row("Services", /^usage\.ts/));
    click(row("Services", /^Break only getDailyUsage$/));
    click(row("Services", /^Break this$/));
    await act(async () => waiting[1]?.(null));
    await act(async () => waiting[0]?.(null));
    expect(screen.getByText("If usage.ts breaks")).toBeTruthy();
    expect(screen.queryByText("If getDailyUsage breaks")).toBeNull();
  });
});

describe("changing the map", () => {
  async function withUser() {
    const saved: (readonly PersonalItem[])[] = [];
    await open("medislot", {
      savePersonal: async (_version, items) => {
        saved.push(items);
        return 1;
      },
    });
    openLand("Models");
    click(row("Models", /^User/));
    /** What is saved when the page goes away: then nobody has to wait for it. */
    return async () => {
      await act(async () => {
        fireEvent(window, new Event("pagehide"));
      });
      return saved.at(-1);
    };
  }

  it("keeps a note as plain text, and undoes and redoes it with the keyboard", async () => {
    const saved = await withUser();
    click(row("Models", /^Add a note$/));
    const field = screen.getByRole("textbox", { name: "Note" });
    fireEvent.change(field, { target: { value: "<b>people</b>" } });
    fireEvent.keyDown(field, { key: "Enter" });
    // The keyboard goes on where the note is now.
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "<b>people</b>" }));
    expect(await saved()).toMatchObject([{ note: "<b>people</b>", role: "model" }]);
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    expect(screen.queryByRole("button", { name: "<b>people</b>" })).toBeNull();
    expect(await saved()).toEqual([]);
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true, shiftKey: true });
    expect(screen.getByRole("button", { name: "<b>people</b>" })).toBeTruthy();
  });

  it("says how many shapes are hidden, and brings them back", async () => {
    await withUser();
    click(row("Models", /^Hide$/));
    expect(region("Models").queryByRole("button", { name: /^User/ })).toBeNull();
    // Its button is gone. The menu is where it can be brought back.
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Menu" }));
    click(screen.getByRole("button", { name: "1 hidden" }));
    click(screen.getByRole("button", { name: "Show User" }));
    expect(row("Models", /^User/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /hidden$/ })).toBeNull();
  });

  it("hides a whole territory", async () => {
    await withUser();
    fireEvent.keyDown(document.body, { key: "Escape" });
    click(row("Models", /^Hide all of Models$/));
    expect(screen.queryByRole("region", { name: "Models" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Menu" }));
    expect(screen.getByRole("button", { name: "1 hidden" })).toBeTruthy();
  });

  it("asks before it resets, and even that can be undone", async () => {
    const saved = await withUser();
    click(row("Models", /^pink$/));
    click(screen.getByRole("button", { name: "Reset" }));
    expect(await saved()).toHaveLength(1);
    click(screen.getByRole("button", { name: "Keep it" }));
    expect(await saved()).toHaveLength(1);
    click(screen.getByRole("button", { name: "Reset" }));
    click(screen.getByRole("button", { name: "Reset all" }));
    expect(await saved()).toEqual([]);
    click(screen.getByRole("button", { name: "Undo" }));
    expect(await saved()).toHaveLength(1);
  });

  it("says when a change could not be saved", async () => {
    await open("medislot", { savePersonal: () => Promise.reject(new Error("offline")) });
    openLand("Models");
    click(row("Models", /^User/));
    click(row("Models", /^pink$/));
    fireEvent(window, new Event("pagehide"));
    expect((await screen.findByRole("alert")).textContent).toContain("could not be saved");
  });

  it("opens a territory with the keyboard, also after it was dragged", async () => {
    await withUser();
    fireEvent.keyDown(document.body, { key: "Escape" });
    fireEvent.keyDown(document.body, { key: "Escape" });
    const head = region("Pages").getAllByRole("button")[0] as HTMLElement;
    // jsdom does not have it.
    Element.prototype.setPointerCapture = () => undefined;
    const mouse = { button: 0, pointerId: 1, pointerType: "mouse" };
    fireEvent.pointerDown(head, { ...mouse, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(head, { ...mouse, clientX: 60, clientY: 60 });
    fireEvent.pointerUp(head, { ...mouse, clientX: 60, clientY: 60 });
    // The click at the end of the drag opens nothing, Enter does.
    fireEvent.click(head, { detail: 1 });
    expect(head.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(head, { detail: 0 });
    expect(head.getAttribute("aria-expanded")).toBe("true");
  });

  it("moves and sizes a territory with the keyboard", async () => {
    const saved = await withUser();
    // Next to an open territory, the others have their fixed place.
    fireEvent.keyDown(document.body, { key: "Escape" });
    fireEvent.keyDown(document.body, { key: "Escape" });
    const head = region("Pages").getAllByRole("button")[0] as HTMLElement;
    fireEvent.keyDown(head, { key: "ArrowDown", shiftKey: true });
    expect(await saved()).toMatchObject([{ path: "", role: "page", size: null }]);
    expect((await saved())?.[0]?.position).not.toBeNull();
    fireEvent.keyDown(head, { key: "+" });
    expect((await saved())?.[0]?.size).not.toBeNull();
  });
});

describe("on a small screen", () => {
  it("lists the same, with the connections in words", async () => {
    isWide = false;
    await open("thumbify");
    openLand("Services");
    click(row("Services", /^usage\.ts/));
    expect(region("Services").getByText("Works together with:")).toBeTruthy();
    expect(
      region("Services").getByText(/ThumbnailController\.ts, UserController\.ts/),
    ).toBeTruthy();
    click(row("Services", /^Break this$/));
    const card = await screen.findByRole("region", { name: "What usage.ts could affect" });
    // Below its row.
    expect(card.previousElementSibling?.textContent).toContain("usage.ts");
    expect(region("Controllers").getByText("2 could break")).toBeTruthy();
    openLand("Controllers");
    expect(row("Controllers", /^UserController/).textContent).toContain("Could break, 1 step away");
  });
});

describe("a project that cannot be traced", () => {
  it("says why, and keeps the folder map", async () => {
    render(<ProjectPage folderMap={<a href="/map">Folder map</a>} source={source("next")} />);
    expect(await screen.findByText(/Next\.js is not supported yet/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Folder map" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Pages" })).toBeNull();
  });

  it("shows the reasons when only a part was traced", async () => {
    await open("java");
    expect(region("Java server").getByText("DevMirror can't read Java yet")).toBeTruthy();
  });

  it("can be loaded again after a failure", async () => {
    const real = source("thumbify");
    const load = vi.fn(real.load).mockRejectedValueOnce(new Error("offline"));
    render(<ProjectPage source={{ ...real, load }} />);
    click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("region", { name: "Pages" })).toBeTruthy();
  });
});
