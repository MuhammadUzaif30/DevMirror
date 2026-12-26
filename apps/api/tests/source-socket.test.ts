import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { type Server, type Socket, connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requestSource } from "../src/source/client.js";
import type { SourceResult } from "../src/source/protocol.js";
import { createSourceServer, listenForSource } from "../src/source/server.js";
import type { SourceReader } from "../src/source/service.js";

const REQUEST = {
  userId: "00000000-0000-4000-8000-000000000001",
  runId: "00000000-0000-4000-8000-000000000002",
  fileId: "00000000-0000-4000-8000-000000000003",
};
const OFFLINE = { kind: "error", code: "SOURCE_OFFLINE" };

let folder: string;
let socketPath: string;
let cleanups: (() => Promise<unknown> | void)[];

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "devmirror-source-"));
  socketPath = join(folder, "s.sock");
  cleanups = [];
});

afterEach(async () => {
  for (const cleanup of cleanups) await cleanup();
  rmSync(folder, { recursive: true, force: true });
});

const listening = (server: Server) =>
  new Promise<void>((resolve) => server.once("listening", () => resolve()));

async function startWorker(read: SourceReader, idleMs?: number) {
  const { server, close } = createSourceServer(read, idleMs === undefined ? {} : { idleMs });
  const ready = listening(server);
  listenForSource(server, socketPath);
  await ready;
  cleanups.push(close);
  return close;
}

/** Something else at the worker's place: `behave` gets the raw connection. */
async function startHostile(behave: (socket: Socket) => void): Promise<void> {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => undefined);
    behave(socket);
  });
  server.listen(socketPath);
  await listening(server);
  cleanups.push(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
}

const ask = (signal = new AbortController().signal, timeoutMs = 5_000) =>
  requestSource(REQUEST, signal, { socketPath, timeoutMs });

/** Sends raw text; resolves with all that comes back until the end. */
const raw = (text: string | Buffer) =>
  new Promise<string>((resolve) => {
    let answer = "";
    const socket = connect(socketPath, () => socket.write(text));
    socket.on("data", (chunk) => (answer += chunk.toString()));
    socket.on("error", () => undefined);
    socket.on("close", () => resolve(answer));
  });

