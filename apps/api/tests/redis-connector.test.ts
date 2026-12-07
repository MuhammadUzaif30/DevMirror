import { spawn } from "node:child_process";
import { createSocket, type Socket as UdpSocket } from "node:dgram";
import { Resolver } from "node:dns";
import type { Server } from "node:http";
import { createServer, type Server as TcpServer, type Socket } from "node:net";
import { fileURLToPath } from "node:url";
import { Redis } from "ioredis";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { closeRedisClient, toRedisOptions } from "../src/redis/client.js";
import { createCancellableLookup } from "../src/net/cancellable-lookup.js";
import { createCancellableDnsConnector } from "../src/redis/connector.js";
import { closeResourcesInParallel, createShutdownHandler } from "../src/server-lifecycle.js";

// ---------------------------------------------------------------------------
// A minimal DNS server on loopback: answers A queries with the address set
// for a name, NXDOMAIN, or nothing at all ("silent"). AAAA queries get an
// empty answer. It records every query it receives.
// ---------------------------------------------------------------------------

type DnsAnswer = string | "nxdomain" | "silent";

interface FakeDns {
  server: string;
  answers: Map<string, DnsAnswer>;
  queries: string[];
  close: () => Promise<void>;
}

function parseQuestion(message: Buffer): { name: string; type: number; end: number } {
  const labels: string[] = [];
  let offset = 12;

  while (message[offset] !== 0) {
    const length = message[offset] ?? 0;
    labels.push(message.subarray(offset + 1, offset + 1 + length).toString("ascii"));
    offset += length + 1;
  }

  const type = message.readUInt16BE(offset + 1);
  return { name: labels.join(".").toLowerCase(), type, end: offset + 5 };
}

async function startFakeDns(): Promise<FakeDns> {
  const answers = new Map<string, DnsAnswer>();
  const queries: string[] = [];
  const socket: UdpSocket = createSocket("udp4");

  socket.on("message", (message, remote) => {
    const { name, type, end } = parseQuestion(message);
    queries.push(name + (type === 1 ? " A" : type === 28 ? " AAAA" : " " + type));
    const answer = answers.get(name) ?? "nxdomain";

    if (answer === "silent") {
      return;
    }

    const header = Buffer.alloc(12);
    message.copy(header, 0, 0, 2); // query id
    const question = message.subarray(12, end);
    const withAddress = answer !== "nxdomain" && type === 1;
    header.writeUInt16BE(answer === "nxdomain" ? 0x8183 : 0x8180, 2);
    header.writeUInt16BE(1, 4); // one question
    header.writeUInt16BE(withAddress ? 1 : 0, 6); // answers

    const parts = [header, question];

    if (withAddress) {
      const record = Buffer.alloc(16);
      record.writeUInt16BE(0xc00c, 0); // pointer to the question's name
      record.writeUInt16BE(1, 2); // type A
      record.writeUInt16BE(1, 4); // class IN
      record.writeUInt32BE(0, 6); // TTL 0: nothing may be cached
      record.writeUInt16BE(4, 10);
      answer.split(".").forEach((octet, index) => record.writeUInt8(Number(octet), 12 + index));
      parts.push(record);
    }

    socket.send(Buffer.concat(parts), remote.port, remote.address);
  });

  await new Promise<void>((resolve) => socket.bind(0, "127.0.0.1", resolve));

  return {
    server: "127.0.0.1:" + socket.address().port,
    answers,
    queries,
    close: () => new Promise<void>((resolve) => socket.close(() => resolve())),
  };
}

// A TCP server standing in for Redis: it records connections and never answers.
async function startTcpServer(
  host: string,
  port = 0,
): Promise<{ server: TcpServer; port: number; sockets: Socket[] }> {
  const sockets: Socket[] = [];
  const server = createServer((socket) => sockets.push(socket));
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  const address = server.address();

  if (!address || typeof address === "string") {
    throw new Error("The test TCP server did not bind to a port.");
  }

  return { server, port: address.port, sockets };
}

async function stopTcpServer(target: { server: TcpServer; sockets: Socket[] }): Promise<void> {
  target.sockets.forEach((socket) => socket.destroy());
  await new Promise((resolve) => target.server.close(resolve));
}

// Lookups by the system resolver (getaddrinfo) show up as GetAddrInfoReqWrap.
// Queries of Node's own DNS client (dns.Resolver) are not listed here at all,
// so whether those are cleaned up is checked with child processes instead.
const pendingSystemDnsLookups = () =>
  process.getActiveResourcesInfo().filter((name) => name === "GetAddrInfoReqWrap");

