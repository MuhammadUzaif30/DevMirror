import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWorkerShutdown, type ClosableWorker } from "../src/jobs/worker-lifecycle.js";

function setup({
  workers = [{ close: () => Promise.resolve() }],
  closeResources = () => Promise.resolve(),
}: { workers?: ClosableWorker[]; closeResources?: () => Promise<void> } = {}) {
  const order: string[] = [];
  const log = { info: vi.fn(), error: vi.fn() };
  const shutdown = createWorkerShutdown({
    workers: workers.map((worker, index) => ({
      close: () => {
        order.push("close worker " + index);
        return worker.close();
      },
    })),
    stopHeartbeat: () => {
      order.push("stop heartbeat");
      return Promise.resolve();
    },
    closeResources: () => {
      order.push("close resources");
      return closeResources();
    },
    graceMs: 5_000,
    resourceTimeoutMs: 3_000,
    log,
  });

  return { shutdown, order, log };
}

describe("createWorkerShutdown", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("stops the heartbeat, closes both workers in parallel, then the resources", async () => {
    const t = setup({
      workers: [{ close: () => Promise.resolve() }, { close: () => Promise.resolve() }],
    });

    await t.shutdown();

    expect(t.order).toEqual([
      "stop heartbeat",
      "close worker 0",
      "close worker 1",
      "close resources",
    ]);
    expect(t.log.error).not.toHaveBeenCalled();
  });

  it("waits for an active job to finish within the grace period", async () => {
    let finishJob: () => void = () => undefined;
    const t = setup({
      workers: [{ close: () => new Promise<void>((resolve) => (finishJob = resolve)) }],
    });

    const done = t.shutdown();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(t.order).not.toContain("close resources");

    finishJob();
    await done;
    expect(t.order.at(-1)).toBe("close resources");
    expect(t.log.error).not.toHaveBeenCalled();
  });

  it("stops waiting after the grace period and still closes the resources", async () => {
    const t = setup({ workers: [{ close: () => new Promise<void>(() => undefined) }] });

    const done = t.shutdown();
    await vi.advanceTimersByTimeAsync(4_999);
    expect(t.order).not.toContain("close resources");

    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(t.order.at(-1)).toBe("close resources");
    expect(t.log.error).toHaveBeenCalledWith(
      "DevMirror worker: the active job did not finish within 5000 ms; the stalled-job check returns it to the queue or fails it.",
    );
  });

  it("a failing worker close does not stop the resources from closing", async () => {
    const t = setup({
      workers: [{ close: () => Promise.reject(new Error("Connection is closed.")) }],
    });

    await t.shutdown();
    expect(t.order.at(-1)).toBe("close resources");
  });

  it("rejects if the resources do not close before their deadline (Redis or PostgreSQL stuck)", async () => {
    const t = setup({ closeResources: () => new Promise<void>(() => undefined) });

    const done = t.shutdown();
    const assertion = expect(done).rejects.toThrow(
      "Database and Redis connections did not close before the deadline.",
    );
    await vi.advanceTimersByTimeAsync(3_000);
    await assertion;
  });

  it("passes on a resource close failure", async () => {
    const t = setup({
      closeResources: () => Promise.reject(new Error("Could not close: PostgreSQL pool.")),
    });

    await expect(t.shutdown()).rejects.toThrow("Could not close: PostgreSQL pool.");
  });

  it("settles within grace + resource deadline even when everything hangs (8 s; the handler's 9 s hard deadline then ends the process)", async () => {
    const t = setup({
      workers: [{ close: () => new Promise<void>(() => undefined) }],
      closeResources: () => new Promise<void>(() => undefined),
    });

    const done = t.shutdown().catch((error: Error) => error.message);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(await done).toBe("Database and Redis connections did not close before the deadline.");
  });

  it("interrupts work while the workers close, and waits for it", async () => {
    const order: string[] = [];
    let finishJob: () => void = () => undefined;
    const shutdown = createWorkerShutdown({
      workers: [
        {
          close: () => {
            order.push("close worker");
            return new Promise((resolve) => (finishJob = resolve));
          },
        },
      ],
      stopHeartbeat: () => Promise.resolve(),
      interruptWork: () => {
        order.push("interrupt");
        finishJob();
      },
      closeResources: () => {
        order.push("close resources");
        return Promise.resolve();
      },
      log: { info: vi.fn(), error: vi.fn() },
    });

    await shutdown();
    expect(order).toEqual(["close worker", "interrupt", "close resources"]);
  });
});
