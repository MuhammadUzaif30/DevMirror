import { spawn } from "node:child_process";
import { createSocket, type Socket as UdpSocket } from "node:dgram";
import { Resolver } from "node:dns";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, Socket, type Server as TcpServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client, Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POSTGRES_CONNECT_TIMEOUT_MS, POSTGRES_DNS_TIMEOUT_MS } from "../src/config/timeouts.js";
import { CancellableDnsSocket, createPostgresSocketFactory } from "../src/db/socket.js";

// ---------------------------------------------------------------------------
// Test doubles, all on loopback: a DNS server that answers A queries with a
// set address, NXDOMAIN, or nothing ("silent"), and TCP servers standing in
// for PostgreSQL that accept connections and never answer. No real
// PostgreSQL is needed here; TLS and a real server are covered by the
// PostgreSQL integration tests.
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

interface SilentServer {
  port: number;
  sockets: Socket[];
  close: () => Promise<void>;
}

/** Accepts TCP connections (or Unix-socket connections) and never answers. */
async function startSilentServer(
  listenOn: { host: string; port?: number } | { path: string },
): Promise<SilentServer> {
  const sockets: Socket[] = [];
  const server: TcpServer = createServer((socket) => sockets.push(socket));
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    if ("path" in listenOn) {
      server.listen(listenOn.path, resolve);
    } else {
      server.listen(listenOn.port ?? 0, listenOn.host, resolve);
    }
  });
  const address = server.address();

  return {
    port: address && typeof address === "object" ? address.port : 0,
    sockets,
    close: async () => {
      sockets.forEach((socket) => socket.destroy());
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

// Lookups by the system resolver (getaddrinfo) show up as GetAddrInfoReqWrap.
const pendingSystemDnsLookups = () =>
  process.getActiveResourcesInfo().filter((name) => name === "GetAddrInfoReqWrap");

const socketModulePath = fileURLToPath(new URL("../src/db/socket.ts", import.meta.url));

/**
 * Runs an ES module script in a new Node process (with tsx); resolves when it
 * ends. The script calls mark() once its DNS work has started; msAfterMark
 * is the time from then until the process ended, excluding Node and tsx
 * start-up time.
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

beforeEach(() => {
  // Sockets created without a `log` option write their lookup lines to
  // console.info; keep them out of the test output.
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

async function fakeDns(): Promise<FakeDns> {
  const dns = await startFakeDns();
  cleanups.push(dns.close);
  return dns;
}

async function silentServer(
  listenOn: { host: string; port?: number } | { path: string },
): Promise<SilentServer> {
  const server = await startSilentServer(listenOn);
  cleanups.push(server.close);
  return server;
}

/** Connection settings for a pg client that talks to the test doubles. */
function clientConfig(host: string, port: number, connectionTimeoutMillis = 2_000) {
  return { host, port, user: "test", password: "test", database: "test", connectionTimeoutMillis };
}

/**
 * Registers a socket for clean-up: after the test it is destroyed and its
 * "close" event awaited. The listener is attached at once, because a socket
 * destroyed by an error emits "close" (and with it cancel()) a little later;
 * otherwise that late cancel() would be counted by the next test's spies.
 */
function track<T extends Socket>(socket: T): T {
  const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
  cleanups.push(() => {
    socket.destroy();
    return closed;
  });
  return socket;
}

/**
 * pg's `stream` option for these tests: real CancellableDnsSockets, each
 * destroyed and awaited after the test, so no late "close" (and its
 * cancel()) is counted by the next test's spies.
 */
function trackedSocketFactory(
  options: Parameters<typeof createPostgresSocketFactory>[0] = {},
): () => CancellableDnsSocket {
  const factory = createPostgresSocketFactory(options);

  return () => track(factory());
}

function connectSocket(socket: CancellableDnsSocket, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
    socket.connect(port, host);
  });
}

