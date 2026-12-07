import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import type { RedisConfig } from "../src/config/redis.js";
import {
  closeRedisClient,
  createRedisClient,
  createRedisErrorLogger,
  describeRedisError,
  redisReconnectDelayMs,
  toRedisOptions,
  type ClosableRedisClient,
} from "../src/redis/client.js";

const PASSWORD = "redis-client-test-password";

const config: RedisConfig = {
  host: "redis",
  port: 6379,
  db: 0,
  username: "api",
  password: PASSWORD,
  connectTimeoutMs: 2_000,
  commandTimeoutMs: 2_000,
};

describe("toRedisOptions", () => {
  it("maps the configuration to fail-fast ioredis options", () => {
    expect(toRedisOptions(config)).toMatchObject({
      host: "redis",
      port: 6379,
      db: 0,
      username: "api",
      password: PASSWORD,
      connectTimeout: 2_000,
      commandTimeout: 2_000,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      lazyConnect: false,
    });
  });

  it("contains no connection URL", () => {
    const options = toRedisOptions(config);

    expect(options).not.toHaveProperty("url");
    expect(JSON.stringify(options)).not.toMatch(/redis:\/\//);
  });
});

describe("redisReconnectDelayMs", () => {
  it("backs off from 100 ms to a 2-second cap and never gives up", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 50, 10_000].map(redisReconnectDelayMs)).toEqual([
      100, 200, 400, 800, 1_600, 2_000, 2_000, 2_000, 2_000,
    ]);
  });

  it("is the retry strategy used by the client options", () => {
    expect(toRedisOptions(config).retryStrategy).toBe(redisReconnectDelayMs);
  });

  it("treats out-of-range attempts safely", () => {
    expect(redisReconnectDelayMs(0)).toBe(100);
    expect(redisReconnectDelayMs(-5)).toBe(100);
  });
});

describe("describeRedisError", () => {
  it.each([
    [
      Object.assign(new Error("connect ECONNREFUSED 172.18.0.3:6379"), { code: "ECONNREFUSED" }),
      "ECONNREFUSED",
    ],
    [Object.assign(new Error("connect ETIMEDOUT"), { code: "ETIMEDOUT" }), "ETIMEDOUT"],
    [new Error("WRONGPASS invalid username-password pair or user is disabled."), "WRONGPASS"],
    [new Error("NOAUTH Authentication required."), "NOAUTH"],
    [new Error("LOADING Redis is loading the dataset in memory"), "LOADING"],
    [new Error("Command timed out"), "TIMEOUT"],
    [new Error("something unusual happened"), "unknown error"],
    ["not an error object", "unknown error"],
    [undefined, "unknown error"],
  ])("reduces %s to a safe label", (error, label) => {
    expect(describeRedisError(error)).toBe(label);
  });

  it("never returns a password, address, or URL from the message", () => {
    const label = describeRedisError(
      new Error(`failed for redis://default:${PASSWORD}@redis:6379/0 at 172.18.0.3`),
    );

    expect(label).toBe("unknown error");
  });
});

describe("createRedisErrorLogger", () => {
  it("logs the first error, then at most one line per interval with a count", () => {
    let time = 0;
    const log = vi.fn();
    const logger = createRedisErrorLogger({ log, now: () => time, intervalMs: 30_000 });
    const refused = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });

    logger.onError(refused);
    time = 1_000;
    logger.onError(refused);
    time = 2_000;
    logger.onError(refused);
    time = 31_000;
    logger.onError(refused);

    expect(log.mock.calls.map(([message]) => message)).toEqual([
      "Redis connection error (ECONNREFUSED); reconnecting automatically.",
      "Redis connection error (ECONNREFUSED); reconnecting automatically. (2 similar error(s) since the last message)",
    ]);
  });

  it("reports recovery once after errors, and nothing on a first, clean connect", () => {
    let time = 0;
    const log = vi.fn();
    const logger = createRedisErrorLogger({ log, now: () => time });

    logger.onReady();
    expect(log).not.toHaveBeenCalled();

    logger.onError(new Error("NOAUTH Authentication required."));
    time = 500;
    logger.onReady();
    logger.onReady();

    expect(log.mock.calls.map(([message]) => message)).toEqual([
      "Redis connection error (NOAUTH); reconnecting automatically.",
      "Redis connection restored.",
    ]);
  });

  it("never logs the password or a URL", () => {
    const log = vi.fn();
    const logger = createRedisErrorLogger({ log });

    logger.onError(new Error(`ERR something about redis://:${PASSWORD}@redis:6379`));

    const output = log.mock.calls.flat().join("\n");
    expect(output).not.toContain(PASSWORD);
    expect(output).not.toContain("redis://");
  });
});

