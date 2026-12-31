import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PersonalItem } from "@devmirror/shared";
import { type Personal, change, fitting, repeatOn, samePersonal, toPersonal } from "./personal";
import { SAVE_AFTER_MS, type SaveTrouble, Saver } from "./saving";
import { SourceError } from "./source";

const A = { path: "a.ts", role: "page" } as const;
const B = { path: "b.ts", role: "model" } as const;
const none: Personal = new Map();
const notes = (all: Iterable<PersonalItem>) =>
  Object.fromEntries([...all].map(({ note, path }) => [path, note]));

describe("the changes of two tabs", () => {
  const base = change(change(none, A, { note: "old", color: "blue" }), B, { hidden: true });

  it("are both kept, field by field", () => {
    const mine = change(base, A, { note: "mine" });
    const theirs = change(change(base, A, { color: "green" }), B, { note: "theirs" });
    const both = repeatOn(theirs, base, mine);
    expect([...both.values()]).toMatchObject([
      { path: "a.ts", note: "mine", color: "green" },
      { path: "b.ts", note: "theirs", hidden: true },
    ]);
  });

  it("include what was taken back", () => {
    const mine = change(base, B, { hidden: false });
    const theirs = change(base, A, { note: "theirs" });
    const both = repeatOn(theirs, base, mine);
    expect(notes(both.values())).toEqual({ "a.ts": "theirs" });
  });
});

describe("what the API accepts", () => {
  it("is kept to its limits", () => {
    const own = change(change(none, A, { note: `a\u0000b\n${"x".repeat(3_000)}` }), B, {
      position: { x: 9e9, y: 1.23456 },
      size: { width: 0.2, height: 5 },
    });
    const { items, left } = fitting(own);
    expect(left).toBe(0);
    expect(items[0]?.note).toHaveLength(2_000);
    expect(items[0]?.note.startsWith("ab\nx")).toBe(true);
    expect(items[1]).toMatchObject({
      position: { x: 1_000_000, y: 1.23 },
      size: { width: 1, height: 5 },
    });
  });

  it("is a thousand things, one megabyte, and names that can be stored", () => {
    const many = (count: number, note: string) =>
      toPersonal(
        Array.from({ length: count }, (_, n) => ({
          ...A,
          path: `${n}.ts`,
          position: null,
          size: null,
          color: null,
          hidden: true,
          note,
        })),
      );
    expect(fitting(many(1_003, "")).left).toBe(3);
    const { items, left } = fitting(many(900, "\u4e2d".repeat(500)));
    expect(left).toBeGreaterThan(0);
    expect(new Blob([JSON.stringify({ version: 1, items })]).size).toBeLessThan(1_000_000);
    expect(fitting(change(none, { ...A, path: "a\nb.ts" }, { hidden: true })).left).toBe(1);
  });
});

