import { EventEmitter } from "node:events";
import type { Server } from "node:http";
import { createServer, type Server as TcpServer, type Socket } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import {
  closeRedisClient,
  createRedisClient,
  type ClosableRedisClient,
} from "../src/redis/client.js";
import {
  closeResourcesInParallel,
  closeServerGracefully,
  createShutdownHandler,
  elapsedMs,
} from "../src/server-lifecycle.js";

/** The exact shutdown-complete line that CI parses: "complete in <N> ms". */
const SHUTDOWN_COMPLETE_LINE = /^DevMirror API shutdown complete in \d+ ms$/;

const openServers: Server[] = [];

async function listen(app: ReturnType<typeof createApp>): Promise<{ server: Server; url: string }> {
  const server = app.listen(0, "127.0.0.1");
  openServers.push(server);

  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });

  const address = server.address();

  if (!address || typeof address === "string") {
    throw new Error("The test API server did not bind to a TCP port.");
  }

  return { server, url: "http://127.0.0.1:" + address.port };
}

afterEach(async () => {
  await Promise.all(
    openServers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          if (!server.listening) {
            resolve();
            return;
          }

          server.close(() => resolve());
          server.closeAllConnections();
        }),
    ),
  );
});

describe("closeServerGracefully", () => {
  it("drains an active request before closing the database pool", async () => {
    let signalProbeStarted!: () => void;
    let releaseProbe!: () => void;
    let responseReceived = false;
    const probeStarted = new Promise<void>((resolve) => {
      signalProbeStarted = resolve;
    });
    const probe = new Promise<void>((resolve) => {
      releaseProbe = resolve;
    });
    const { server, url } = await listen(
      createApp({
        probePostgres: () => {
          signalProbeStarted();
          return probe;
        },
        probeRedis: async () => undefined,
      }),
    );
    const requestPromise = fetch(url + "/api/v1/ready").then((response) => {
      responseReceived = true;
      return response;
    });

    await probeStarted;
    const closePool = vi.fn(async () => {
      expect(responseReceived).toBe(true);
    });
    const shutdown = closeServerGracefully(server, closePool, { gracePeriodMs: 500 });

    expect(closePool).not.toHaveBeenCalled();
    releaseProbe();

    const response = await requestPromise;
    expect(response.status).toBe(200);
    await shutdown;
    expect(closePool).toHaveBeenCalledTimes(1);
  });

  it("closes active connections and the pool when the grace deadline expires", async () => {
    let signalProbeStarted!: () => void;
    const probeStarted = new Promise<void>((resolve) => {
      signalProbeStarted = resolve;
    });
    const { server, url } = await listen(
      createApp({
        probePostgres: () => {
          signalProbeStarted();
          return new Promise<void>(() => undefined);
        },
        probeRedis: async () => undefined,
        // Longer than the grace period, so the request is still in flight when
        // shutdown force-closes it, but short enough not to outlive the test.
        readinessTimeoutMs: 200,
      }),
    );
    const requestPromise = fetch(url + "/api/v1/ready").catch((error: unknown) => error);

    await probeStarted;
    const closePool = vi.fn(async () => undefined);
    await closeServerGracefully(server, closePool, { gracePeriodMs: 25 });

    expect(closePool).toHaveBeenCalledTimes(1);
    expect(await requestPromise).toBeInstanceOf(Error);
  });

  it("rejects within the deadline when the database pool never finishes closing", async () => {
    const { server } = await listen(
      createApp({ probePostgres: async () => undefined, probeRedis: async () => undefined }),
    );
    const closePool = vi.fn(() => new Promise<void>(() => undefined));
    const startedAt = Date.now();

    await expect(
      closeServerGracefully(server, closePool, { gracePeriodMs: 25, poolCloseTimeoutMs: 50 }),
    ).rejects.toThrow("Database and Redis connections did not close before the shutdown deadline.");

    expect(closePool).toHaveBeenCalledTimes(1);
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });

  it("closes the pool only after the server stops accepting connections", async () => {
    const { server } = await listen(
      createApp({ probePostgres: async () => undefined, probeRedis: async () => undefined }),
    );
    const closePool = vi.fn(async () => {
      expect(server.listening).toBe(false);
    });

    await closeServerGracefully(server, closePool, { gracePeriodMs: 500 });

    expect(closePool).toHaveBeenCalledTimes(1);
  });

  it("still closes the pool and reports the error when the server was not running", async () => {
    const { server } = await listen(
      createApp({ probePostgres: async () => undefined, probeRedis: async () => undefined }),
    );
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const closePool = vi.fn(async () => undefined);

    await expect(closeServerGracefully(server, closePool)).rejects.toThrow();
    expect(closePool).toHaveBeenCalledTimes(1);
  });
});