describe("createRedisClient (real ioredis, unreachable server)", () => {
  it("returns at once without waiting for Redis, logs safely, and closes cleanly", async () => {
    const log = vi.fn();
    const startedAt = Date.now();
    // Port 1 on loopback refuses connections: Redis is "down".
    const client = createRedisClient({
      config: { ...config, host: "127.0.0.1", port: 1 },
      log,
    });

    expect(Date.now() - startedAt).toBeLessThan(100);
    expect(client.status).not.toBe("ready");

    await vi.waitFor(() => expect(log).toHaveBeenCalled(), { timeout: 2_000 });
    const output = log.mock.calls.flat().join("\n");
    expect(output).toContain("Redis connection error (ECONNREFUSED); reconnecting automatically.");
    expect(output).not.toContain(PASSWORD);
    expect(output).not.toContain("127.0.0.1");

    const closeStartedAt = Date.now();
    await closeRedisClient(client);
    expect(client.status).toBe("end");
    expect(Date.now() - closeStartedAt).toBeLessThan(500);
  });
});

class FakeRedis extends EventEmitter implements ClosableRedisClient {
  status: string;
  quit = vi.fn<() => Promise<unknown>>();
  disconnect = vi.fn(() => {
    this.endSoon();
  });

  constructor(status: string) {
    super();
    this.status = status;
  }

  endSoon(): void {
    setTimeout(() => {
      this.status = "end";
      this.emit("end");
    }, 1);
  }
}

describe("closeRedisClient", () => {
  it("sends QUIT to a connected client and waits for the end event", async () => {
    const client = new FakeRedis("ready");
    client.quit.mockImplementation(async () => {
      client.endSoon();
      return "OK";
    });

    await closeRedisClient(client, 1_000);

    expect(client.quit).toHaveBeenCalledTimes(1);
    expect(client.disconnect).not.toHaveBeenCalled();
    expect(client.status).toBe("end");
  });

  it("does not resolve before the end event, even after QUIT succeeds", async () => {
    const client = new FakeRedis("ready");
    client.quit.mockResolvedValue("OK");
    let settled = false;

    const closing = closeRedisClient(client, 40).then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(settled).toBe(false);

    await closing;
    expect(client.disconnect).toHaveBeenCalledTimes(1);
  });

  it("falls back to disconnect() when QUIT does not finish in time", async () => {
    const client = new FakeRedis("ready");
    client.quit.mockReturnValue(new Promise(() => undefined));

    const startedAt = Date.now();
    await closeRedisClient(client, 30);

    expect(client.disconnect).toHaveBeenCalledTimes(1);
    expect(Date.now() - startedAt).toBeLessThan(500);
  });

  it("falls back to disconnect() at once when QUIT fails", async () => {
    const client = new FakeRedis("ready");
    client.quit.mockRejectedValue(new Error("Connection is closed."));

    await closeRedisClient(client, 5_000);

    expect(client.disconnect).toHaveBeenCalledTimes(1);
  });

  it.each(["connecting", "reconnecting", "wait", "close"])(
    "disconnects without QUIT while the client is %s (never or no longer connected)",
    async (status) => {
      const client = new FakeRedis(status);

      await closeRedisClient(client, 5_000);

      expect(client.quit).not.toHaveBeenCalled();
      expect(client.disconnect).toHaveBeenCalledTimes(1);
    },
  );

  it("resolves at once for a client that has already ended", async () => {
    const client = new FakeRedis("end");

    await closeRedisClient(client, 5_000);

    expect(client.quit).not.toHaveBeenCalled();
    expect(client.disconnect).not.toHaveBeenCalled();
  });
});
