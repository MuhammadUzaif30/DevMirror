// The tracer process: started by tracing.ts once all files are parsed, and
// killed by it when its time is over. Reads the code of the repository in the
// form of code.ts from standard input and answers with one line of facts. It
// holds no secret, opens no connection and never runs what it reads: the code
// is data that an interpreter without any access follows (machine.ts).
import { fitFacts, rowsOf, unfinishedFacts } from "./factcheck.js";
import type { FlowFacts } from "./facts.js";
import { memoryWatch } from "./memory.js";
import { traceProject } from "./trace.js";
import type { TraceHeader } from "./tracing.js";

const started = performance.now();
const chunks: Buffer[] = [];
let bytes = 0;
let wanted: number | undefined;
let header: TraceHeader | undefined;
let start = 0;

/** All of standard input, once it is there. It stays open: the end is not waited for. */
async function readAll(): Promise<Buffer> {
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    chunks.push(chunk);
    bytes += chunk.length;

    if (header === undefined && chunk.includes(10)) {
      const all = Buffer.concat(chunks.splice(0));
      chunks.push(all);
      const newline = all.indexOf(10);
      header = JSON.parse(all.toString("utf8", 0, newline)) as TraceHeader;
      start = newline + 1;
      wanted = start;
      for (const list of [header.code, header.configs, header.manifests]) {
        for (const [, size] of list) wanted += size;
      }
    }

    if (wanted !== undefined && bytes >= wanted) break;
  }

  return Buffer.concat(chunks.splice(0));
}

function trace(all: Buffer, given: TraceHeader): FlowFacts {
  let at = start;
  const take = (list: readonly (readonly [string, number])[]) =>
    new Map(list.map(([path, size]) => [path, all.subarray(at, (at += size))] as const));
  const code = take(given.code);
  const configs = take(given.configs);
  const manifests = take(given.manifests);
  const lines = new Map(given.lines);
  const isFull = memoryWatch(given.heapMb);

  try {
    const facts = traceProject({
      paths: [...lines.keys()],
      configs,
      manifests: new Map([...manifests].map(([path, text]) => [path, text.toString("utf8")])),
      sources: given.sources,
      code: (path) => {
        const text = code.get(path);
        return text ? JSON.parse(text.toString("utf8")) : null;
      },
      isCut: given.isCut || given.isUnread,
      isUnread: given.isUnread,
      // Without memory nothing would be left of what was found.
      isLate: (part = 1) => performance.now() - started > part * given.maxMs || isFull(),
    });
    return fitFacts(facts, lines);
  } catch {
    // Too deep a nesting, or a defect of the tracer: the scan goes on without flows.
    return unfinishedFacts();
  }
}

const all = await readAll();
const facts = header ? trace(all, header) : unfinishedFacts();
const parts = new Map<string, unknown[]>();
for (const { kind, row } of rowsOf(facts)) {
  const rows = parts.get(kind);
  if (rows) rows.push(row);
  else parts.set(kind, [row]);
}
process.stdout.write(JSON.stringify([...parts]) + "\n");