const connectorPath = fileURLToPath(new URL("../src/redis/connector.ts", import.meta.url));
const lookupPath = fileURLToPath(new URL("../src/net/cancellable-lookup.ts", import.meta.url));
const clientPath = fileURLToPath(new URL("../src/redis/client.ts", import.meta.url));

/**
 * Runs an ES module script in a new Node process (with tsx); resolves when it
 * ends. The script calls mark() once its DNS work has started; msAfterMark
 * is the time from then until the process ended, so it excludes the time to
 * start Node and tsx, which varies a lot between machines.
 */
async function runChild(
  script: string,
): Promise<{ exitCode: number | null; msAfterMark: number | undefined }> {
  const child = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      'const mark = () => process.stdout.write("mark\\n");\n' + script,
    ],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  let markedAt: number | undefined;
  child.stdout.on("data", (chunk: Buffer) => {
    if (markedAt === undefined && chunk.toString().includes("mark")) {
      markedAt = Date.now();
    }
  });
  const exitCode = await new Promise<number | null>((resolve) => child.on("exit", resolve));
  return { exitCode, msAfterMark: markedAt === undefined ? undefined : Date.now() - markedAt };
}

const cleanups: Array<() => unknown> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

function redisClient(host: string, port: number, dns: FakeDns, connectTimeoutMs = 2_000) {
  const client = new Redis({
    ...toRedisOptions({
      host,
      port,
      db: 0,
      username: "api",
      password: "connector-test-password",
      connectTimeoutMs,
      commandTimeoutMs: 2_000,
    }),
    Connector: createCancellableDnsConnector({ servers: [dns.server] }),
  });
  const errors: string[] = [];
  client.on("error", (error: NodeJS.ErrnoException) => errors.push(error.code ?? error.message));
  cleanups.push(() => client.disconnect());
  return { client, errors };
}

describe("createCancellableLookup", () => {
  it("resolves a host name through DNS, in both lookup result forms", async () => {
    const dns = await startFakeDns();
    cleanups.push(dns.close);
    dns.answers.set("redis.test", "10.1.2.3");
    const { lookup } = createCancellableLookup({ servers: [dns.server] });

    const single = await new Promise<unknown[]>((resolve) =>
      lookup("redis.test", { family: 0 }, (...result) => resolve(result)),
    );
    const all = await new Promise<unknown[]>((resolve) =>
      lookup("redis.test", { family: 0, all: true }, (...result) => resolve(result)),
    );

    expect(single).toEqual([null, "10.1.2.3", 4]);
    expect(all).toEqual([null, [{ address: "10.1.2.3", family: 4 }]]);
    expect(dns.queries).toEqual(["redis.test A", "redis.test A"]);
  });

  it("reports ENOTFOUND when the name does not exist", async () => {
    const dns = await startFakeDns();
    cleanups.push(dns.close);
    const { lookup } = createCancellableLookup({ servers: [dns.server] });

    const [error] = await new Promise<unknown[]>((resolve) =>
      lookup("missing.test", { family: 0 }, (...result) => resolve(result)),
    );

    expect((error as NodeJS.ErrnoException).code).toBe("ENOTFOUND");
  });

  it("answers localhost without a DNS query", async () => {
    const dns = await startFakeDns();
    cleanups.push(dns.close);
    const { lookup } = createCancellableLookup({ servers: [dns.server] });

    const result = await new Promise<unknown[]>((resolve) =>
      lookup("localhost", { family: 0 }, (...args) => resolve(args)),
    );

    expect(result).toEqual([null, "127.0.0.1", 4]);
    expect(dns.queries).toEqual([]);
  });

  it("cancels a pending query: its callback gets ECANCELLED at once", async () => {
    const dns = await startFakeDns();
    cleanups.push(dns.close);
    dns.answers.set("slow.test", "silent");
    const { lookup, cancel } = createCancellableLookup({
      servers: [dns.server],
      timeoutMs: 10_000,
    });

    const result = new Promise<unknown[]>((resolve) =>
      lookup("slow.test", { family: 0 }, (...args) => resolve(args)),
    );
    await vi.waitFor(() => expect(dns.queries).toEqual(["slow.test A"]));
    const startedAt = Date.now();
    cancel();
    const [error] = await result;

    expect((error as NodeJS.ErrnoException).code).toBe("ECANCELLED");
    expect(Date.now() - startedAt).toBeLessThan(100);
    expect(pendingSystemDnsLookups()).toEqual([]);
  });

  it("does not delay process.exit() while a query is pending", async () => {
    const dns = await startFakeDns();
    cleanups.push(dns.close);
    dns.answers.set("slow.test", "silent");
    // With the system resolver (dns.lookup) Node would wait for the lookup,
    // up to its 10 s timeout here, before exiting.
    const { exitCode, msAfterMark } = await runChild(`
      import { createCancellableLookup } from ${JSON.stringify(lookupPath)};
      const { lookup } = createCancellableLookup({ servers: [${JSON.stringify(dns.server)}], timeoutMs: 10000 });
      lookup("slow.test", { family: 0 }, () => {});
      mark();
      setTimeout(() => process.exit(0), 100);
    `);

    expect(exitCode).toBe(0);
    expect(dns.queries).toContain("slow.test A");
    // About 100 ms; far below the 10 s DNS timeout.
    expect(msAfterMark).toBeLessThan(1_500);
  });

  it("control: an uncancelled query keeps a process alive until its timeout", async () => {
    const dns = await startFakeDns();
    cleanups.push(dns.close);
    dns.answers.set("slow.test", "silent");
    const { exitCode, msAfterMark } = await runChild(`
      import { createCancellableLookup } from ${JSON.stringify(lookupPath)};
      const { lookup } = createCancellableLookup({ servers: [${JSON.stringify(dns.server)}], timeoutMs: 3000 });
      lookup("slow.test", { family: 0 }, () => {});
      mark();
    `);

    expect(exitCode).toBe(0);
    expect(dns.queries).toContain("slow.test A");
    // The query was sent just before mark(), so the process lived for (almost)
    // the whole 3 s timeout after it.
    expect(msAfterMark).toBeGreaterThanOrEqual(2_900);
  });

  it("leaves nothing behind after cancel: the process ends on its own", async () => {
    const dns = await startFakeDns();
    cleanups.push(dns.close);
    dns.answers.set("slow.test", "silent");
    const { exitCode, msAfterMark } = await runChild(`
      import { createCancellableLookup } from ${JSON.stringify(lookupPath)};
      const { lookup, cancel } = createCancellableLookup({ servers: [${JSON.stringify(dns.server)}], timeoutMs: 10000 });
      lookup("slow.test", { family: 0 }, () => {});
      mark();
      setTimeout(cancel, 100);
    `);

    expect(exitCode).toBe(0);
    expect(dns.queries).toContain("slow.test A");
    // About 100 ms. Without cancel this process would live for the 10 s DNS timeout.
    expect(msAfterMark).toBeLessThan(1_500);
  });
});