describe("closeResourcesInParallel", () => {
  it("starts closing every resource before any of them finishes", async () => {
    const started: string[] = [];
    const releases: Array<() => void> = [];
    const resource = (name: string) => ({
      name,
      close: () =>
        new Promise<void>((resolve) => {
          started.push(name);
          releases.push(resolve);
        }),
    });

    const closing = closeResourcesInParallel([
      resource("PostgreSQL pool"),
      resource("Redis client"),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 5));

    expect(started).toEqual(["PostgreSQL pool", "Redis client"]);
    releases.forEach((release) => release());
    await expect(closing).resolves.toBeUndefined();
  });

  it("still closes the others when one fails, then names only the failed resource", async () => {
    const closeRedis = vi.fn(async () => undefined);

    await expect(
      closeResourcesInParallel([
        {
          name: "PostgreSQL pool",
          close: async () => {
            throw new Error("password=pg-secret connection details");
          },
        },
        { name: "Redis client", close: closeRedis },
      ]),
    ).rejects.toThrow(/^Could not close: PostgreSQL pool\.$/);
    expect(closeRedis).toHaveBeenCalledTimes(1);
  });

  it("handles a close function that throws synchronously", async () => {
    await expect(
      closeResourcesInParallel([
        {
          name: "Redis client",
          close: () => {
            throw new Error("sync failure");
          },
        },
      ]),
    ).rejects.toThrow("Could not close: Redis client.");
  });
});

class StuckRedis implements ClosableRedisClient {
  status = "ready";
  private endListeners: Array<() => void> = [];
  quit = vi.fn(() => new Promise<unknown>(() => undefined));
  disconnect = vi.fn(() => {
    setTimeout(() => {
      this.status = "end";
      this.endListeners.splice(0).forEach((listener) => listener());
    }, 1);
  });

  once(_event: "end", listener: () => void): this {
    this.endListeners.push(listener);
    return this;
  }
}

describe("closeServerGracefully with PostgreSQL and Redis", () => {
  it("closes both, using disconnect() when Redis QUIT hangs, within the budget", async () => {
    const { server } = await listen(
      createApp({ probePostgres: async () => undefined, probeRedis: async () => undefined }),
    );
    const endPool = vi.fn(async () => undefined);
    const redis = new StuckRedis();
    const startedAt = Date.now();

    await closeServerGracefully(
      server,
      () =>
        closeResourcesInParallel([
          { name: "PostgreSQL pool", close: endPool },
          { name: "Redis client", close: () => closeRedisClient(redis, 40) },
        ]),
      { gracePeriodMs: 25, poolCloseTimeoutMs: 1_000 },
    );

    expect(endPool).toHaveBeenCalledTimes(1);
    expect(redis.quit).toHaveBeenCalledTimes(1);
    expect(redis.disconnect).toHaveBeenCalledTimes(1);
    expect(redis.status).toBe("end");
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });

  it("closes a Redis client that never connected without waiting", async () => {
    const { server } = await listen(
      createApp({ probePostgres: async () => undefined, probeRedis: async () => undefined }),
    );
    const redis = new StuckRedis();
    redis.status = "reconnecting";

    await closeServerGracefully(
      server,
      () =>
        closeResourcesInParallel([
          { name: "PostgreSQL pool", close: async () => undefined },
          { name: "Redis client", close: () => closeRedisClient(redis, 5_000) },
        ]),
      { gracePeriodMs: 25, poolCloseTimeoutMs: 200 },
    );

    expect(redis.quit).not.toHaveBeenCalled();
    expect(redis.disconnect).toHaveBeenCalledTimes(1);
  });

  it("still rejects at the shared budget if a resource never closes", async () => {
    const { server } = await listen(
      createApp({ probePostgres: async () => undefined, probeRedis: async () => undefined }),
    );

    await expect(
      closeServerGracefully(
        server,
        () =>
          closeResourcesInParallel([
            { name: "PostgreSQL pool", close: () => new Promise<void>(() => undefined) },
            { name: "Redis client", close: async () => undefined },
          ]),
        { gracePeriodMs: 25, poolCloseTimeoutMs: 50 },
      ),
    ).rejects.toThrow("Database and Redis connections did not close before the shutdown deadline.");
  });

  it("keeps the 9-second hard deadline above the 5 s drain plus 3 s close budget, below Compose's 10 s", async () => {
    const timeouts = await import("../src/config/timeouts.js");

    expect(timeouts.SHUTDOWN_GRACE_PERIOD_MS + timeouts.POOL_CLOSE_TIMEOUT_MS).toBeLessThan(
      timeouts.SHUTDOWN_HARD_DEADLINE_MS,
    );
    expect(timeouts.SHUTDOWN_HARD_DEADLINE_MS).toBe(9_000);
    expect(timeouts.SHUTDOWN_HARD_DEADLINE_MS).toBeLessThan(10_000);
    expect(timeouts.REDIS_QUIT_TIMEOUT_MS).toBeLessThan(timeouts.POOL_CLOSE_TIMEOUT_MS);
  });
});