describe("saving", () => {
  /** What the API has, and another tab may change. */
  let stored: { version: number; items: Personal };
  let puts: number;
  let broken: SourceError | undefined;
  let troubles: (SaveTrouble | null)[];

  const source = {
    loadPersonal: async () => ({
      version: stored.version,
      items: [...stored.items.values()].map((item) => ({ ...item, missing: false })),
    }),
    savePersonal: async (
      version: number,
      items: readonly PersonalItem[],
      _isLast?: boolean,
      previous?: readonly PersonalItem[],
    ) => {
      puts += 1;
      if (broken) throw broken;
      const isMine =
        previous !== undefined &&
        version + 1 === stored.version &&
        samePersonal(toPersonal(previous), stored.items);
      if (version !== stored.version && !isMine) {
        throw new SourceError({ code: "PERSONALIZATION_CHANGED" });
      }
      stored = { version: version + 1, items: toPersonal(items) };
      return stored.version;
    },
  };
  /** A page: what it shows is changed by a merge, too. */
  function page() {
    const own = { shown: stored.items, saver: new Saver(source, { ...stored }) };
    own.saver.listen({
      onMerge: (repeat) => {
        own.shown = repeat(own.shown);
        own.saver.change(own.shown);
      },
      onTrouble: (trouble) => troubles.push(trouble),
    });
    return {
      edit: (
        ...what: Parameters<typeof change> extends [unknown, ...infer Rest] ? Rest : never
      ) => {
        own.shown = change(own.shown, ...what);
        own.saver.change(own.shown);
      },
      own,
    };
  }
  const later = () => vi.advanceTimersByTimeAsync(SAVE_AFTER_MS + 1);

  beforeEach(() => {
    vi.useFakeTimers();
    stored = { version: 0, items: none };
    puts = 0;
    broken = undefined;
    troubles = [];
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("waits until nobody changes anything any more, and saves once", async () => {
    const { edit } = page();
    edit(A, { note: "1" });
    await vi.advanceTimersByTimeAsync(SAVE_AFTER_MS / 2);
    edit(A, { note: "2" });
    await vi.advanceTimersByTimeAsync(SAVE_AFTER_MS / 2);
    expect(puts).toBe(0);
    await later();
    expect(puts).toBe(1);
    expect(notes(stored.items.values())).toEqual({ "a.ts": "2" });
  });

  it("sends nothing for a change that was taken back", async () => {
    const { edit } = page();
    edit(A, { note: "1" });
    edit(A, { note: "" });
    await later();
    expect(puts).toBe(0);
  });

  it("repeats its change on top of another tab's, and loses neither", async () => {
    const one = page();
    const two = page();
    one.edit(A, { note: "one" });
    await later();
    two.edit(B, { note: "two" });
    await later();
    expect(notes(stored.items.values())).toEqual({ "a.ts": "one", "b.ts": "two" });
    // This page shows both from now on, and its next change goes through at once.
    expect(notes(two.own.shown.values())).toEqual({ "a.ts": "one", "b.ts": "two" });
    await later();
    puts = 0;
    two.edit(B, { note: "" });
    await later();
    expect(puts).toBe(1);
    expect(notes(stored.items.values())).toEqual({ "a.ts": "one" });
    expect(troubles.at(-1)).toBeNull();
  });

  it("says when nobody answers, keeps the change, and saves it with the next try", async () => {
    const { edit, own } = page();
    broken = new SourceError({ isOffline: true });
    edit(A, { note: "1" });
    await later();
    expect(troubles).toEqual(["failed"]);
    broken = undefined;
    await own.saver.save();
    expect(troubles.at(-1)).toBeNull();
    expect(notes(stored.items.values())).toEqual({ "a.ts": "1" });
  });

  it("says when the project is gone", async () => {
    const { edit } = page();
    broken = new SourceError({ code: "NOT_FOUND" });
    edit(A, { note: "1" });
    await later();
    expect(troubles).toEqual(["gone"]);
  });

  it("does not go on forever when somebody else always comes first", async () => {
    const { edit } = page();
    broken = new SourceError({ code: "PERSONALIZATION_CHANGED" });
    edit(A, { note: "1" });
    await later();
    expect(puts).toBe(4);
    expect(troubles).toEqual(["failed"]);
  });

  it("never replaces what another tab has saved, also when it is hidden during a request", async () => {
    const own = new Saver(source, { ...stored });
    const other = page();
    other.edit(B, { note: "other" });
    await later();
    let merged = none;
    own.listen({ onMerge: (repeat) => (merged = repeat(merged)), onTrouble: () => undefined });
    const first = change(none, A, { note: "one" });
    own.change(first);
    const request = own.save();
    // The page is hidden with something newer, before the first answer is there.
    merged = change(first, A, { note: "one two" });
    own.change(merged);
    await own.save(true);
    await request;
    await later();
    expect(notes(stored.items.values())).toEqual({ "a.ts": "one two", "b.ts": "other" });
  });

  describe("when the page goes away during a save", () => {
    /** Holds back requests, and lets them arrive in any order. */
    function slow() {
      const arrivals: (() => Promise<void>)[] = [];
      const own = new Saver(
        {
          ...source,
          savePersonal: (...sent: Parameters<typeof source.savePersonal>) =>
            new Promise<number>((resolve, reject) => {
              arrivals.push(() => source.savePersonal(...sent).then(resolve, reject));
            }),
        },
        { ...stored },
      );
      return { arrivals, own };
    }
    const first = change(none, A, { note: "one" });
    const second = change(first, A, { note: "one two" });
    async function leave() {
      const { arrivals, own } = slow();
      own.change(first);
      void own.save();
      own.change(second);
      void own.save(true);
      // The browser says it twice.
      void own.save(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(arrivals).toHaveLength(2);
      return arrivals;
    }

    it("the last change arrives, too", async () => {
      const [save, last] = await leave();
      await save?.();
      await last?.();
      expect(notes(stored.items.values())).toEqual({ "a.ts": "one two" });
    });

    it("also if it overtakes the one before", async () => {
      const [save, last] = await leave();
      await last?.();
      await save?.();
      expect(notes(stored.items.values())).toEqual({ "a.ts": "one two" });
    });

    it("but never over the change of another tab", async () => {
      const theirs = { version: 1, items: change(none, B, { note: "theirs" }) };
      const [, last] = await leave();
      stored = theirs;
      await last?.();
      expect(stored).toEqual(theirs);
      stored = { version: 0, items: none };
      const [save, late] = await leave();
      await save?.();
      // Another tab has seen the first one and changed it.
      stored = { version: 2, items: change(stored.items, B, { note: "theirs" }) };
      await late?.();
      expect(notes(stored.items.values())).toEqual({ "a.ts": "one", "b.ts": "theirs" });
    });

    it("and a page that was only hidden goes on as always", async () => {
      const { arrivals, own } = slow();
      const troubles: unknown[] = [];
      own.listen({ onMerge: () => undefined, onTrouble: (trouble) => troubles.push(trouble) });
      own.change(first);
      const saving = own.save();
      own.change(second);
      void own.save(true);
      for (let i = 0; i < 6; i += 1) {
        await arrivals.shift()?.();
        await vi.advanceTimersByTimeAsync(SAVE_AFTER_MS);
      }
      await saving;
      expect(notes(stored.items.values())).toEqual({ "a.ts": "one two" });
      expect(troubles.at(-1)).toBeNull();
      own.change(change(second, A, { note: "three" }));
      await vi.advanceTimersByTimeAsync(SAVE_AFTER_MS);
      await arrivals.shift()?.();
      expect(notes(stored.items.values())).toEqual({ "a.ts": "three" });
    });

    /** Two saves are on their way, and the page is still there. Answers wait until told. */
    async function hidden() {
      const requests: { arrive: () => Promise<void>; lose: () => void; answer: () => void }[] = [];
      const own = new Saver(
        {
          ...source,
          savePersonal: (...sent: Parameters<typeof source.savePersonal>) =>
            new Promise<number>((resolve, reject) => {
              let answer = () => undefined as void;
              requests.push({
                arrive: () =>
                  source.savePersonal(...sent).then(
                    (version) => void (answer = () => resolve(version)),
                    (error: unknown) => void (answer = () => reject(error as Error)),
                  ),
                lose: () => reject(new SourceError({ isOffline: true })),
                answer: () => answer(),
              });
            }),
        },
        { ...stored },
      );
      const page = { shown: none, trouble: undefined as SaveTrouble | null | undefined };
      own.listen({
        onMerge: (repeat) => own.change((page.shown = repeat(page.shown))),
        onTrouble: (trouble) => (page.trouble = trouble),
      });
      const show = (now: Personal) => own.change((page.shown = now));
      show(first);
      void own.save();
      show(second);
      void own.save(true);
      await vi.advanceTimersByTimeAsync(0);
      const [save, last] = requests;
      if (!save || !last) throw new Error("Two saves are on their way");
      /** Everything after the first two is answered at once. */
      const finish = async () => {
        for (let i = 2; i < 12; i += 1) {
          await vi.advanceTimersByTimeAsync(SAVE_AFTER_MS + 1);
          await requests[i]?.arrive();
          requests[i]?.answer();
        }
        await vi.advanceTimersByTimeAsync(SAVE_AFTER_MS + 1);
      };
      return { finish, last, own, page, requests, save, show };
    }

    it("what is taken back afterwards is taken back in the API, too", async () => {
      const { finish, last, page, save, show } = await hidden();
      show(first);
      await vi.advanceTimersByTimeAsync(SAVE_AFTER_MS + 1);
      await save.arrive();
      await last.arrive();
      save.answer();
      await vi.advanceTimersByTimeAsync(0);
      last.answer();
      await finish();
      expect(notes(page.shown.values())).toEqual({ "a.ts": "one" });
      expect(notes(stored.items.values())).toEqual({ "a.ts": "one" });
    });

    it("also if the answer to the last save is lost", async () => {
      const { finish, last, page, save, show } = await hidden();
      show(change(first, B, { note: "new" }));
      await save.arrive();
      await last.arrive();
      save.answer();
      last.lose();
      await finish();
      expect(notes(page.shown.values())).toEqual({ "a.ts": "one", "b.ts": "new" });
      expect(notes(stored.items.values())).toEqual({ "a.ts": "one", "b.ts": "new" });
      expect(page.trouble).toBeNull();
    });

    it("also if the answer to the last save is lost before the first one is there", async () => {
      const { finish, last, page, save, show } = await hidden();
      await save.arrive();
      await last.arrive();
      last.lose();
      await vi.advanceTimersByTimeAsync(0);
      show(first);
      save.answer();
      await finish();
      expect(notes(page.shown.values())).toEqual({ "a.ts": "one" });
      expect(notes(stored.items.values())).toEqual({ "a.ts": "one" });
    });

    it("an undo to what was sent before is sent when the page closes", async () => {
      const { finish, last, own, requests, save, show } = await hidden();
      await save.arrive();
      await last.arrive();
      save.answer();
      last.answer();
      await vi.advanceTimersByTimeAsync(0);
      show(change(second, A, { note: "three" }));
      await vi.advanceTimersByTimeAsync(SAVE_AFTER_MS + 1);
      await requests[2]?.arrive();
      // The same object again, as Undo gives it back.
      show(second);
      void own.save(true);
      await requests[3]?.arrive();
      expect(notes(stored.items.values())).toEqual({ "a.ts": "one two" });
      requests[2]?.answer();
      requests[3]?.answer();
      await finish();
      expect(notes(stored.items.values())).toEqual({ "a.ts": "one two" });
    });

    it("no trouble is left if only the answer to the first save was lost", async () => {
      const { finish, last, page, save } = await hidden();
      await save.arrive();
      await last.arrive();
      save.lose();
      await vi.advanceTimersByTimeAsync(0);
      last.answer();
      await finish();
      expect(notes(stored.items.values())).toEqual({ "a.ts": "one two" });
      expect(page.trouble).toBeNull();
    });

    it("another tab that saved the same does not bring the older state back", async () => {
      const { finish, last, page, save } = await hidden();
      stored = { version: 1, items: first };
      await save.arrive();
      await last.arrive();
      save.answer();
      await vi.advanceTimersByTimeAsync(0);
      last.answer();
      await finish();
      expect(notes(page.shown.values())).toEqual({ "a.ts": "one two" });
      expect(notes(stored.items.values())).toEqual({ "a.ts": "one two" });
    });

    it("hidden once more, the newest change arrives if the first save is confirmed", async () => {
      const { last, own, requests, save, show } = await hidden();
      await save.arrive();
      save.answer();
      await vi.advanceTimersByTimeAsync(0);
      show(change(second, A, { note: "three" }));
      void own.save(true);
      await last.arrive();
      await requests[2]?.arrive();
      expect(notes(stored.items.values())).toEqual({ "a.ts": "three" });
    });
  });
});