describe("the source socket", () => {
  it.each<SourceResult>([
    { kind: "ok", bytes: Buffer.from("line\n{}\nü\u0000\n"), matches: true },
    { kind: "ok", bytes: Buffer.alloc(0), matches: false },
    { kind: "ok", bytes: Buffer.alloc(1_000_000, "é"), matches: true },
    { kind: "error", code: "NOT_FOUND" },
    { kind: "error", code: "SOURCE_LIMIT_REACHED", retryAfterMs: 5_000 },
  ])("carries three IDs to the worker, and its answer back", async (result) => {
    const read = vi.fn(async () => result);
    await startWorker(read);
    expect(await ask()).toEqual(result);
    expect(read).toHaveBeenCalledWith(REQUEST, expect.any(AbortSignal));
  });

  it("answers nothing that is not exactly one request", async () => {
    const read = vi.fn(async (): Promise<SourceResult> => ({ kind: "error", code: "NOT_FOUND" }));
    await startWorker(read);
    const good = JSON.stringify(REQUEST);

    for (const text of [
      "\n",
      "{}\n",
      "null\n",
      "[]\n",
      `${good.slice(0, -1)},"path":"a.ts"}\n`,
      `${good.replace(REQUEST.fileId, "a.ts")}\n`,
      `${good.replace(REQUEST.userId, "' OR true --")}\n`,
      `${good}\n${good}\n`,
      `${good}\nx`,
      "a".repeat(300),
      `${good}${" ".repeat(300)}\n`,
    ]) {
      expect(await raw(text), text).toBe("");
    }
    expect(read).not.toHaveBeenCalled();
    // Control: the same way, with the request itself.
    expect(await raw(`${good}\n`)).toBe('{"code":"NOT_FOUND","retryAfterMs":null}\n');
  });

  it("closes a connection that says nothing", async () => {
    await startWorker(async () => ({ kind: "error", code: "NOT_FOUND" }), 30);
    expect(await raw("{")).toBe("");
  });

  it("tells the worker when nobody waits any more", async () => {
    let signal: AbortSignal | undefined;
    await startWorker((_request, given) => {
      signal = given;
      return new Promise(() => undefined);
    });
    const gone = new AbortController();
    const answer = ask(gone.signal);
    await vi.waitFor(() => expect(signal).toBeDefined());
    expect(signal?.aborted).toBe(false);
    gone.abort();
    expect(await answer).toEqual(OFFLINE);
    await vi.waitFor(() => expect(signal?.aborted).toBe(true));
    expect(await ask(AbortSignal.abort())).toEqual(OFFLINE);
  });

  it("no worker, a worker that stops, and one that never answers: offline", async () => {
    expect(await ask()).toEqual(OFFLINE);
    const read = vi.fn((): Promise<SourceResult> => new Promise(() => undefined));
    const close = await startWorker(read);
    expect(await ask(undefined, 30)).toEqual(OFFLINE);
    const answer = ask();
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    await close();
    expect(await answer).toEqual(OFFLINE);
  });

  it.each<[string, string | Buffer]>([
    ["nothing", ""],
    ["no line", "a".repeat(400)],
    ["an unknown code", '{"code":"<b>","retryAfterMs":null}\n'],
    ["more after an error", '{"code":"NOT_FOUND","retryAfterMs":null}\nx'],
    ["other fields", '{"size":1,"matches":true,"path":"x"}\nx'],
    [
      "more than a file may have",
      Buffer.concat([
        Buffer.from('{"size":1000001,"matches":true}\n'),
        Buffer.alloc(1_000_001, "a"),
      ]),
    ],
    ["a negative size", '{"size":-1,"matches":true}\n'],
    ["fewer bytes than announced", '{"size":3,"matches":true}\nab'],
    ["more bytes than announced", '{"size":1,"matches":true}\nab'],
  ])("the API does not accept %s", async (_what, answer) => {
    await startHostile((socket) => {
      socket.resume();
      socket.end(answer);
    });
    expect(await ask()).toEqual(OFFLINE);
  });

  it("the API stops reading an answer without an end", async () => {
    let sent = 0;
    await startHostile((socket) => {
      const more = () => {
        while (!socket.destroyed && socket.write(Buffer.alloc(65_536, "a"))) sent += 65_536;
      };
      socket.write('{"size":10,"matches":true}\n');
      socket.on("drain", more);
      more();
    });
    expect(await ask()).toEqual(OFFLINE);
    expect(sent).toBeLessThan(10_000_000);
  });

  it("takes the place of a socket file that was left behind", async () => {
    writeFileSync(socketPath, "");
    await startWorker(async () => ({ kind: "error", code: "NOT_FOUND" }));
    expect(await ask()).toEqual({ kind: "error", code: "NOT_FOUND" });
  });

  it("without its folder the worker only says so", async () => {
    const log = vi.fn();
    const { server, close } = createSourceServer(async () => ({
      kind: "error",
      code: "NOT_FOUND",
    }));
    listenForSource(server, join(folder, "missing", "s.sock"), { error: log });
    await vi.waitFor(() =>
      expect(log.mock.calls).toEqual([
        [expect.stringMatching(/^DevMirror worker: source files cannot be served \(E[A-Z]+\)\.$/)],
      ]),
    );
    await close();
  });

  it("nor does a folder in the socket's place stop the worker", async () => {
    const log = vi.fn();
    const { server } = createSourceServer(async () => ({ kind: "error", code: "NOT_FOUND" }));
    listenForSource(server, folder, { error: log });
    expect(log).toHaveBeenCalledTimes(1);
  });

  it("leaves out a time to wait that is no time", async () => {
    await startHostile((socket) => {
      socket.resume();
      socket.end(`{"code":"GITHUB_RATE_LIMITED","retryAfterMs":${Number.MAX_SAFE_INTEGER}}\n`);
    });
    expect(await ask()).toEqual({ kind: "error", code: "GITHUB_RATE_LIMITED" });
  });
});
