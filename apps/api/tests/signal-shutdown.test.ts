import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSignalShutdownHandler } from "../src/server-lifecycle.js";

function setup(shutdown: () => Promise<void>, hardDeadlineMs = 1_000) {
  const exit = vi.fn<(code: number) => void>();
  const setExitCode = vi.fn<(code: number) => void>();
  const info = vi.fn<(message: string) => void>();
  const error = vi.fn<(message: string) => void>();
  let nowNs = 0n;
  const handler = createSignalShutdownHandler({
    label: "DevMirror worker",
    shutdown,
    exit,
    setExitCode,
    log: { info, error },
    hardDeadlineMs,
    hrtime: () => nowNs,
  });

  return {
    handler,
    exit,
    setExitCode,
    info,
    error,
    advanceClockMs: (ms: number) => {
      nowNs += BigInt(ms) * 1_000_000n;
    },
  };
}

describe("createSignalShutdownHandler", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("logs with the given label, measures on the monotonic clock and exits 0", async () => {
    let finish: () => void = () => undefined;
    const t = setup(() => new Promise<void>((resolve) => (finish = resolve)));

    const done = t.handler("SIGTERM");
    expect(t.info).toHaveBeenCalledWith("DevMirror worker received SIGTERM; shutting down.");
    expect(t.exit).not.toHaveBeenCalled();

    t.advanceClockMs(1_234);
    finish();
    await done;

    expect(t.info).toHaveBeenLastCalledWith("DevMirror worker shutdown complete in 1234 ms");
    expect(t.exit).toHaveBeenCalledExactlyOnceWith(0);
    expect(t.error).not.toHaveBeenCalled();
  });

  it("runs shutdown once, however many signals arrive", async () => {
    const shutdown = vi.fn(() => Promise.resolve());
    const t = setup(shutdown);

    const first = t.handler("SIGTERM");
    const second = t.handler("SIGINT");

    expect(second).toBe(first);
    await first;
    expect(shutdown).toHaveBeenCalledTimes(1);
    expect(t.exit).toHaveBeenCalledExactlyOnceWith(0);
  });

  it("on failure logs the message, sets exit code 1 and does not force an exit", async () => {
    const t = setup(() => Promise.reject(new Error("Could not close: Redis connection.")));

    await t.handler("SIGTERM");

    expect(t.error).toHaveBeenCalledWith(
      "DevMirror worker shutdown failed: Could not close: Redis connection.",
    );
    expect(t.setExitCode).toHaveBeenCalledExactlyOnceWith(1);
    expect(t.exit).not.toHaveBeenCalled();
  });

  it("adds exactly one final period to a failure message without one", async () => {
    const t = setup(() => Promise.reject(new Error("Could not close: Redis connection")));

    await t.handler("SIGTERM");

    expect(t.error).toHaveBeenCalledExactlyOnceWith(
      "DevMirror worker shutdown failed: Could not close: Redis connection.",
    );
    expect(t.setExitCode).toHaveBeenCalledExactlyOnceWith(1);
  });

  it("treats a synchronous throw from shutdown as a failure", async () => {
    const t = setup(() => {
      throw new Error("boom");
    });

    await t.handler("SIGINT");

    expect(t.error).toHaveBeenCalledWith("DevMirror worker shutdown failed: boom.");
    expect(t.setExitCode).toHaveBeenCalledExactlyOnceWith(1);
  });

  it("ends the process with exit code 1 when shutdown hangs past the hard deadline", async () => {
    const t = setup(() => new Promise<void>(() => undefined), 9_000);

    void t.handler("SIGTERM");
    await vi.advanceTimersByTimeAsync(8_999);
    expect(t.exit).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(t.error).toHaveBeenCalledWith(
      "DevMirror worker shutdown exceeded its deadline; exiting.",
    );
    expect(t.exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it("clears the hard deadline after a successful shutdown", async () => {
    const t = setup(() => Promise.resolve(), 9_000);

    await t.handler("SIGTERM");
    await vi.advanceTimersByTimeAsync(20_000);

    expect(t.exit).toHaveBeenCalledExactlyOnceWith(0);
  });
});