describe("pg's use of the stream option (regression for the pinned pg version)", () => {
  it("creates one socket per client and calls connect(port, host) on it", async () => {
    const server = await silentServer({ host: "127.0.0.1" });
    const connectSpy = vi.spyOn(CancellableDnsSocket.prototype, "connect");
    const factory = vi.fn(trackedSocketFactory());
    const client = new Client({ ...clientConfig("127.0.0.1", server.port, 300), stream: factory });
    client.on("error", () => undefined);

    await expect(client.connect()).rejects.toThrow();

    expect(factory).toHaveBeenCalledTimes(1);
    expect(connectSpy).toHaveBeenCalledTimes(1);
    expect(connectSpy.mock.calls[0]).toEqual([server.port, "127.0.0.1"]);
  });

  it("calls connect(path, undefined) for a Unix-socket host", async () => {
    const directory = mkdtempSync(join(tmpdir(), "devmirror-pg-socket-"));
    cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
    const path = join(directory, ".s.PGSQL.5432");
    await silentServer({ path });
    const connectSpy = vi.spyOn(CancellableDnsSocket.prototype, "connect");
    const client = new Client({
      ...clientConfig(directory, 5432, 300),
      stream: trackedSocketFactory(),
    });
    client.on("error", () => undefined);

    await expect(client.connect()).rejects.toThrow();

    // pg passes the path as the first argument and no host.
    expect(connectSpy.mock.calls[0]).toEqual([path, undefined]);
  });
});

