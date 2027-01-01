// @vitest-environment jsdom

import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TextReport, WrittenText } from "@devmirror/shared";
import ProjectPage from "./ProjectPage";
import { keyOf, useOwnReports, withoutHidden } from "./reports";
import { previewSource, sampleSource } from "./sample";
import { NO_TEXTS, type ProjectSource, SourceError } from "./source";

configure({ asyncUtilTimeout: 5_000 });
vi.setConfig({ testTimeout: 20_000 });

const clean = () => {
  localStorage.clear();
  localStorage.setItem("devmirror:overview-guide-seen", "1");
};
let isWide: boolean;
beforeEach(() => {
  clean();
  isWide = true;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  Element.prototype.scrollBy = () => undefined;
  Element.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("min-width") ? isWide : query.includes("reduced-motion"),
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

const AI = "Written by AI";
const FACT = /^A MERN project/;
const WRONG = { name: "This is wrong" };
const UNDO = { name: "Undo: show the AI text again" };
const NOTE = { name: "What is wrong?" };
const region = (name: string) => within(screen.getByRole("region", { name }));
const about = () => region("About this project");
/** What is read out at the text of the project. */
const said = () => document.querySelector(".dp-project-about [role=status]")?.textContent;

/** The page with the texts. What it asks of the API is counted. */
async function open(own: Partial<ProjectSource> = {}, search = "") {
  window.history.replaceState(null, "", `/${search}`);
  const source = { ...previewSource("ready"), ...own };
  const { explanations, reports } = source;
  let isAnswered = false;
  source.explanations = async (known, signal) => {
    const found = (await explanations?.(known, signal)) ?? null;
    isAnswered = true;
    return found;
  };
  const calls: unknown[][] = [];
  if (reports) {
    source.reports = {
      add: (texts) => (calls.push(["add", texts]), reports.add(texts)),
      note: (id, note) => (calls.push(["note", id, note]), reports.note(id, note)),
      remove: (id) => (calls.push(["remove", id]), reports.remove(id)),
    };
  }
  const show = async () => {
    isAnswered = false;
    render(<ProjectPage source={source} />);
    await waitFor(() => expect(isAnswered).toBe(true));
    await act(async () => undefined);
  };
  await show();
  return {
    calls,
    reload: async () => {
      cleanup();
      clean();
      await show();
    },
  };
}
const press = (button: HTMLElement) =>
  act(async () => {
    button.focus();
    fireEvent.click(button);
  });

describe("This is wrong", () => {
  it("hides the text with one click, shows the facts, and Undo brings it back", async () => {
    const { calls } = await open();
    const text = document.querySelector(".dp-project-about p")?.textContent;
    await press(about().getByRole("button", WRONG));
    expect(about().getByText(FACT)).toBeTruthy();
    expect(about().queryByText(AI)).toBeNull();
    expect(about().queryByRole("button", WRONG)).toBeNull();
    expect(said()).toContain("hidden for you");
    // The keyboard goes on where the button was.
    expect(document.activeElement).toBe(about().getByRole("button", UNDO));
    await press(about().getByRole("button", UNDO));
    expect(document.querySelector(".dp-project-about p")?.textContent).toBe(text);
    expect(about().getByText(AI)).toBeTruthy();
    expect(document.activeElement).toBe(about().getByRole("button", WRONG));
    expect(calls).toEqual([
      ["add", [{ kind: "about", text, writtenBy: "ai" }]],
      ["remove", "report-1"],
    ]);
  });

  it("stays hidden after a reload, with its note, which is plain text", async () => {
    const { calls, reload } = await open();
    await press(about().getByRole("button", WRONG));
    await press(about().getByRole("button", NOTE));
    const field = about().getByRole("textbox", NOTE);
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, {
      target: { value: " <img src=x onerror=alert(1)>\u0000\u001b[2J\u202eno shop " },
    });
    await act(async () => fireEvent.keyDown(field, { key: "Enter" }));
    expect(calls.at(-1)).toEqual([
      "note",
      "report-1",
      "<img src=x onerror=alert(1)>[2J\u202eno shop",
    ]);
    await reload();
    expect(about().getByText(FACT)).toBeTruthy();
    // What turns words around is shown, and not obeyed.
    expect(about().getByText("<img src=x onerror=alert(1)>[2J\\u{202e}no shop")).toBeTruthy();
    expect(document.querySelector("img")).toBeNull();
    await press(about().getByRole("button", UNDO));
    await reload();
    expect(about().getByText(AI)).toBeTruthy();
  });

  it("Escape keeps no note, and the text stays hidden", async () => {
    const { calls } = await open();
    await press(about().getByRole("button", WRONG));
    await press(about().getByRole("button", NOTE));
    const field = about().getByRole("textbox", NOTE);
    fireEvent.change(field, { target: { value: "no" } });
    await act(async () => fireEvent.keyDown(field, { key: "Escape" }));
    expect(document.activeElement).toBe(about().getByRole("button", NOTE));
    expect(about().getByText(FACT)).toBeTruthy();
    expect(calls).toHaveLength(1);
  });

  it.each([
    [new SourceError({ isOffline: true }), /could not be saved/],
    [new SourceError({ code: "TEXT_UNKNOWN" }), /has changed/],
    [new SourceError({ code: "REPORTS_FULL" }), /as many texts/],
  ])("brings the text back if it could not be saved: %s", async (error, sentence) => {
    const { reports } = previewSource("ready");
    await open({ reports: { ...reports!, add: () => Promise.reject(error) } });
    await press(about().getByRole("button", WRONG));
    await waitFor(() => expect(said()).toMatch(sentence));
    expect(about().getByText(AI)).toBeTruthy();
    expect(document.activeElement).toBe(about().getByRole("button", WRONG));
  });

  it("is at an opened part of the map, and at no row of a list", async () => {
    await open();
    fireEvent.click(region("Pages").getByRole("button", { expanded: false }));
    expect(region("Pages").queryByRole("button", WRONG)).toBeNull();
    await press(region("Pages").getByRole("button", { name: /^YouTube preview/ }));
    const card = () => within(region("Pages").getByRole("region", { name: /^About / }));
    await press(card().getByRole("button", WRONG));
    expect(card().queryByText(/by AI$/)).toBeNull();
    expect(card().getByRole("button", UNDO)).toBeTruthy();
    // Its name was by the AI, too, and the text of the project is another one.
    expect(region("Pages").queryByRole("button", { name: /^YouTube preview/ })).toBeNull();
    expect(about().getByText(AI)).toBeTruthy();
  });

  it("is at an opened action: no name of its route or of another action takes its place", async () => {
    const { calls } = await open({}, "?tab=flow");
    const preview = () => region("Preview");
    const name = () => preview().getByRole("heading").textContent;
    expect(name()).toBe("Generate a thumbnail");
    await press(preview().getByRole("button", WRONG));
    // Only what the code says.
    expect(preview().queryByText(/by AI$/)).toBeNull();
    expect(name()).not.toMatch(/shortcut/);
    // Its route had the same name.
    const [, texts] = calls[0] as [string, WrittenText[]];
    expect(texts.map(({ kind }) => kind)).toEqual(["action", "route"]);
    // The other way to do the same has still its own text.
    expect(screen.getByRole("button", { name: /^Generate with shortcut/ })).toBeTruthy();
    await press(preview().getByRole("button", UNDO));
    expect(name()).toBe("Generate a thumbnail");
  });

  it("leaves another name by the AI, marked as such, until somebody calls it wrong, too", async () => {
    const own = previewSource("ready");
    await open(
      {
        ...own,
        explanations: async (known, signal) => {
          const found = await own.explanations?.(known, signal);
          if (!found) return null;
          const routes = found.answer.routes.map((one) =>
            one.path === "POST /api/thumbnail/generate" ? { ...one, name: "Draw it" } : one,
          );
          return { ...found, answer: { ...found.answer, routes } };
        },
      },
      "?tab=flow",
    );
    const preview = () => region("Preview");
    await press(preview().getByRole("button", WRONG));
    expect(preview().getByRole("heading").textContent).toBe("Draw it");
    expect(preview().getByText("The name was written by AI")).toBeTruthy();
    await press(preview().getByRole("button", WRONG));
    expect(preview().queryByText(/by AI$/)).toBeNull();
    expect(preview().getAllByRole("button", UNDO)).toHaveLength(2);
  });

  it("is at a step on a phone: in its note and in its panel", async () => {
    isWide = false;
    const flow = (await sampleSource("thumbify")!.load()).flows.find(({ title }) =>
      /generate/i.test(title),
    )!;
    await open({}, `?tab=flow&flow=${flow.id}`);
    const note = () => within(document.querySelector<HTMLElement>(".df-note")!);
    await waitFor(() => expect(note().getByRole("button", WRONG)).toBeTruthy());
    const before = document.querySelector(".df-note p")?.textContent;
    await press(note().getByRole("button", WRONG));
    expect(document.querySelector(".df-note p")?.textContent).not.toBe(before);
    expect(note().queryByText(AI)).toBeNull();
    expect(note().getByRole("button", UNDO)).toBeTruthy();
  });

  it("is in the panel of a step", async () => {
    const flow = (await sampleSource("thumbify")!.load()).flows.find(({ title }) =>
      /generate/i.test(title),
    )!;
    const { calls } = await open({}, `?tab=flow&flow=${flow.id}`);
    const panel = () => within(document.querySelector<HTMLElement>(".df-panel")!);
    // Every step on its own.
    await act(async () => fireEvent.keyDown(document.body, { key: "s" }));
    // The first step that the AI has written something about.
    for (const step of document.querySelectorAll<HTMLElement>("[data-step]")) {
      await press(step);
      if (document.querySelector(".df-panel") && panel().queryByRole("button", WRONG)) break;
    }
    const text = () => document.querySelector(".df-panel-text")?.textContent;
    const before = text();
    expect(before).toContain(AI);
    await press(panel().getByRole("button", WRONG));
    expect(text()).not.toBe(before);
    expect(text()).not.toContain(AI);
    expect((calls[0]?.[1] as WrittenText[]).map(({ kind }) => kind)).toEqual(["step"]);
    expect(document.activeElement).toBe(panel().getByRole("button", UNDO));
    await press(panel().getByRole("button", UNDO));
    expect(text()).toBe(before);
  });

  it("is at a stop of the tour, which stays where it is", async () => {
    await open();
    await press(screen.getByRole("button", { name: "Give me a tour" }));
    const tour = () => region("Tour");
    for (let at = 0; at < 4 && !tour().queryByRole("button", WRONG); at += 1) {
      await press(tour().getByRole("button", { name: /^Next/ }));
    }
    const stop = () => tour().getByText(/^Stop \d of/).textContent;
    // It can have written the text, or only the name.
    const byAi = () => tour().queryAllByText(/by AI$/).length;
    const [at, count] = [stop(), byAi()];
    expect(count).toBe(1);
    await press(tour().getByRole("button", WRONG));
    expect(stop()).toBe(at);
    expect(byAi()).toBe(0);
    await press(tour().getByRole("button", UNDO));
    expect([stop(), byAi()]).toEqual([at, count]);
  });

  it("keeps two ways to do the same apart, each with its own Undo", async () => {
    await open({}, "?tab=flow");
    const preview = () => region("Preview");
    const rows = () => document.querySelectorAll(".df-scroll li button").length;
    const before = rows();
    await press(preview().getByRole("button", WRONG));
    await press(screen.getByRole("button", { name: /^Generate with shortcut/ }));
    await press(preview().getByRole("button", WRONG));
    expect(rows()).toBe(before);
    expect(document.activeElement).toBe(preview().getByRole("button", UNDO));
    await press(preview().getByRole("button", UNDO));
    expect(rows()).toBe(before);
    expect(preview().getByRole("button", WRONG)).toBeTruthy();
  });

  it("goes on at the Undo of what was hidden last", async () => {
    const own = previewSource("ready");
    await open(
      {
        ...own,
        explanations: async (known, signal) => {
          const found = await own.explanations?.(known, signal);
          if (!found) return null;
          const routes = found.answer.routes.map((one) =>
            one.path === "POST /api/thumbnail/generate" ? { ...one, name: "Draw it" } : one,
          );
          return { ...found, answer: { ...found.answer, routes } };
        },
      },
      "?tab=flow",
    );
    const preview = () => region("Preview");
    await press(preview().getByRole("button", WRONG));
    await press(preview().getByRole("button", WRONG));
    expect(document.activeElement).toBe(preview().getAllByRole("button", UNDO)[1]);
  });

  it("keeps a note that could not be saved, for the next try", async () => {
    const { reports } = previewSource("ready");
    let isOffline = true;
    const note = vi.fn((id: string, text: string | null) =>
      isOffline ? Promise.reject(new SourceError({ isOffline })) : reports!.note(id, text),
    );
    await open({ reports: { ...reports!, note } });
    await press(about().getByRole("button", WRONG));
    const write = async (text?: string) => {
      await press(about().getByRole("button", NOTE));
      const field = about().getByRole<HTMLTextAreaElement>("textbox", NOTE);
      const found = field.value;
      if (text !== undefined) fireEvent.change(field, { target: { value: text } });
      await act(async () => fireEvent.keyDown(field, { key: "Enter" }));
      return found;
    };
    expect(await write("It sells no shoes.")).toBe("");
    await waitFor(() => expect(said()).toMatch(/could not be saved/));
    isOffline = false;
    expect(await write()).toBe("It sells no shoes.");
    await waitFor(() => expect(about().getByText("It sells no shoes.")).toBeTruthy());
    expect(note).toHaveBeenCalledTimes(2);
  });

  it("is not there without AI, and not where nobody keeps anything", async () => {
    await open({ ...previewSource("off") });
    expect(screen.queryByRole("button", WRONG)).toBeNull();
    cleanup();
    const source = previewSource("ready");
    delete source.reports;
    render(<ProjectPage source={source} />);
    await waitFor(() => expect(about().getByText(AI)).toBeTruthy());
    expect(screen.queryByRole("button", WRONG)).toBeNull();
  });
});

const ai = { writtenBy: "ai" } as const;
const TEXT: WrittenText = { kind: "about", text: "A shop.", ...ai };

describe("what is hidden", () => {
  it("is the same text only, on any line, and never the text of a person", () => {
    const step = { path: "a", line: 1, name: "b", label: "c", text: "d", ...ai };
    const hidden = new Set([keyOf(TEXT), keyOf({ kind: "step", ...step })]);
    const texts = {
      ...NO_TEXTS,
      about: { text: "A shop.", ...ai },
      steps: [
        { ...step, line: 7 },
        { ...step, text: "new" },
      ],
    };
    expect(withoutHidden(texts, hidden)).toEqual({
      ...NO_TEXTS,
      unnamed: new Map(),
      steps: [{ ...step, text: "new" }],
    });
    const about = { text: "A new text.", ...ai };
    expect(withoutHidden({ ...texts, about }, hidden).about).toBe(about);
    const person = { text: "A shop.", writtenBy: "person" } as const;
    expect(withoutHidden({ ...texts, about: person }, hidden).about).toBe(person);
  });

  const hook = (
    reports: Partial<NonNullable<ProjectSource["reports"]>>,
    saved: TextReport[] = [],
  ) =>
    renderHook(({ now }) => useOwnReports({ reports } as unknown as ProjectSource, now), {
      initialProps: { now: saved as readonly TextReport[] },
    });

  it("Undo waits for the first request, and then takes back what it saved", async () => {
    let answer: (report: TextReport) => void = () => undefined;
    const add = vi.fn(() => new Promise<TextReport>((resolve) => (answer = resolve)));
    const remove = vi.fn(async () => undefined);
    const { result } = hook({ add, remove });
    act(() => result.current.hide([TEXT]));
    act(() => result.current.undo(result.current.all[0]!.key));
    expect(result.current.all).toEqual([]);
    await act(async () => undefined);
    expect(remove).not.toHaveBeenCalled();
    await act(async () => answer({ id: "r1", texts: [TEXT], note: null }));
    expect(remove).toHaveBeenCalledWith("r1");
  });

  it("is hidden again if Undo could not be saved, but not if it was gone already", async () => {
    const saved = [{ id: "r1", texts: [TEXT], note: null }];
    for (const [error, left] of [
      [new SourceError({ isOffline: true }), 1],
      [new SourceError({ code: "NOT_FOUND" }), 0],
    ] as const) {
      const { result } = hook({ remove: () => Promise.reject(error) }, saved);
      await act(async () => result.current.undo("r1"));
      expect(result.current.all).toHaveLength(left);
      expect(result.current.trouble === null).toBe(left === 0);
    }
  });

  it("does not come back with an older answer, and is there once after a newer one", async () => {
    const report = { id: "r1", texts: [TEXT], note: null };
    const { rerender, result } = hook({
      add: async () => report,
      remove: async () => undefined,
    });
    await act(async () => result.current.hide([TEXT]));
    rerender({ now: [report] });
    expect(result.current.all).toHaveLength(1);
    await act(async () => result.current.undo(result.current.all[0]!.key));
    expect(result.current.all).toEqual([]);
    rerender({ now: [{ ...report }] });
    expect(result.current.hidden.size).toBe(0);
  });

  it("keeps all of it hidden when a later answer knows less of it", async () => {
    const name: WrittenText = { kind: "page", pageId: "p1", name: "Shop", ...ai };
    const report = { id: "r1", texts: [TEXT, name], note: null };
    const { rerender, result } = hook({}, [report]);
    rerender({ now: [{ ...report, texts: [name] }] });
    expect(result.current.hidden).toEqual(new Set([TEXT, name].map(keyOf)));
    expect(result.current.all).toHaveLength(1);
  });

  it("can be hidden once more after Undo", async () => {
    let id = 0;
    const { result } = hook({
      add: async () => ({ id: `r${++id}`, texts: [TEXT], note: null }),
      remove: async () => undefined,
    });
    for (const count of [1, 2]) {
      await act(async () => result.current.hide([TEXT]));
      expect(result.current.all).toHaveLength(1);
      await act(async () => result.current.undo(result.current.all[0]!.key));
      expect([id, result.current.all.length]).toEqual([count, 0]);
    }
  });
});
