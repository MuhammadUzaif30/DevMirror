import { connect } from "node:net";
import {
  MAX_ANSWER_LINE_BYTES,
  SOURCE_SOCKET_PATH,
  type SourceRequest,
  type SourceResult,
  encodeSourceRequest,
  parseSourceAnswer,
} from "./protocol.js";

/** Longer than the worker's own limit for GitHub, so that its answer still arrives. */
export const SOURCE_ANSWER_TIMEOUT_MS = 13_000;

const OFFLINE: SourceResult = { kind: "error", code: "SOURCE_OFFLINE" };

/**
 * The API's end: asks the worker for one file. Never rejects. No worker, no
 * answer in time, or one that is not exactly what the worker sends: OFFLINE.
 */
export function requestSource(
  request: SourceRequest,
  signal: AbortSignal,
  {
    socketPath = SOURCE_SOCKET_PATH,
    timeoutMs = SOURCE_ANSWER_TIMEOUT_MS,
  }: { socketPath?: string; timeoutMs?: number } = {},
): Promise<SourceResult> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(OFFLINE);
      return;
    }

    const socket = connect(socketPath);
    const chunks: Buffer[] = [];
    let length = 0;
    let head: { lineLength: number; size: number; matches: boolean } | undefined;

    const finish = (result: SourceResult) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      socket.destroy();
      resolve(result);
    };
    const stop = () => finish(OFFLINE);
    const timer = setTimeout(stop, timeoutMs);
    signal.addEventListener("abort", stop, { once: true });
    socket.on("error", stop);
    socket.on("connect", () => socket.write(encodeSourceRequest(request)));

    socket.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      length += chunk.length;

      if (!head) {
        const start = Buffer.concat(chunks);
        const end = start.indexOf("\n");

        if (end < 0 || end > MAX_ANSWER_LINE_BYTES) {
          if (length > MAX_ANSWER_LINE_BYTES) stop();
          return;
        }

        const answer = parseSourceAnswer(start.toString("utf8", 0, end));

        if (!answer || ("kind" in answer && length > end + 1)) {
          stop();
          return;
        }

        if ("kind" in answer) {
          finish(answer);
          return;
        }

        head = { lineLength: end + 1, ...answer };
      }

      if (length > head.lineLength + head.size) {
        stop();
      }
    });

    // The worker ends the connection after the last byte.
    socket.on("end", () => {
      if (head && length === head.lineLength + head.size) {
        const bytes = Buffer.concat(chunks).subarray(head.lineLength);
        finish({ kind: "ok", bytes, matches: head.matches });
      } else {
        stop();
      }
    });
    socket.on("close", stop);
  });
}
