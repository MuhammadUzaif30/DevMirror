// @vitest-environment jsdom

import { act, cleanup, configure, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FileRole } from "@devmirror/shared";
import { groupFiles } from "./inventory";
import { buildMap } from "./model";
import ProjectPage from "./ProjectPage";
import css from "./project.css?raw";
import { sampleSource } from "./sample";
import type { ProjectSource } from "./source";

configure({ asyncUtilTimeout: 5_000 });
vi.setConfig({ testTimeout: 20_000 });

let isWide: boolean;

beforeEach(() => {
  isWide = true;
  localStorage.clear();
  window.history.replaceState(null, "", "/");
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
  vi.useRealTimers();
});

async function open(name: string) {
  render(<ProjectPage source={sampleSource(name) as ProjectSource} />);
  await screen.findByRole("region", { name: "Pages" });
}
const click = (element: HTMLElement) => fireEvent.click(element);
const guide = () => screen.queryByRole("region", { name: "How to read this" });
const inventory = () => screen.getByRole("complementary", { name: "Other files" });
const dots = () => screen.getByRole("button", { name: "Menu" });
function openInventory() {
  click(dots());
  click(screen.getByRole("button", { name: /^Other files/ }));
  return within(inventory());
}

describe("the explanation at the first visit", () => {
  it("says what dots, lines, sizes and dim dots are, and that nothing was run", async () => {
    await open("thumbify");
    const text = guide()?.textContent ?? "";
    for (const part of ["A dot", "A line", "A larger dot", "A dim dot"]) {
      expect(text).toContain(part);
    }
    expect(text).toContain("Read from the code. Nothing was run.");
    expect(text).toContain("A request runs from left to right: a page calls a route, checks can");
    // It stops nobody: the map can be used behind it.
    click(within(screen.getByRole("region", { name: "Models" })).getByRole("button"));
    expect(guide()).toBeTruthy();
  });

  it("comes once, for all projects, and again with Help", async () => {
    await open("thumbify");
    click(screen.getByRole("button", { name: "Got it" }));
    expect(guide()).toBeNull();
    // Its sentence is gone with it, and comes back with Help.
    expect(document.body.textContent).not.toContain("A request runs");
    cleanup();
    await open("medislot");
    expect(guide()).toBeNull();
    const help = screen.getByRole("button", { name: "Help" });
    click(help);
    expect(guide()).toBeTruthy();
    expect(guide()?.textContent).toContain("A request runs from left to right");
    expect(help.getAttribute("aria-pressed")).toBe("true");
    click(help);
    expect(guide()).toBeNull();
  });

  it("starts the tour, and is out of its way", async () => {
    await open("thumbify");
    click(screen.getByRole("button", { name: "Take the tour" }));
    expect(guide()).toBeNull();
    expect(document.body.textContent).toContain("Stop 1 of 5");
  });

  it("speaks of lists, not of dots, where there are only lists", async () => {
    isWide = false;
    await open("thumbify");
    expect(guide()?.textContent).toContain("Each group");
    expect(guide()?.textContent).toContain("A request runs from top to bottom");
    expect(guide()?.textContent).not.toMatch(/dot|line/);
  });
});

describe("the three dots", () => {
  it("open for a mouse that rests on them, not for one that passes", async () => {
    await open("thumbify");
    vi.useFakeTimers();
    const bar = screen.getByRole("navigation", { name: "Menu" });
    fireEvent.pointerEnter(bar, { pointerType: "mouse" });
    act(() => void vi.advanceTimersByTime(200));
    fireEvent.pointerLeave(bar, { pointerType: "mouse" });
    act(() => void vi.advanceTimersByTime(2_000));
    expect(bar.dataset["is"]).toBe("closed");
    // Nor while something is dragged below them.
    fireEvent.pointerEnter(bar, { pointerType: "mouse", buttons: 1 });
    act(() => void vi.advanceTimersByTime(2_000));
    expect(bar.dataset["is"]).toBe("closed");
  });

  it("stand at the end of the header, after the views, and a second click closes them", async () => {
    await open("medislot");
    const header = document.querySelector("header") as HTMLElement;
    const order = [...header.querySelectorAll("h1, [role=tab], .dp-switch button, .dp-dots")];
    expect(order[0]?.tagName).toBe("H1");
    expect(order.slice(1, 3).map(({ textContent }) => textContent)).toEqual([
      "Overview",
      "Request flow",
    ]);
    expect(order.at(-1)).toBe(dots());
    click(dots());
    expect(dots().getAttribute("aria-expanded")).toBe("true");
    click(dots());
    expect(dots().getAttribute("aria-expanded")).toBe("false");
  });

  it("say what they are", async () => {
    await open("thumbify");
    expect(dots().querySelectorAll("i")).toHaveLength(3);
    // They do not move by themselves.
    expect(css).not.toContain("infinite");
    expect(document.querySelector(".dp-tip")?.textContent).toBe("Menu");
  });
});

