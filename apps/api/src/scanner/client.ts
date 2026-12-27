import { connect } from "node:net";
import { ScanError } from "./errors.js";
import type { FlowFacts } from "./facts.js";
import { ResultCollector, SCANNER_SOCKET_PATH, encodeRequest } from "./protocol.js";
import type { Links } from "./relations.js";
import type { ScanRequest, ScannedFile, ScanSummary } from "./scan.js";
import type { ParseSummary } from "./symbols.js";

export interface ScanResult {
  files: ScannedFile[];
  summary: ScanSummary;
  parse: ParseSummary;
  /** How the files belong together; every position in it was checked. */
  links: Links;
  /** Pages, requests and routes, every one of them checked. */
  facts: FlowFacts;
}

export interface ScannerClientOptions extends ScanRequest {
  /** The compressed archive. Read only as fast as the scanner accepts it. */
  source: AsyncIterable<Uint8Array>;
  /** The worker's own time limit for the whole scan. */
  timeoutMs: number;
  signal?: AbortSignal;
  socketPath?: string;
}

/**
 * Runs one scan through the scanner container. The worker decides when it is
 * over: at the first valid final line, the first unacceptable byte, its own
 * timeout or an abort, whatever the scanner does. The connection is destroyed
 * in every case, which also ends the scanner's child process.
 *
 * Rejects with ScanError; with the signal's reason after an abort; or with
 * the source's own error if reading the archive failed.
 */
export async function scanWithScanner({
  source,
  commitSha,
  limits,
  timeoutMs,
  signal,
  socketPath = SCANNER_SOCKET_PATH,
}: ScannerClientOptions): Promise<ScanResult> {
  signal?.throwIfAborted();

  const iterator = source[Symbol.asyncIterator]();
  const socket = connect(socketPath);
  const collector = new ResultCollector(limits);
  let uploaded = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;

  const stopped = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new ScanError("SCANNER_FAILED", "no answer in time")),
      timeoutMs,
    );
    onAbort = () => reject(signal?.reason);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
  const answer = new Promise<ScanResult>((resolve, reject) => {
    socket.on("data", (chunk: Buffer) => {
      try {
        collector.write(chunk);

        if (collector.result) {
          // Nothing can be known about an archive before its last byte.
          if (!uploaded) {
            throw new ScanError("SCANNER_FAILED", "answered before the end");
          }

          resolve(collector.result);
        }
      } catch (error) {
        reject(error);
      }
    });
    socket.on("error", () => reject(new ScanError("SCANNER_FAILED", "connection")));
    socket.on("close", () => reject(new ScanError("SCANNER_FAILED", "no final answer")));
    socket.on("end", () => reject(new ScanError("SCANNER_FAILED", "no final answer")));
  });

  // Settles only by failing: a finished upload just waits for the answer.
  const upload = new Promise<never>((_resolve, reject) => {
    void (async () => {
      let sent = 0;
      socket.write(encodeRequest({ commitSha, limits }));

      for (let next = await iterator.next(); !next.done; next = await iterator.next()) {
        if (socket.destroyed) {
          return;
        }

        sent += next.value.byteLength;

        // The same cap the scanner applies, enforced here as well.
        if (sent > limits.maxArchiveBytes) {
          throw new ScanError("ARCHIVE_TOO_LARGE");
        }

        if (!socket.write(next.value)) {
          await new Promise<void>((resolve) => {
            const done = () => {
              socket.off("drain", done);
              socket.off("close", done);
              resolve();
            };
            socket.once("drain", done);
            socket.once("close", done);
          });
        }
      }

      uploaded = true;
      socket.end();
    })().catch(reject);
  });

  try {
    return await Promise.race([stopped, answer, upload]);
  } finally {
    clearTimeout(timer);

    if (onAbort) {
      signal?.removeEventListener("abort", onAbort);
    }

    socket.destroy();
    // Stops the download if the scan ended before the archive did.
    void iterator.return?.()?.catch(() => undefined);
    // The losers of the race must not surface as unhandled rejections.
    void answer.catch(() => undefined);
    void upload.catch(() => undefined);
    void stopped.catch(() => undefined);
  }
}