describe("createCancellableDnsConnector with a real ioredis client", () => {
  it("connects to the address DNS returns for the host name", async () => {
    const dns = await startFakeDns();
    cleanups.push(dns.close);
    const redis = await startTcpServer("127.0.0.1");
    cleanups.push(() => stopTcpServer(redis));
    dns.answers.set("redis.test", "127.0.0.1");

    const { client } = redisClient("redis.test", redis.port, dns);

    await vi.waitFor(() => expect(redis.sockets).toHaveLength(1));
    expect(dns.queries).toContain("redis.test A");
    expect(client.status).not.toBe("end");
  });

  it("connects to an IP address without any DNS query", async () => {
    const dns = await startFakeDns();
    cleanups.push(dns.close);
    const redis = await startTcpServer("127.0.0.1");
    cleanups.push(() => stopTcpServer(redis));

    redisClient("127.0.0.1", redis.port, dns);

    await vi.waitFor(() => expect(redis.sockets).toHaveLength(1));
    expect(dns.queries).toEqual([]);
  });

  it("keeps reconnecting after a DNS failure and connects once the name resolves", async () => {
    const dns = await startFakeDns();
    cleanups.push(dns.close);
    const redis = await startTcpServer("127.0.0.1");
    cleanups.push(() => stopTcpServer(redis));

    const { client, errors } = redisClient("redis.test", redis.port, dns);

    await vi.waitFor(() => expect(errors).toContain("ENOTFOUND"));
    // A DNS failure is an ordinary connection error: the client retries.
    expect(client.status).not.toBe("end");
    dns.answers.set("redis.test", "127.0.0.1");

    await vi.waitFor(() => expect(redis.sockets).toHaveLength(1), { timeout: 3_000 });
  });

  it("resolves again on reconnect and follows a changed IP address", async () => {
    const dns = await startFakeDns();
    cleanups.push(dns.close);
    const first = await startTcpServer("127.0.0.1");
    // Same port on a second loopback address: "the container got a new IP".
    const second = await startTcpServer("127.0.0.2", first.port);
    cleanups.push(() => stopTcpServer(second));
    dns.answers.set("redis.test", "127.0.0.1");

    redisClient("redis.test", first.port, dns);
    await vi.waitFor(() => expect(first.sockets).toHaveLength(1));
    const queriesBefore = dns.queries.filter((query) => query === "redis.test A").length;

    dns.answers.set("redis.test", "127.0.0.2");
    await stopTcpServer(first);

    await vi.waitFor(() => expect(second.sockets).toHaveLength(1), { timeout: 3_000 });
    expect(dns.queries.filter((query) => query === "redis.test A").length).toBeGreaterThan(
      queriesBefore,
    );
  });

  it("closes at once when disconnected while DNS is pending", async () => {
    const dns = await startFakeDns();
    cleanups.push(dns.close);
    dns.answers.set("redis.test", "silent");
    const { client } = redisClient("redis.test", 6379, dns);

    await vi.waitFor(() => expect(dns.queries).toContain("redis.test A"));
    expect(client.status).toBe("connecting");
    const startedAt = Date.now();

    await closeRedisClient(client);

    expect(client.status).toBe("end");
    expect(Date.now() - startedAt).toBeLessThan(500);
    expect(pendingSystemDnsLookups()).toEqual([]);
  });

  it("cancels the query when the connect timeout destroys the socket", async () => {
    const dns = await startFakeDns();
    cleanups.push(dns.close);
    dns.answers.set("redis.test", "silent");
    // A pass-through spy: the real cancel() still runs.
    const cancelSpy = vi.spyOn(Resolver.prototype, "cancel");
    cleanups.push(() => cancelSpy.mockRestore());
    const { client, errors } = redisClient("redis.test", 6379, dns, 200);

    await vi.waitFor(() => expect(errors).toContain("ETIMEDOUT"), { timeout: 2_000 });

    // Closing the timed-out socket cancels its query. Node emits "close" one
    // event-loop phase after ioredis reports ETIMEDOUT, so wait briefly for
    // it. The client keeps reconnecting, with a new query per attempt.
    await vi.waitFor(() => expect(cancelSpy).toHaveBeenCalled(), { timeout: 500, interval: 10 });
    expect(client.status).not.toBe("end");
    await vi.waitFor(() =>
      expect(dns.queries.filter((query) => query === "redis.test A").length).toBeGreaterThan(1),
    );
    await closeRedisClient(client);
    expect(pendingSystemDnsLookups()).toEqual([]);
  });
});

