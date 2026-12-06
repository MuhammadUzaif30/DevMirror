import { describe, expect, it, vi } from "vitest";
import { REDIS_READINESS_TIMEOUT_MS } from "../src/config/timeouts.js";
import { createRedisProbe, type PingableRedisClient } from "../src/redis/readiness.js";

function fakeClient(status: string, ping: () => Promise<string>): PingableRedisClient {
  return { status, ping: vi.fn(ping) };
}

describe("createRedisProbe", () => {
  it("resolves when an authenticated, connected client receives PONG", async () => {
    const client = fakeClient("ready", async () => "PONG");

    await expect(createRedisProbe(client)()).resolves.toBeUndefined();
    expect(client.ping).toHaveBeenCalledTimes(1);
  });

  it.each(["connecting", "reconnecting", "connect", "wait", "close", "end"])(
    "rejects at once without sending PING while the client is %s",
    async (status) => {
      const client = fakeClient(status, async () => "PONG");

      await expect(createRedisProbe(client)()).rejects.toThrow("Redis is not connected.");
      expect(client.ping).not.toHaveBeenCalled();
    },
  );

  it("rejects when Redis answers with an error", async () => {
    const client = fakeClient("ready", async () => {
      throw new Error("LOADING Redis is loading the dataset in memory");
    });

    await expect(createRedisProbe(client)()).rejects.toThrow("LOADING");
  });

  it("rejects on an unexpected reply", async () => {
    const client = fakeClient("ready", async () => "NOT-PONG");

    await expect(createRedisProbe(client)()).rejects.toThrow("unexpected reply");
  });

  it("rejects when PING does not answer in time, and clears its timer", async () => {
    vi.useFakeTimers();

    try {
      const client = fakeClient("ready", () => new Promise<string>(() => undefined));
      const result = createRedisProbe(client, 50)();
      const assertion = expect(result).rejects.toThrow("Redis readiness probe timed out.");

      await vi.advanceTimersByTimeAsync(50);
      await assertion;
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears its timer after a successful PING", async () => {
    vi.useFakeTimers();

    try {
      await createRedisProbe(fakeClient("ready", async () => "PONG"))();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses a 2-second default timeout, inside the 2.5-second readiness deadline", () => {
    expect(REDIS_READINESS_TIMEOUT_MS).toBe(2_000);
  });
});
