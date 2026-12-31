// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExplanationsResponse, ExplanationState } from "@devmirror/shared";
import samples from "../../../../docs/contract/explanations.sample.json";
import { type Explained, NO_TEXTS, type ProjectSource, SourceError } from "./source";
import { LATER_MS, SOON_MS, useTexts } from "./use-texts";

const states = samples.states as unknown as Record<ExplanationState, ExplanationsResponse>;
const EMPTY = { ...NO_TEXTS, purposes: [], pages: [], actions: [], routes: [], steps: [] };
const about = (text: string) => ({ about: { text, writtenBy: "ai" as const } });
const answer = (state: ExplanationState, own: object = {}): Explained => ({
  answer: { ...(states[state] ?? { ...states.waiting, state }), ...EMPTY, ...own },
  version: `"${state} ${JSON.stringify(own)}"`,
});

let next: () => Promise<Explained | null>;
let known: (string | undefined)[];
let isHidden: boolean;
let source: ProjectSource;

beforeEach(() => {
  vi.useFakeTimers();
  known = [];
  isHidden = false;
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() =>
    isHidden ? "hidden" : "visible",
  );
  source = {
    explanations: (version: string | undefined) => {
      known.push(version);
      return next();
    },
  } as unknown as ProjectSource;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const pass = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
const see = (hidden: boolean) =>
  act(async () => {
    isHidden = hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  });
async function start(first: Explained) {
  next = async () => first;
  const hook = renderHook(({ reading }) => useTexts(source, NO_TEXTS, reading), {
    initialProps: { reading: "map" },
  });
  await pass(0);
  return hook;
}

describe("when it asks", () => {
  it.each([
    ["running", SOON_MS],
    ["waiting", LATER_MS],
    ["waiting_until_tomorrow", LATER_MS],
    ["none", LATER_MS],
    // A later version of the API may have other states.
    ["thinking", LATER_MS],
  ])("%s: again after %i ms, with the version it has", async (state, pause) => {
    await start(answer(state as ExplanationState));
    expect(known).toEqual([undefined]);
    await pass(pause - 1);
    expect(known).toHaveLength(1);
    await pass(1);
    expect(known).toHaveLength(2);
    expect(known[1]).toContain(state);
  });

  it.each(["off", "ready", "partial", "failed", "cancelled"] as const)(
    "%s: never again",
    async (state) => {
      await start(answer(state));
      await pass(10 * LATER_MS);
      expect(known).toHaveLength(1);
    },
  );

  it("goes on after a 304, as often as before", async () => {
    await start(answer("running"));
    next = async () => null;
    await pass(3 * SOON_MS);
    expect(known).toHaveLength(4);
  });

  it("not while the tab is hidden, and at once when it is seen again", async () => {
    await start(answer("running"));
    await see(true);
    await pass(10 * SOON_MS);
    expect(known).toHaveLength(1);
    await see(false);
    expect(known).toHaveLength(2);
    // Too early: nothing is due.
    await see(true);
    await see(false);
    expect(known).toHaveLength(2);
  });

  it("is quiet about an address that fails, and tries later", async () => {
    next = async () => Promise.reject(new SourceError({ isOffline: true }));
    const { result } = renderHook(() => useTexts(source, NO_TEXTS, "map"));
    await pass(0);
    expect(result.current).toMatchObject({ texts: NO_TEXTS, news: null, stop: null });
    next = async () => answer("ready", about("A shop."));
    await pass(LATER_MS);
    expect(result.current.news?.hasNew).toBe(true);
    act(() => result.current.show());
    expect(result.current.texts.about?.text).toBe("A shop.");
  });

  it("does not ask again for what does not exist", async () => {
    next = async () => Promise.reject(new SourceError({ code: "NOT_FOUND" }));
    renderHook(() => useTexts(source, NO_TEXTS, "map"));
    await pass(10 * LATER_MS);
    expect(known).toHaveLength(1);
  });

  it("stops with the page", async () => {
    const { unmount } = await start(answer("running"));
    unmount();
    await pass(10 * SOON_MS);
    expect(known).toHaveLength(1);
  });
});

describe("when a text appears", () => {
  const later = async (hook: Awaited<ReturnType<typeof start>>) => {
    next = async () => answer("running", about("A new text."));
    await pass(SOON_MS);
    return hook.result;
  };

  it("at once, if the page was only just opened", async () => {
    const { result } = await start(answer("ready", about("A shop.")));
    expect(result.current.texts.about?.text).toBe("A shop.");
    expect(result.current.news).toBeNull();
  });

  it("also if the page was opened behind another tab, or the first answer took its time", async () => {
    isHidden = true;
    next = async () => answer("ready", about("A shop."));
    const { result } = renderHook(() => useTexts(source, NO_TEXTS, "map"));
    await pass(20 * SOON_MS);
    expect(known).toHaveLength(0);
    await see(false);
    expect(result.current.texts.about?.text).toBe("A shop.");
    cleanup();
    let come: (found: Explained) => void = () => undefined;
    next = () => new Promise((resolve) => (come = resolve));
    const slow = renderHook(() => useTexts(source, NO_TEXTS, "map"));
    await pass(8_000);
    await act(async () => come(answer("ready", about("A shop."))));
    expect(slow.result.current.texts.about?.text).toBe("A shop.");
  });

  it("later ones wait until somebody goes on", async () => {
    const hook = await start(answer("running", about("An old text.")));
    const result = await later(hook);
    expect(result.current.texts.about?.text).toBe("An old text.");
    expect(result.current.news?.hasNew).toBe(true);
    hook.rerender({ reading: "a card" });
    expect(result.current.texts.about?.text).toBe("A new text.");
    expect(result.current.news?.hasNew).toBe(false);
  });

  it("or until somebody asks for them", async () => {
    const result = await later(await start(answer("running")));
    act(() => result.current.show());
    expect(result.current.texts.about?.text).toBe("A new text.");
  });

  it("or while nobody looks", async () => {
    const result = await later(await start(answer("running")));
    expect(result.current.texts.about).toBeNull();
    await see(true);
    expect(result.current.texts.about?.text).toBe("A new text.");
  });

  it("not even the first ones, if somebody is busy already", async () => {
    let come: (found: Explained) => void = () => undefined;
    next = () => new Promise((resolve) => (come = resolve));
    const hook = renderHook(({ reading }) => useTexts(source, NO_TEXTS, reading), {
      initialProps: { reading: "map" },
    });
    await pass(0);
    hook.rerender({ reading: "a card" });
    await act(async () => come(answer("ready", about("A shop."))));
    expect(hook.result.current.texts.about).toBeNull();
    // Ready, but there is something to see: then it is said.
    expect(hook.result.current.news?.hasNew).toBe(true);
  });
});

describe("the quiet line", () => {
  it.each(Object.keys(states).filter((state) => state !== "off" && state !== "ready"))(
    "%s: has the sentence of the API",
    async (state) => {
      const { result } = await start(answer(state as ExplanationState));
      expect(result.current.news?.sentence).toBe(states[state as ExplanationState].sentence);
      act(() => result.current.close());
      expect(result.current.news).toBeNull();
    },
  );

  it("is not there without AI, or when everything is ready", async () => {
    for (const state of ["off", "ready"] as const) {
      expect((await start(answer(state))).result.current.news).toBeNull();
      cleanup();
    }
  });

  it("counts once: in the sentence, or behind it", async () => {
    const progress = { done: 3, total: 8 };
    const one = await start(answer("running", { progress, sentence: "They are being written." }));
    expect(one.result.current.news?.count).toBe("3 of 8");
    cleanup();
    const two = await start(answer("running", { progress, sentence: "3 of 8 parts are done." }));
    expect(two.result.current.news?.count).toBeNull();
  });

  it("can be stopped while there is something to stop", async () => {
    const stopExplanations = vi.fn(async () => true);
    source = { ...source, stopExplanations };
    const { result } = await start(answer("running"));
    next = async () => answer("cancelled");
    let isDone: boolean | undefined;
    await act(async () => (isDone = await result.current.stop?.()));
    await pass(0);
    expect(isDone).toBe(true);
    expect(stopExplanations).toHaveBeenCalledOnce();
    expect(result.current.news?.sentence).toBe(states.cancelled.sentence);
    expect(result.current.stop).toBeNull();
  });

  it("says so if that did not work", async () => {
    source = { ...source, stopExplanations: async () => Promise.reject(new Error("no")) };
    const { result } = await start(answer("waiting"));
    let isDone: boolean | undefined;
    await act(async () => (isDone = await result.current.stop?.()));
    expect(isDone).toBe(false);
    expect(result.current.stop).not.toBeNull();
  });
});