describe("CancellableDnsSocket", () => {
  it("resolves a host name through DNS and connects to the returned address", async () => {
    const dns = await fakeDns();
    const server = await silentServer({ host: "127.0.0.2" });
    dns.answers.set("db.test", "127.0.0.2");
    const socket = track(new CancellableDnsSocket({ servers: [dns.server] }));

    await connectSocket(socket, server.port, "db.test");

    expect(socket.remoteAddress).toBe("127.0.0.2");
    expect(dns.queries).toContain("db.test A");
    expect(pendingSystemDnsLookups()).toEqual([]);
  });

  it("connects to an IP address without any DNS query", async () => {
    const dns = await fakeDns();
    const server = await silentServer({ host: "127.0.0.1" });
    const socket = track(new CancellableDnsSocket({ servers: [dns.server] }));

    await connectSocket(socket, server.port, "127.0.0.1");

    expect(socket.remoteAddress).toBe("127.0.0.1");
    expect(dns.queries).toEqual([]);
  });

  it("connects to a Unix socket without any DNS query", async () => {
    const dns = await fakeDns();
    const directory = mkdtempSync(join(tmpdir(), "devmirror-pg-socket-"));
    cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
    const server = await silentServer({ path: join(directory, ".s.PGSQL.5432") });
    const client = new Client({
      ...clientConfig(directory, 5432, 300),
      stream: trackedSocketFactory({ servers: [dns.server] }),
    });
    client.on("error", () => undefined);

    await expect(client.connect()).rejects.toThrow();

    expect(server.sockets).toHaveLength(1);
    expect(dns.queries).toEqual([]);
  });

  it("fails a pg connection at once with ENOTFOUND when the name does not exist", async () => {
    const dns = await fakeDns();
    const client = new Client({
      ...clientConfig("missing.test", 5432),
      stream: trackedSocketFactory({ servers: [dns.server] }),
    });
    client.on("error", () => undefined);
    const startedAt = Date.now();

    await expect(client.connect()).rejects.toMatchObject({ code: "ENOTFOUND" });

    expect(Date.now() - startedAt).toBeLessThan(1_000);
    expect(dns.queries).toContain("missing.test A");
  });

  it("cancels its pending DNS query when the socket is destroyed", async () => {
    const dns = await fakeDns();
    dns.answers.set("slow.test", "silent");
    const cancelSpy = vi.spyOn(Resolver.prototype, "cancel");
    const socket = track(new CancellableDnsSocket({ servers: [dns.server], timeoutMs: 10_000 }));
    const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
    socket.on("error", () => undefined);
    socket.connect(5432, "slow.test");
    await vi.waitFor(() => expect(dns.queries).toContain("slow.test A"));
    const startedAt = Date.now();

    socket.destroy();
    await closed;

    expect(Date.now() - startedAt).toBeLessThan(500);
    expect(cancelSpy).toHaveBeenCalledTimes(1);
  });

  it("gives every socket its own resolver: destroying one cancels only its query", async () => {
    const dns = await fakeDns();
    dns.answers.set("slow.test", "silent");
    const cancelSpy = vi.spyOn(Resolver.prototype, "cancel");
    const factory = createPostgresSocketFactory({ servers: [dns.server], timeoutMs: 10_000 });
    const first = factory();
    const second = factory();
    [first, second].forEach((socket) => {
      track(socket);
      socket.on("error", () => undefined);
      socket.connect(5432, "slow.test");
    });
    await vi.waitFor(() =>
      expect(dns.queries.filter((query) => query === "slow.test A")).toHaveLength(2),
    );

    first.destroy();

    await vi.waitFor(() => expect(cancelSpy).toHaveBeenCalledTimes(1));
    expect(first.destroyed).toBe(true);
    expect(second.destroyed).toBe(false);
    expect(second.connecting).toBe(true);
  });

  it("keeps pg's connection-timeout error and cancels the DNS query", async () => {
    const dns = await fakeDns();
    dns.answers.set("slow.test", "silent");
    const server = await silentServer({ host: "127.0.0.1" });
    const cancelSpy = vi.spyOn(Resolver.prototype, "cancel");
    const errorFor = async (config: ConstructorParameters<typeof Client>[0]) => {
      const client = new Client(config);
      client.on("error", () => undefined);
      return client.connect().then(
        () => "connected",
        (error: Error) => error.message,
      );
    };

    // The same timeout with pg's own socket (no DNS involved) for comparison.
    const withDefaultSocket = await errorFor(clientConfig("127.0.0.1", server.port, 300));
    const startedAt = Date.now();
    const withDnsPending = await errorFor({
      ...clientConfig("slow.test", 5432, 300),
      stream: trackedSocketFactory({ servers: [dns.server], timeoutMs: 10_000 }),
    });

    expect(withDnsPending).toBe(withDefaultSocket);
    expect(Date.now() - startedAt).toBeLessThan(1_000);
    await vi.waitFor(() => expect(cancelSpy).toHaveBeenCalled(), { timeout: 500, interval: 10 });
  });

  it("asks DNS again for every connection and follows a changed address", async () => {
    const dns = await fakeDns();
    const first = await silentServer({ host: "127.0.0.2" });
    const second = await silentServer({ host: "127.0.0.3", port: first.port });
    const factory = createPostgresSocketFactory({ servers: [dns.server] });

    dns.answers.set("db.test", "127.0.0.2");
    const before = track(factory());
    await connectSocket(before, first.port, "db.test");

    dns.answers.set("db.test", "127.0.0.3");
    const after = track(factory());
    await connectSocket(after, first.port, "db.test");

    expect(before.remoteAddress).toBe("127.0.0.2");
    expect(after.remoteAddress).toBe("127.0.0.3");
    expect(second.sockets).toHaveLength(1);
    expect(dns.queries.filter((query) => query === "db.test A")).toHaveLength(2);
  });
});

