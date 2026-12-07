import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createHeartbeat,
  type HeartbeatFileSystem,
  type HeartbeatWorker,
} from "../src/jobs/heartbeat.js";

class FakeWorker implements HeartbeatWorker {
  running = true;
  closing: unknown = undefined;
  isRunning(): boolean {
    return this.running;
  }
}

function setup(ping: () => Promise<unknown> = () => Promise.resolve("PONG")) {
  const writes: string[] = [];
  const removed: string[] = [];
  const fileSystem: HeartbeatFileSystem = {
    write: (path) => {
      writes.push(path);
      return Promise.resolve();
    },
    remove: (path) => {
      removed.push(path);
      return Promise.resolve();
    },
  };
  const pingMock = vi.fn(ping);
  const workers = [new FakeWorker(), new FakeWorker()];
  const heartbeat = createHeartbeat({
    ping: pingMock,
    workers,
    filePath: "/tmp/test-heartbeat",
    intervalMs: 5_000,
    pingTimeoutMs: 2_000,
    fileSystem,
    now: () => 0,
  });

  return { heartbeat, writes, removed, workers, ping: pingMock };
}

describe("heartbeat", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("writes the file while Redis answers and both workers run", async () => {
    const t = setup();

    expect(await t.heartbeat.tick()).toEqual({ healthy: true });
    expect(t.writes).toEqual(["/tmp/test-heartbeat"]);
  });

  it("does not write when PING fails", async () => {
    const t = setup(() => Promise.reject(new Error("ECONNREFUSED")));

    expect(await t.heartbeat.tick()).toEqual({ healthy: false, reason: "redis-ping-failed" });
    expect(t.writes).toEqual([]);
  });

  it("does not write when PING does not answer within the timeout", async () => {
    const t = setup(() => new Promise(() => undefined));
    const result = t.heartbeat.tick();

    await vi.advanceTimersByTimeAsync(2_000);
    expect(await result).toEqual({ healthy: false, reason: "redis-ping-failed" });
    expect(t.writes).toEqual([]);
  });

  it.each([
    ["the first worker is not running", (w: FakeWorker[]) => (w[0]!.running = false)],
    ["the second worker is not running", (w: FakeWorker[]) => (w[1]!.running = false)],
    ["a worker is closing", (w: FakeWorker[]) => (w[1]!.closing = Promise.resolve())],
  ])("does not write when %s", async (_name, change) => {
    const t = setup();
    change(t.workers);

    expect(await t.heartbeat.tick()).toEqual({ healthy: false, reason: "worker-not-running" });
    expect(t.writes).toEqual([]);
    expect(t.ping).not.toHaveBeenCalled();
  });

  it("skips the check after an error event, then resumes once nothing new is reported", async () => {
    const t = setup();

    t.heartbeat.recordError();
    expect(await t.heartbeat.tick()).toEqual({ healthy: false, reason: "error-event" });
    expect(t.writes).toEqual([]);

    expect(await t.heartbeat.tick()).toEqual({ healthy: true });
    expect(t.writes).toHaveLength(1);
  });

  it("recovers after Redis comes back, without restarting", async () => {
    let up = false;
    const t = setup(() => (up ? Promise.resolve("PONG") : Promise.reject(new Error("down"))));

    expect((await t.heartbeat.tick()).healthy).toBe(false);
    up = true;
    expect((await t.heartbeat.tick()).healthy).toBe(true);
    expect(t.writes).toHaveLength(1);
  });

  it("checks every interval once started, and stop() ends writing and removes the file", async () => {
    const t = setup();

    t.heartbeat.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.writes).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.writes).toHaveLength(3);

    await t.heartbeat.stop();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(t.writes).toHaveLength(3);
    expect(t.removed).toEqual(["/tmp/test-heartbeat"]);
  });

  it("never writes after stop(), even if a check was in progress", async () => {
    let answer: (value: string) => void = () => undefined;
    const t = setup(() => new Promise<string>((resolve) => (answer = resolve)));

    const pending = t.heartbeat.tick();
    const stopping = t.heartbeat.stop();
    answer("PONG");
    await pending;
    await stopping;

    expect(t.writes).toEqual([]);
    expect(t.removed).toEqual(["/tmp/test-heartbeat"]);
  });
});