describe("the inventory", () => {
  it("has the real number of files in every group, all closed at first", async () => {
    await open("medislot");
    const own = openInventory();
    const { map } = await (async () => {
      const data = await (sampleSource("medislot") as ProjectSource).load();
      return { map: buildMap(data) };
    })();
    const groups = groupFiles(map.others);
    const sizes = [map.tests.length, ...groups.map(({ files }) => files.length)];
    // There is no group for documentation, because it would have no files.
    expect(sizes).toEqual([36, 95, 14]);
    const heads = own.getAllByRole("button", { expanded: false });
    expect(heads.map(({ textContent }) => textContent)).toEqual([
      "Tests 36",
      "Components and helpers 95",
      "Configuration and tooling 14",
    ]);
    expect(own.queryAllByRole("listitem")).toHaveLength(0);
    click(heads[0] as HTMLElement);
    expect(own.getAllByRole("listitem")).toHaveLength(36);
    expect(own.getAllByText(map.tests[0]?.reason as string).length).toBeGreaterThan(0);
    expect(own.getByText("These files were found. What they cover is not measured.")).toBeTruthy();
    click(heads[0] as HTMLElement);
    expect(own.queryAllByRole("listitem")).toHaveLength(0);
  });

  it("has no empty group, and says so when there are no tests", async () => {
    await open("thumbify");
    const own = openInventory();
    expect(own.queryByRole("button", { name: /^Tests/ })).toBeNull();
    expect(own.queryByRole("button", { name: / 0$/ })).toBeNull();
    expect(own.getByText("No test files were found in this repository.")).toBeTruthy();
  });

  it("is no part of the map, and goes back to the dots when it closes", async () => {
    await open("medislot");
    const before = screen.getAllByRole("region").length;
    openInventory();
    expect(document.querySelectorAll("[data-land]")).toHaveLength(7);
    expect(screen.getAllByRole("region").length).toBe(before + 3);
    expect(document.activeElement).toBe(inventory());
    fireEvent.keyDown(inventory(), { key: "Escape" });
    expect(screen.queryByRole("complementary", { name: "Other files" })).toBeNull();
    expect(document.activeElement).toBe(dots());
  });

  it("shows the code of a file, or says that there is none", async () => {
    await open("medislot");
    const own = openInventory();
    click(own.getByRole("button", { name: /^Tests/ }));
    const [file] = own.getAllByRole("listitem");
    click(within(file as HTMLElement).getByRole("button"));
    const link = await within(file as HTMLElement).findByRole("link", { name: /GitHub/ });
    // The whole file is meant: no lines are marked in the address.
    expect(link.getAttribute("href")).toMatch(/^https:\/\/github\.com\/[^#]+\.js\?plain=1$/);
  });

  it("puts every file in exactly one group, by the word of the analysis", async () => {
    for (const name of ["thumbify", "medislot"]) {
      const map = buildMap(await (sampleSource(name) as ProjectSource).load());
      const all = groupFiles(map.others).flatMap(({ files }) => files.map(({ path }) => path));
      expect(all.sort()).toEqual(map.others.map(({ path }) => path).sort());
    }
    const file = (path: string, detail: string | null): FileRole => ({
      ...({ role: "other", fileId: "f", place: null, reason: "" } as unknown as FileRole),
      path,
      detail,
    });
    const [helpers, tooling, rest] = groupFiles([
      file("a/Button.jsx", "component"),
      file("vite.config.js", "settings"),
      file("scripts/seed.mjs", null),
      file("README.md", null),
      file("src/data.ts", null),
    ]);
    expect(helpers?.files.map(({ path }) => path)).toEqual(["a/Button.jsx"]);
    expect(tooling?.files.map(({ path }) => path)).toEqual(["scripts/seed.mjs", "vite.config.js"]);
    expect(rest?.files.map(({ path }) => path)).toEqual(["README.md", "src/data.ts"]);
  });
});

describe("the colors of the checks", () => {
  it("has its first color among the choices, and can go back to it", async () => {
    await open("thumbify");
    const checks = within(screen.getByRole("region", { name: "Checks" }));
    click(checks.getByRole("button", { expanded: false }));
    click(checks.getByRole("button", { name: /^validate\.ts/ }));
    const cyan = () => checks.getByRole("button", { name: "cyan" });
    expect(cyan().getAttribute("aria-pressed")).toBe("true");
    click(checks.getByRole("button", { name: "pink" }));
    expect(cyan().getAttribute("aria-pressed")).toBe("false");
    click(cyan());
    expect(cyan().getAttribute("aria-pressed")).toBe("true");
  });
});
