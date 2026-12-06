import type { Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { closeServerGracefully } from "../src/server-lifecycle.js";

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
    const { server } = await listen(createApp({ probePostgres: async () => undefined }));
    const closePool = vi.fn(() => new Promise<void>(() => undefined));
    const startedAt = Date.now();

    await expect(
      closeServerGracefully(server, closePool, { gracePeriodMs: 25, poolCloseTimeoutMs: 50 }),
    ).rejects.toThrow("Database pool did not close before the shutdown deadline.");

    expect(closePool).toHaveBeenCalledTimes(1);
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });

  it("closes the pool only after the server stops accepting connections", async () => {
    const { server } = await listen(createApp({ probePostgres: async () => undefined }));
    const closePool = vi.fn(async () => {
      expect(server.listening).toBe(false);
    });

    await closeServerGracefully(server, closePool, { gracePeriodMs: 500 });

    expect(closePool).toHaveBeenCalledTimes(1);
  });

  it("still closes the pool and reports the error when the server was not running", async () => {
    const { server } = await listen(createApp({ probePostgres: async () => undefined }));
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const closePool = vi.fn(async () => undefined);

    await expect(closeServerGracefully(server, closePool)).rejects.toThrow();
    expect(closePool).toHaveBeenCalledTimes(1);
  });
});