describe("a real ioredis client closed while DNS is pending", () => {
  it("lets the process end on its own right after closeRedisClient()", async () => {
    const dns = await startFakeDns();
    cleanups.push(dns.close);
    dns.answers.set("redis.test", "silent");
    // connectTimeout 10 s: only cancellation can end the pending query early.
    const { exitCode, msAfterMark } = await runChild(`
      import { Redis } from "ioredis";
      import { closeRedisClient, toRedisOptions } from ${JSON.stringify(clientPath)};
      import { createCancellableDnsConnector } from ${JSON.stringify(connectorPath)};
      const client = new Redis({
        ...toRedisOptions({ host: "redis.test", port: 6379, db: 0, password: "x", connectTimeoutMs: 10000, commandTimeoutMs: 2000 }),
        Connector: createCancellableDnsConnector({ servers: [${JSON.stringify(dns.server)}] }),
      });
      client.on("error", () => {});
      mark();
      setTimeout(() => void closeRedisClient(client), 200);
    `);

    expect(exitCode).toBe(0);
    expect(dns.queries).toContain("redis.test A");
    // About 200 ms; without cancellation the query would live for 10 s.
    expect(msAfterMark).toBeLessThan(1_500);
  });
});

describe("API shutdown while the Redis host name cannot be resolved", () => {
  it("exits with code 0 well within 5 s, without any system DNS lookup pending", async () => {
    const dns = await startFakeDns();
    cleanups.push(dns.close);
    // Like a stopped Compose service: its name gets no timely DNS answer.
    dns.answers.set("redis.test", "silent");
    const { client } = redisClient("redis.test", 6379, dns);
    const app = createApp({
      probePostgres: async () => undefined,
      probeRedis: async () => undefined,
    });
    const server: Server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    await vi.waitFor(() => expect(dns.queries).toContain("redis.test A"));

    const endPool = vi.fn(async () => undefined);
    const exit = vi.fn<(code: number) => void>();
    const shutdown = createShutdownHandler({
      server,
      closeResources: () =>
        closeResourcesInParallel([
          { name: "PostgreSQL pool", close: endPool },
          { name: "Redis client", close: () => closeRedisClient(client) },
        ]),
      exit,
      setExitCode: vi.fn(),
      log: { info: vi.fn(), error: vi.fn() },
    });
    const startedAt = Date.now();

    await shutdown("SIGTERM");

    expect(Date.now() - startedAt).toBeLessThan(5_000);
    expect(exit.mock.calls).toEqual([[0]]);
    expect(endPool).toHaveBeenCalledTimes(1);
    expect(client.status).toBe("end");
    expect(server.listening).toBe(false);
    expect(pendingSystemDnsLookups()).toEqual([]);
  });
});
