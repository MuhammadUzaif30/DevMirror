import { extname } from "node:path";
import { fileURLToPath } from "node:url";
import type { CodeStore } from "./codestore.js";
import { FactCollector, MAX_ALL_FACT_BYTES, unfinishedFacts } from "./factcheck.js";
import type { FlowFacts } from "./facts.js";
import { HelperProcess, inheritedFlags } from "./parsing.js";

/** V8 heap of the tracer process. The parser process has ended when it starts. */
export const TRACER_HEAP_MB = 288;
/** How long the tracer may still write down what it found after its time. */
const GRACE_MS = 5_000;
/** When the tracer is stopped at the latest, counted from the start of the scan process. */
const LATEST_TRACE_MS = 190_000;

const tracerPath = fileURLToPath(
  new URL("./tracer" + extname(fileURLToPath(import.meta.url)), import.meta.url),
);

export interface TraceOptions {
  /** Time for tracing in ms. */
  maxMs: number;
  /** Since this process started. */
  now?: number;
  heapMb?: number;
  /** Tests only: another program, and the flags that load TypeScript. */
  path?: string;
  execArgv?: readonly string[];
}

/** The first line for the tracer: what follows it, and how long each part is. */
export interface TraceHeader {
  lines: [path: string, lines: number][];
  sources: string[];
  code: [path: string, bytes: number][];
  configs: [path: string, bytes: number][];
  manifests: [path: string, bytes: number][];
  isCut: boolean;
  isUnread: boolean;
  maxMs: number;
  /** How much memory the tracer has. */
  heapMb: number;
}

const sizes = (files: ReadonlyMap<string, Buffer>): [string, number][] =>
  [...files].map(([path, bytes]) => [path, bytes.length]);

/**
 * Follows the code in a process of its own, which is killed if it takes too long
 * or too much memory. Never rejects and never fails a scan: whatever happens,
 * there are facts, if only that there are none. What the process says is checked
 * here, and once more by the worker.
 */
export async function traceCode(
  store: CodeStore,
  {
    maxMs,
    now = performance.now(),
    heapMb = TRACER_HEAP_MB,
    path = tracerPath,
    execArgv = inheritedFlags(),
  }: TraceOptions,
): Promise<FlowFacts> {
  const leftMs = Math.min(maxMs, LATEST_TRACE_MS - GRACE_MS - now);
  let tracer: HelperProcess;

  try {
    tracer = new HelperProcess(path, heapMb, execArgv, MAX_ALL_FACT_BYTES + 1_000_000);
  } catch {
    return unfinishedFacts();
  }

  const header: TraceHeader = {
    lines: [...store.lines],
    sources: store.sources,
    code: sizes(store.code),
    configs: sizes(store.configs),
    manifests: sizes(store.manifests),
    isCut: store.isCut,
    isUnread: store.isUnread,
    maxMs: Math.max(leftMs, 1),
    heapMb,
  };
  tracer.send(header, [
    ...store.code.values(),
    ...store.configs.values(),
    ...store.manifests.values(),
  ]);
  store.code.clear();
  const answer = await tracer.read(Math.max(leftMs, 1) + GRACE_MS);
  tracer.end("invalid");
  return (typeof answer === "object" && readFacts(answer.line, store.lines)) || unfinishedFacts();
}

function readFacts(line: string, lines: ReadonlyMap<string, number>): FlowFacts | undefined {
  const facts = new FactCollector(lines);

  try {
    const parts = JSON.parse(line) as unknown;
    return Array.isArray(parts) &&
      parts.every((part) => Array.isArray(part) && facts.add(part[0], part[1]))
      ? facts.finish()
      : undefined;
  } catch {
    return undefined;
  }
}