function shutdownSpies() {
  return {
    exit: vi.fn<(code: number) => void>(),
    setExitCode: vi.fn<(code: number) => void>(),
    log: { info: vi.fn<(message: string) => void>(), error: vi.fn<(message: string) => void>() },
  };
}

/** A connected Redis client whose QUIT succeeds and then emits "end". */
class AvailableRedis extends EventEmitter implements ClosableRedisClient {
  status = "ready";
  quit = vi.fn(async () => {
    setTimeout(() => {
      this.status = "end";
      this.emit("end");
    }, 1);
    return "OK";
  });
  disconnect = vi.fn();
}

/**
 * A TCP server that accepts connections and never answers: to the client it
 * looks like an unresponsive Redis. Only listens on loopback.
 */
async function startSilentServer(): Promise<{
  server: TcpServer;
  port: number;
  sockets: Socket[];
}> {
  const sockets: Socket[] = [];
  const server = createServer((socket) => sockets.push(socket));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();

  if (!address || typeof address === "string") {
    throw new Error("The silent server did not bind to a TCP port.");
  }

  return { server, port: address.port, sockets };
}

const redisTestConfig = {
  host: "127.0.0.1",
  db: 0,
  username: "api",
  password: "shutdown-test-password",
  connectTimeoutMs: 2_000,
  commandTimeoutMs: 2_000,
};