describe("CancellableDnsSocket lookup log lines", () => {
  const startedLine = /^PostgreSQL DNS lookup started \(connection (\d+)\)\.$/;
  const cancelledLine =
    /^PostgreSQL DNS lookup cancelled \(connection (\d+)\): the connection closed before it finished\.$/;

  function fakeLog() {
    const lines: string[] = [];
    return { lines, log: { info: (line: string) => void lines.push(line) } };
  }

  it("logs the start, and no cancellation when the lookup finished", async () => {
    const dns = await fakeDns();
    const server = await silentServer({ host: "127.0.0.2" });
    dns.answers.set("db.test", "127.0.0.2");
    const { lines, log } = fakeLog();
    const socket = track(new CancellableDnsSocket({ servers: [dns.server], log }));
    const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));

    await connectSocket(socket, server.port, "db.test");
    socket.destroy();
    await closed;

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(startedLine);
  });

  it("logs the cancellation with the same connection number when closed mid-lookup", async () => {
    const dns = await fakeDns();
    dns.answers.set("slow.test", "silent");
    const { lines, log } = fakeLog();
    const socket = track(
      new CancellableDnsSocket({ servers: [dns.server], timeoutMs: 10_000, log }),
    );
    const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
    socket.on("error", () => undefined);
    socket.connect(5432, "slow.test");
    await vi.waitFor(() => expect(dns.queries).toContain("slow.test A"));

    socket.destroy();
    await closed;

    expect(lines).toHaveLength(2);
    const started = startedLine.exec(lines[0] ?? "");
    const cancelled = cancelledLine.exec(lines[1] ?? "");
    expect(started).not.toBeNull();
    expect(cancelled).not.toBeNull();
    expect(cancelled?.[1]).toBe(started?.[1]);
  });

  it("logs nothing for an IP address, which needs no lookup", async () => {
    const server = await silentServer({ host: "127.0.0.1" });
    const { lines, log } = fakeLog();
    const socket = track(new CancellableDnsSocket({ log }));

    await connectSocket(socket, server.port, "127.0.0.1");

    expect(lines).toEqual([]);
  });

  it("does not log a cancellation after a lookup that failed", async () => {
    const dns = await fakeDns();
    const { lines, log } = fakeLog();
    const socket = track(new CancellableDnsSocket({ servers: [dns.server], log }));
    const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));

    await expect(connectSocket(socket, 5432, "missing.test")).rejects.toMatchObject({
      code: "ENOTFOUND",
    });
    await closed;

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(startedLine);
  });

  it("gives every connection its own number", async () => {
    const dns = await fakeDns();
    dns.answers.set("db.test", "127.0.0.2");
    const server = await silentServer({ host: "127.0.0.2" });
    const { lines, log } = fakeLog();
    const factory = createPostgresSocketFactory({ servers: [dns.server], log });

    await connectSocket(track(factory()), server.port, "db.test");
    await connectSocket(track(factory()), server.port, "db.test");

    const numbers = lines.map((line) => startedLine.exec(line)?.[1]);
    expect(numbers).toHaveLength(2);
    expect(new Set(numbers).size).toBe(2);
  });

  it("logs start and cancellation when pg's connection timeout ends a pending lookup", async () => {
    const dns = await fakeDns();
    dns.answers.set("slow.test", "silent");
    const { lines, log } = fakeLog();
    const client = new Client({
      ...clientConfig("slow.test", 5432, 300),
      stream: trackedSocketFactory({ servers: [dns.server], timeoutMs: 10_000, log }),
    });
    client.on("error", () => undefined);

    await expect(client.connect()).rejects.toThrow("timeout");

    await vi.waitFor(() => expect(lines).toHaveLength(2), { timeout: 500, interval: 10 });
    expect(lines[0]).toMatch(startedLine);
    expect(lines[1]).toMatch(cancelledLine);
    // Neither line names the host.
    expect(lines.join("\n")).not.toContain("slow.test");
  });
});

