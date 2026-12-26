import { rmSync } from "node:fs";
import { type Server, type Socket, createServer } from "node:net";
import { MAX_REQUEST_BYTES, encodeSourceAnswer, parseSourceRequest } from "./protocol.js";
import type { SourceReader } from "./service.js";

/** A connection that has not sent its request by then is closed. */
export const SOURCE_IDLE_MS = 5_000;
const MAX_CONNECTIONS = 32;

/**
 * The worker's end of the socket that it shares with the API and nobody else.
 * One request for each connection; anything that is not one is not answered.
 */
export function createSourceServer(
  read: SourceReader,
  { idleMs = SOURCE_IDLE_MS }: { idleMs?: number } = {},
): { server: Server; close: () => Promise<void> } {
  const sockets = new Set<Socket>();

  const server = createServer((socket) => {
    const gone = new AbortController();
    const idle = setTimeout(() => socket.destroy(), idleMs);
    let received = Buffer.alloc(0);
    sockets.add(socket);
    socket.on("error", () => undefined);
    socket.on("close", () => {
      clearTimeout(idle);
      sockets.delete(socket);
      // Stops the request to GitHub: nobody waits for it.
      gone.abort();
    });

    const onData = (chunk: Buffer) => {
      received = Buffer.concat([received, chunk]);
      const end = received.indexOf("\n");

      if (end < 0 && received.length <= MAX_REQUEST_BYTES) {
        return;
      }

      // One line, and nothing after it.
      const request =
        end === received.length - 1 && end <= MAX_REQUEST_BYTES
          ? parseSourceRequest(received.toString("utf8", 0, end))
          : undefined;
      socket.off("data", onData);
      clearTimeout(idle);

      if (!request) {
        socket.destroy();
        return;
      }

      socket.resume();
      void read(request, gone.signal).then((result) => {
        if (!socket.destroyed) {
          socket.end(encodeSourceAnswer(result));
        }
      });
    };
    socket.on("data", onData);
  });
  server.maxConnections = MAX_CONNECTIONS;

  return {
    server,
    /** At once: an open request is not finished. */
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        for (const socket of sockets) socket.destroy();
      }),
  };
}

/**
 * Without the socket the worker still analyzes; only the source viewer says that
 * it is not available. One line in the log tells why.
 */
export function listenForSource(
  server: Server,
  path: string,
  log: Pick<Console, "error"> = console,
): void {
  const failed = (error: NodeJS.ErrnoException) =>
    log.error(
      `DevMirror worker: source files cannot be served (${error.code ?? "unknown error"}).`,
    );
  server.on("error", failed);

  try {
    // Left by a worker that was killed; it would make listen() fail.
    rmSync(path, { force: true });
    server.listen(path);
  } catch (error) {
    failed(error as NodeJS.ErrnoException);
  }
}
