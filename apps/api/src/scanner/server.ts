// DevMirror scanner: turns untrusted repository archives into a list of file
// facts. It runs in its own container without network, secrets, database or
// Redis (compose.yaml), and is reached only through a Unix socket shared with
// the worker. This process never looks at the archive: it passes the bytes to
// a fresh child process per scan (child.ts) and kills it at its deadline.
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { type Server, type Socket, createServer } from "node:net";
import { extname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SCANNER_SOCKET_PATH, encodeMessage } from "./protocol.js";

/** The hard limit for one child; the worker's own deadline is shorter. */
export const CHILD_DEADLINE_MS = 5 * 60 * 1_000;
/** A connection that has sent nothing by then is closed. */
export const IDLE_CONNECTION_MS = 10_000;
/**
 * How long a new scan waits for the previous child to be gone. When a worker
 * leaves after its upload, only the child's next line shows it: at most one
 * file (2 s of parsing) and a new parser later.
 */
export const SLOT_WAIT_MS = 5_000;
/** V8 heap of one child, besides its parser (parsing.ts); the container has 768 MB for everything. */
const CHILD_HEAP_MB = 320;

const scanChildPath = fileURLToPath(
  new URL("./child" + extname(fileURLToPath(import.meta.url)), import.meta.url),
);

export interface ScannerServerOptions {
  deadlineMs?: number;
  idleMs?: number;
  slotWaitMs?: number;
  /** Tests only: another child program, and the flags that load TypeScript. */
  childPath?: string;
  execArgv?: readonly string[];
}

export function createScannerServer({
  deadlineMs = CHILD_DEADLINE_MS,
  idleMs = IDLE_CONNECTION_MS,
  slotWaitMs = SLOT_WAIT_MS,
  childPath = scanChildPath,
  execArgv = process.execArgv,
}: ScannerServerOptions = {}): { server: Server; close: () => Promise<void> } {
  // One scan at a time: the running child and a promise for its end.
  let active: { kill: () => void; ended: Promise<void> } | undefined;
  const sockets = new Set<Socket>();

  function runChild(socket: Socket, firstBytes: Buffer): void {
    // The loader flags (tsx in development) are inherited; the environment is not.
    const child = spawn(
      process.execPath,
      [`--max-old-space-size=${CHILD_HEAP_MB}`, ...execArgv, childPath],
      {
        env: { NODE_ENV: process.env.NODE_ENV ?? "production" },
        stdio: ["pipe", "pipe", "ignore"],
        // Its own process group, so that its parser process ends with it: a
        // parser stuck in a file would notice nothing.
        detached: true,
      },
    );
    const kill = () => {
      try {
        // Without a pid the child never started.
        if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
      } catch {
        // The group is already gone.
      }
    };
    const deadline = setTimeout(kill, deadlineMs);
    let release = () => {};
    const mine = { kill, ended: new Promise<void>((resolve) => (release = resolve)) };
    active = mine;

    // May run twice (a failed start can report "error" and then "close"), so
    // it frees the slot only while the slot is still this child's.
    const finish = () => {
      clearTimeout(deadline);

      if (active === mine) {
        active = undefined;
      }

      release();
      socket.end();
    };
    child.once("exit", kill);
    child.once("close", finish);
    child.on("error", () => {
      // The process never started: do not wait for a "close" event.
      if (child.pid === undefined) {
        finish();
      }
    });
    // Broken pipes are expected when either side stops early.
    child.stdin.on("error", () => undefined);
    child.stdout.on("error", () => undefined);
    // The worker went away: nobody needs the result. "close" comes only once
    // stdout has ended, so output nobody will read must be thrown away, or an
    // already finished child would hold the slot for ever.
    socket.on("close", () => {
      kill();
      child.stdout.destroy();
    });
    child.stdin.write(firstBytes);
    socket.pipe(child.stdin);
    child.stdout.pipe(socket, { end: false });
  }

  const server = createServer({ allowHalfOpen: true }, (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
    socket.setTimeout(idleMs, () => socket.destroy());
    // A connection takes the single slot only once it sends something, so the
    // health check (connect, then close) never disturbs a scan.
    socket.once("end", () => {
      if (socket.bytesRead === 0) {
        socket.end();
      }
    });
    socket.once("data", (firstBytes: Buffer) => {
      socket.pause();
      socket.setTimeout(0);

      takeSlot(socket, firstBytes).catch(() => {
        // Starting a process can fail at once, for example without memory.
        // Exiting is safe: Docker restarts the scanner with a free slot.
        console.error("DevMirror scanner could not start a scan; exiting.");
        process.exit(1);
      });
    });
  });

  /** The previous worker may be done while its child is still exiting: wait briefly. */
  async function takeSlot(socket: Socket, firstBytes: Buffer): Promise<void> {
    if (active) {
      const waited = new Promise<void>((resolve) => setTimeout(resolve, slotWaitMs));
      await Promise.race([active.ended, waited]);
    }

    if (socket.destroyed) {
      return;
    }

    if (active) {
      socket.end(encodeMessage({ t: "error", code: "SCANNER_BUSY" }));
      socket.resume();
      return;
    }

    runChild(socket, firstBytes);
  }

  return {
    server,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        active?.kill();
        for (const socket of sockets) socket.destroy();
      }),
  };
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { server, close } = createScannerServer();

  // A socket file left by a killed scanner would make listen() fail.
  rmSync(SCANNER_SOCKET_PATH, { force: true });
  server.on("error", (error: NodeJS.ErrnoException) => {
    console.error(`DevMirror scanner could not listen (${error.code ?? "unknown error"}).`);
    process.exit(1);
  });
  server.listen(SCANNER_SOCKET_PATH, () => console.info("DevMirror scanner started."));

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => void close().then(() => process.exit(0)));
  }
}