describe("createShutdownHandler", () => {
  it("shuts down gracefully with Redis available, then exits with code 0", async () => {
    const { server } = await listen(
      createApp({ probePostgres: async () => undefined, probeRedis: async () => undefined }),
    );
    const order: string[] = [];
    const redis = new AvailableRedis();
    const endPool = vi.fn(async () => {
      order.push("pool closed");
    });
    const spies = shutdownSpies();
    spies.exit.mockImplementation((code) => order.push("exit " + code));
    const shutdown = createShutdownHandler({
      server,
      closeResources: () =>
        closeResourcesInParallel([
          { name: "PostgreSQL pool", close: endPool },
          {
            name: "Redis client",
            close: () => closeRedisClient(redis).then(() => void order.push("redis closed")),
          },
        ]),
      ...spies,
      hardDeadlineMs: 100,
    });

    await shutdown("SIGTERM");

    expect(server.listening).toBe(false);
    expect(endPool).toHaveBeenCalledTimes(1);
    expect(redis.quit).toHaveBeenCalledTimes(1);
    expect(redis.disconnect).not.toHaveBeenCalled();
    // exit(0) only after both resources have finished closing.
    expect(order.at(-1)).toBe("exit 0");
    expect(order.slice(0, 2).sort()).toEqual(["pool closed", "redis closed"]);
    expect(spies.log.info.mock.calls.map(([message]) => message)).toEqual([
      "DevMirror API received SIGTERM; shutting down.",
      expect.stringMatching(SHUTDOWN_COMPLETE_LINE),
    ]);
    expect(spies.setExitCode).not.toHaveBeenCalled();

    // The hard deadline was cleared: no second exit after it would have fired.
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(spies.exit.mock.calls).toEqual([[0]]);
  });

  it.each([
    ["refusing connections (never connected)", "refused"],
    ["accepting connections but never answering", "silent"],
  ] as const)("exits with code 0 well within 5 s when Redis is %s", async (_description, mode) => {
    const { server } = await listen(
      createApp({ probePostgres: async () => undefined, probeRedis: async () => undefined }),
    );
    const silent = mode === "silent" ? await startSilentServer() : undefined;
    const redis = createRedisClient({
      config: { ...redisTestConfig, port: silent ? silent.port : 1 },
      log: () => undefined,
    });

    try {
      // Let the client reach its unavailable state before shutting down.
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(redis.status).not.toBe("ready");

      const endPool = vi.fn(async () => undefined);
      const spies = shutdownSpies();
      const shutdown = createShutdownHandler({
        server,
        closeResources: () =>
          closeResourcesInParallel([
            { name: "PostgreSQL pool", close: endPool },
            { name: "Redis client", close: () => closeRedisClient(redis) },
          ]),
        ...spies,
      });
      const startedAt = Date.now();

      await shutdown("SIGTERM");

      expect(Date.now() - startedAt).toBeLessThan(5_000);
      expect(spies.exit.mock.calls).toEqual([[0]]);
      expect(endPool).toHaveBeenCalledTimes(1);
      expect(redis.status).toBe("end");
      expect(server.listening).toBe(false);
    } finally {
      redis.disconnect();
      silent?.sockets.forEach((socket) => socket.destroy());
      await new Promise((resolve) => silent?.server.close(resolve) ?? resolve(undefined));
    }
  });

  it("exits after cleanup without waiting for handles Node cannot cancel", async () => {
    const { server } = await listen(
      createApp({ probePostgres: async () => undefined, probeRedis: async () => undefined }),
    );
    // Stands in for a pending DNS lookup of a stopped Redis container: a
    // referenced handle that would keep the event loop alive for seconds.
    const lingering = setTimeout(() => undefined, 30_000);
    const spies = shutdownSpies();

    try {
      const shutdown = createShutdownHandler({
        server,
        closeResources: async () => undefined,
        ...spies,
      });
      const startedAt = Date.now();

      await shutdown("SIGTERM");

      expect(spies.exit.mock.calls).toEqual([[0]]);
      expect(Date.now() - startedAt).toBeLessThan(1_000);
    } finally {
      clearTimeout(lingering);
    }
  });

  it("logs the shutdown duration from the monotonic clock, in the format CI parses, before exiting", async () => {
    const { server } = await listen(
      createApp({ probePostgres: async () => undefined, probeRedis: async () => undefined }),
    );
    const order: string[] = [];
    const spies = shutdownSpies();
    spies.log.info.mockImplementation((message) => order.push(message));
    spies.exit.mockImplementation((code) => order.push("exit " + code));
    // Signal at 5 s of uptime; shutdown finishes 1234.9 ms later (whole ms are logged).
    const readings = [5_000_000_000n, 6_234_900_000n];
    const hrtime = vi.fn(() => {
      const reading = readings.shift();
      if (reading === undefined) throw new Error("Unexpected extra clock reading.");
      return reading;
    });
    const shutdown = createShutdownHandler({
      server,
      closeResources: async () => undefined,
      ...spies,
      hrtime,
    });

    await shutdown("SIGTERM");

    expect(hrtime).toHaveBeenCalledTimes(2);
    expect(order).toEqual([
      "DevMirror API received SIGTERM; shutting down.",
      "DevMirror API shutdown complete in 1234 ms",
      "exit 0",
    ]);
    expect(order[1]).toMatch(SHUTDOWN_COMPLETE_LINE);
  });

  it("does not log shutdown complete when cleanup fails", async () => {
    const { server } = await listen(
      createApp({ probePostgres: async () => undefined, probeRedis: async () => undefined }),
    );
    const spies = shutdownSpies();
    const shutdown = createShutdownHandler({
      server,
      closeResources: async () => {
        throw new Error("Could not close: PostgreSQL pool.");
      },
      ...spies,
      hardDeadlineMs: 60_000,
    });

    await shutdown("SIGTERM");

    expect(spies.log.info.mock.calls.map(([message]) => message)).toEqual([
      "DevMirror API received SIGTERM; shutting down.",
    ]);
    expect(spies.exit).not.toHaveBeenCalled();
  });

  it("converts hrtime nanoseconds to whole milliseconds, rounding down", () => {
    expect(elapsedMs(0n, 0n)).toBe(0);
    expect(elapsedMs(10n, 999_999n)).toBe(0);
    expect(elapsedMs(1_000n, 7_000_000_999n)).toBe(6_999);
    expect(elapsedMs(0n, 7_000_000_000n)).toBe(7_000);
  });

  it("runs only once when several signals arrive", async () => {
    const { server } = await listen(
      createApp({ probePostgres: async () => undefined, probeRedis: async () => undefined }),
    );
    const closeResources = vi.fn(async () => undefined);
    const spies = shutdownSpies();
    const shutdown = createShutdownHandler({ server, closeResources, ...spies });

    const first = shutdown("SIGTERM");
    const second = shutdown("SIGINT");

    expect(second).toBe(first);
    await Promise.all([first, second]);
    await shutdown("SIGTERM");

    expect(closeResources).toHaveBeenCalledTimes(1);
    expect(spies.exit.mock.calls).toEqual([[0]]);
    expect(spies.log.info.mock.calls.map(([message]) => message)).toEqual([
      "DevMirror API received SIGTERM; shutting down.",
      expect.stringMatching(SHUTDOWN_COMPLETE_LINE),
    ]);
  });

  it("does not force an exit when cleanup fails: sets exit code 1 instead", async () => {
    const { server } = await listen(
      createApp({ probePostgres: async () => undefined, probeRedis: async () => undefined }),
    );
    const spies = shutdownSpies();
    const shutdown = createShutdownHandler({
      server,
      closeResources: () =>
        closeResourcesInParallel([
          {
            name: "PostgreSQL pool",
            close: async () => {
              throw new Error("password=must-not-be-logged");
            },
          },
        ]),
      ...spies,
      hardDeadlineMs: 5_000,
    });

    await shutdown("SIGTERM");

    expect(spies.exit).not.toHaveBeenCalled();
    expect(spies.setExitCode.mock.calls).toEqual([[1]]);
    expect(spies.log.error.mock.calls.map(([message]) => message)).toEqual([
      "DevMirror API shutdown failed: Could not close: PostgreSQL pool..",
    ]);
    expect(JSON.stringify(spies.log.error.mock.calls)).not.toContain("must-not-be-logged");
  });

  it("exits with code 1 at the hard deadline when cleanup genuinely hangs", async () => {
    const { server } = await listen(
      createApp({ probePostgres: async () => undefined, probeRedis: async () => undefined }),
    );
    const spies = shutdownSpies();
    const shutdown = createShutdownHandler({
      server,
      closeResources: () => new Promise<void>(() => undefined),
      ...spies,
      hardDeadlineMs: 50,
      timeouts: { gracePeriodMs: 10, poolCloseTimeoutMs: 400 },
    });
    const startedAt = Date.now();
    const result = shutdown("SIGTERM");

    await vi.waitFor(() => expect(spies.exit).toHaveBeenCalled(), { timeout: 1_000 });

    expect(spies.exit.mock.calls).toEqual([[1]]);
    expect(Date.now() - startedAt).toBeLessThan(300);
    expect(spies.log.error).toHaveBeenCalledWith(
      "DevMirror API shutdown exceeded its deadline; exiting.",
    );

    // The close budget still ends the hung cleanup afterwards; it never exits 0.
    await result;
    expect(spies.exit.mock.calls).toEqual([[1]]);
    expect(spies.setExitCode.mock.calls).toEqual([[1]]);
  });
});