describe("PostgreSQL DNS timeout (3 s) versus connection timeout (2 s), actual values", () => {
  it("uses a DNS timeout longer than the connection timeout", () => {
    expect(POSTGRES_CONNECT_TIMEOUT_MS).toBe(2_000);
    expect(POSTGRES_DNS_TIMEOUT_MS).toBe(3_000);
  });

  it("pg's 2 s connection timeout closes the socket and cancels the pending lookup before the 3 s DNS timeout", async () => {
    const dns = await fakeDns();
    dns.answers.set("slow.test", "silent");
    const cancelSpy = vi.spyOn(Resolver.prototype, "cancel");
    const lines: Array<{ line: string; at: number }> = [];
    const log = { info: (line: string) => void lines.push({ line, at: Date.now() }) };
    // The factory's default DNS timeout (POSTGRES_DNS_TIMEOUT_MS) and the
    // API's connection timeout; only the DNS server is replaced.
    const client = new Client({
      ...clientConfig("slow.test", 5432, POSTGRES_CONNECT_TIMEOUT_MS),
      stream: trackedSocketFactory({ servers: [dns.server], log }),
    });
    client.on("error", () => undefined);
    const startedAt = Date.now();

    const error = await client.connect().then(
      () => undefined,
      (failure: NodeJS.ErrnoException) => failure,
    );
    const failedAfterMs = Date.now() - startedAt;
    await vi.waitFor(() => expect(lines).toHaveLength(2), { timeout: 500, interval: 10 });

    // pg's own connection-timeout error, not a DNS timeout (ETIMEOUT).
    expect(error?.message).toBe("timeout expired");
    expect(error?.code).toBeUndefined();
    expect(failedAfterMs).toBeGreaterThanOrEqual(POSTGRES_CONNECT_TIMEOUT_MS - 50);
    expect(failedAfterMs).toBeLessThan(POSTGRES_DNS_TIMEOUT_MS - 500);

    const [started, cancelled] = lines;
    const startedNumber = /started \(connection (\d+)\)/.exec(started?.line ?? "")?.[1];
    const cancelledNumber = /cancelled \(connection (\d+)\)/.exec(cancelled?.line ?? "")?.[1];
    expect(startedNumber).toBeDefined();
    expect(cancelledNumber).toBe(startedNumber);
    // Cancelled when the connection timeout closed the socket, well before
    // the resolver's own timeout would have ended the query.
    const cancelledAfterMs = (cancelled?.at ?? 0) - startedAt;
    expect(cancelledAfterMs).toBeGreaterThanOrEqual(POSTGRES_CONNECT_TIMEOUT_MS - 50);
    expect(cancelledAfterMs).toBeLessThan(POSTGRES_DNS_TIMEOUT_MS - 500);
    expect(cancelSpy).toHaveBeenCalled();
    expect(pendingSystemDnsLookups()).toEqual([]);
  }, 10_000);

  it("without pg, the factory's resolver gives up on its own after about 3 s, not 2 s", async () => {
    const dns = await fakeDns();
    dns.answers.set("slow.test", "silent");
    const socket = trackedSocketFactory({ servers: [dns.server] })();
    const startedAt = Date.now();

    const error = await new Promise<NodeJS.ErrnoException>((resolve) => {
      socket.once("error", resolve);
      socket.connect(5432, "slow.test");
    });
    const failedAfterMs = Date.now() - startedAt;

    expect(error.code).toBe("ETIMEOUT");
    expect(failedAfterMs).toBeGreaterThan(POSTGRES_CONNECT_TIMEOUT_MS + 500);
    expect(failedAfterMs).toBeLessThan(POSTGRES_DNS_TIMEOUT_MS + 1_500);
  }, 10_000);
});

