import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDispatcher } from "../src/analysis/dispatcher.js";

function setup(state = "unknown") {
  let time = 0;
  const events: string[] = [];
  const store = {
    pending: vi.fn(async () => ["new"]),
    markQueued: vi.fn(async (id: string) => (events.push("mark " + id), true)),
    cancelWaiting: vi.fn(async () => [] as string[]),
    quiet: vi.fn(async () => ["quiet"]),
    interrupt: vi.fn(async () => true),
    deleteOldRuns: vi.fn(async () => 0),
  };
  const queue = {
    add: vi.fn(async (_name: string, _data: unknown, options: { jobId: string }) => {
      events.push("add " + options.jobId);
    }),
    getJobState: vi.fn(async () => state),
  };
  const errors: string[] = [];
  const dispatcher = createDispatcher({
    store,
    queue,
    now: () => time,
    log: { info: () => undefined, error: (line: string) => errors.push(line) },
  });
  return { store, queue, events, errors, dispatcher, advance: (ms: number) => (time += ms) };
}

describe("createDispatcher", () => {
  it("adds the job before it marks the run, with the run's ID and nothing else", async () => {
    const t = setup();
    await t.dispatcher.runOnce();
    expect(t.events).toEqual(["add new", "mark new"]);
    expect(t.queue.add).toHaveBeenCalledWith(
      "scan",
      { runId: "new" },
      {
        jobId: "new",
        // Enough for an outage of more than an hour.
        attempts: 1_000,
        backoff: { type: "fixed", delay: 5_000 },
      },
    );
  });

  it.each(["waiting", "active", "delayed", "prioritized"])(
    "leaves a quiet run alone while its job is %s",
    async (state) => {
      const t = setup(state);
      await t.dispatcher.runOnce();
      expect(t.store.quiet).toHaveBeenCalledWith(600_000);
      expect(t.store.interrupt).not.toHaveBeenCalled();
    },
  );

  it.each(["unknown", "failed", "completed"])(
    "interrupts a quiet run whose job is %s",
    async (state) => {
      const t = setup(state);
      await t.dispatcher.runOnce();
      expect(t.store.interrupt).toHaveBeenCalledWith("quiet", 600_000);
    },
  );

  it("looks for vanished runs every minute and old ones every hour", async () => {
    const t = setup();
    await t.dispatcher.runOnce();
    t.advance(59_000);
    await t.dispatcher.runOnce();
    expect(t.store.quiet).toHaveBeenCalledTimes(1);
    t.advance(1_000);
    await t.dispatcher.runOnce();
    expect(t.store.quiet).toHaveBeenCalledTimes(2);
    expect(t.store.deleteOldRuns).toHaveBeenCalledTimes(1);
    t.advance(3_600_000);
    await t.dispatcher.runOnce();
    expect(t.store.deleteOldRuns).toHaveBeenCalledTimes(2);
  });

  it("survives missing tables and outages, and logs each problem once, without details", async () => {
    const t = setup();
    const missing = Object.assign(new Error('relation "secret" does not exist'), { code: "42P01" });
    t.store.cancelWaiting.mockRejectedValueOnce(missing).mockRejectedValueOnce(missing);
    await t.dispatcher.runOnce();
    await t.dispatcher.runOnce();
    expect(t.errors).toEqual([
      "DevMirror worker: new analyses are not started: the analysis tables do not exist yet; run the migrations.",
    ]);

    t.queue.add.mockRejectedValueOnce(new Error("redis://user:password@host"));
    await t.dispatcher.runOnce();
    expect(t.errors[1]).toContain("(no code)");
    expect(t.store.markQueued).not.toHaveBeenCalled();
    await t.dispatcher.runOnce();
    expect(t.events).toEqual(["add new", "mark new"]);
  });

  describe("timer", () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    it("runs every 2 s until stopped", async () => {
      const t = setup();
      t.dispatcher.start();
      await vi.advanceTimersByTimeAsync(4_100);
      expect(t.store.pending).toHaveBeenCalledTimes(2);
      await t.dispatcher.stop();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(t.store.pending).toHaveBeenCalledTimes(2);
    });
  });
});
