import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDeleter } from "../src/analysis/deleter.js";
import type { Deletion } from "../src/analysis/store.js";

/** Repositories with the number of steps that each of them still takes. */
function setup(waiting: Record<string, number>) {
  const steps: string[] = [];
  const lines: string[] = [];
  const store = {
    nextDeletion: vi.fn(async (): Promise<Deletion | undefined> => {
      const id = Object.keys(waiting)[0];
      return id === undefined ? undefined : { kind: id === "old" ? "analysis" : "repository", id };
    }),
    deleteStep: vi.fn(async ({ id }: Deletion): Promise<boolean | "busy"> => {
      const left = waiting[id] ?? 0;
      if (left === 0) {
        delete waiting[id];
        return false;
      }
      steps.push(id);
      waiting[id] = left - 1;
      return true;
    }),
  };
  const log = (line: string) => void lines.push(line);
  const deleter = createDeleter({ store, intervalMs: 1_000, log: { info: log, error: log } });
  return { deleter, store, steps, lines, waiting };
}

describe("createDeleter", () => {
  it("deletes one repository after the other, and logs their IDs", async () => {
    const t = setup({ one: 2, two: 1, old: 1 });
    await t.deleter.runOnce();
    expect(t.steps).toEqual(["one", "one", "two", "old"]);
    expect(t.lines).toEqual([
      "DevMirror worker: repository one: deleted.",
      "DevMirror worker: repository two: deleted.",
      "DevMirror worker: analysis old: deleted.",
    ]);
  });

  it("after an error it goes on in the next round, and logs the problem once", async () => {
    const t = setup({ one: 3 });
    const down = Object.assign(new Error("password=secret"), { code: "ECONNREFUSED" });
    t.store.deleteStep.mockRejectedValueOnce(down).mockRejectedValueOnce(down);
    await t.deleter.runOnce();
    await t.deleter.runOnce();
    expect(t.lines).toEqual([
      "DevMirror worker: deleted repositories are not removed: PostgreSQL or Redis is unavailable (ECONNREFUSED).",
    ]);
    await t.deleter.runOnce();
    expect(t.steps).toHaveLength(3);
    expect(t.lines[1]).toBe("DevMirror worker: repository one: deleted.");
  });

  it("leaves it to another worker that is at it, and says nothing", async () => {
    const t = setup({ one: 3 });
    t.store.deleteStep.mockResolvedValueOnce(true).mockResolvedValueOnce("busy");
    await t.deleter.runOnce();
    expect(t.store.deleteStep).toHaveBeenCalledTimes(2);
    expect(t.lines).toEqual([]);
    await t.deleter.runOnce();
    expect(t.lines).toEqual(["DevMirror worker: repository one: deleted."]);
  });

  describe("timer", () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    it("a stop waits for the step in progress and starts no other one", async () => {
      const t = setup({ one: 5, two: 5 });
      let finish: (more: boolean) => void = () => undefined;
      t.store.deleteStep.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
      t.deleter.start();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(t.store.deleteStep).toHaveBeenCalledTimes(1);

      let isStopped = false;
      const stopping = t.deleter.stop().then(() => (isStopped = true));
      await vi.advanceTimersByTimeAsync(5_000);
      expect(isStopped).toBe(false);
      finish(true);
      await stopping;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(t.store.deleteStep).toHaveBeenCalledTimes(1);
      // Not finished, so it does not say so.
      expect(t.lines).toEqual([]);
    });
  });
});