describe("a pg pool using CancellableDnsSocket", () => {
  it("opens simultaneous connections, each resolving the name itself", async () => {
    const dns = await fakeDns();
    const server = await silentServer({ host: "127.0.0.2" });
    dns.answers.set("db.test", "127.0.0.2");
    const pool = new Pool({
      ...clientConfig("db.test", server.port, 500),
      max: 3,
      stream: trackedSocketFactory({ servers: [dns.server] }),
    });
    pool.on("error", () => undefined);
    const queries = [1, 2, 3].map(() => pool.query("SELECT 1").catch(() => undefined));

    await vi.waitFor(() => expect(server.sockets).toHaveLength(3));
    expect(dns.queries.filter((query) => query === "db.test A")).toHaveLength(3);

    await Promise.all(queries);
    await pool.end();
  });

  it("ends within the connection timeout while a DNS lookup is pending", async () => {
    const dns = await fakeDns();
    dns.answers.set("slow.test", "silent");
    const cancelSpy = vi.spyOn(Resolver.prototype, "cancel");
    // DNS timeout 10 s: only the connection timeout and cancellation end it.
    const pool = new Pool({
      ...clientConfig("slow.test", 5432, 300),
      stream: trackedSocketFactory({ servers: [dns.server], timeoutMs: 10_000 }),
    });
    pool.on("error", () => undefined);
    const query = pool.query("SELECT 1").catch((error: Error) => error.message);
    await vi.waitFor(() => expect(dns.queries).toContain("slow.test A"));
    const startedAt = Date.now();

    await pool.end();

    expect(Date.now() - startedAt).toBeLessThan(1_000);
    // pg-pool's own message for a connection that timed out.
    expect(await query).toBe("Connection terminated due to connection timeout");
    expect(cancelSpy).toHaveBeenCalled();
    expect(pendingSystemDnsLookups()).toEqual([]);
  });
});

describe("process exit with a pending PostgreSQL DNS lookup", () => {
  // Each child ends a pool whose only connection waits for a DNS server that
  // never answers (DNS timeout 10 s, pg connection timeout 300 ms).
  const childScript = (dnsServer: string, ending: string, prelude = "") => `
    import pg from "pg";
    ${prelude}
    import { createPostgresSocketFactory } from ${JSON.stringify(socketModulePath)};
    const pool = new pg.Pool({
      host: "slow.test", port: 5432, user: "u", password: "p", database: "d",
      connectionTimeoutMillis: 300,
      stream: createPostgresSocketFactory({ servers: [${JSON.stringify(dnsServer)}], timeoutMs: 10000 }),
    });
    pool.on("error", () => {});
    pool.query("SELECT 1").catch(() => {});
    mark();
    await pool.end();
    ${ending}
  `;

  it("exits with process.exit(0) right after pool.end()", async () => {
    const dns = await fakeDns();
    dns.answers.set("slow.test", "silent");

    const { exitCode, msAfterMark } = await runChild(childScript(dns.server, "process.exit(0);"));

    expect(exitCode).toBe(0);
    expect(dns.queries).toContain("slow.test A");
    // About 300 ms; a lookup that is not cancelled would last 10 s.
    expect(msAfterMark).toBeLessThan(1_500);
  });

  it("ends on its own after pool.end(), without process.exit()", async () => {
    const dns = await fakeDns();
    dns.answers.set("slow.test", "silent");

    const { exitCode, msAfterMark } = await runChild(childScript(dns.server, ""));

    expect(exitCode).toBe(0);
    expect(dns.queries).toContain("slow.test A");
    expect(msAfterMark).toBeLessThan(1_500);
  });

  it("control: without cancellation the pending query keeps the process alive", async () => {
    const dns = await fakeDns();
    dns.answers.set("slow.test", "silent");
    // Disables cancellation in this child only, and shortens the DNS timeout
    // to 3 s, to show that cancelling is what lets the process end above.
    const prelude = `
      import { Resolver } from "node:dns";
      Resolver.prototype.cancel = () => {};
    `;
    const script = childScript(dns.server, "", prelude).replace(
      "timeoutMs: 10000",
      "timeoutMs: 3000",
    );

    const { exitCode, msAfterMark } = await runChild(script);

    expect(exitCode).toBe(0);
    expect(dns.queries).toContain("slow.test A");
    expect(msAfterMark).toBeGreaterThanOrEqual(2_500);
  });
});
