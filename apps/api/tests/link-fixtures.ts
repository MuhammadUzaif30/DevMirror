// A small repository given as { path: source }, scanned and linked like a real
// one but in this process, and its graph as text for hand-written expectations.
import { gzipSync } from "node:zlib";
import type { ScanResult } from "../src/scanner/client.js";
import { extractFile } from "../src/scanner/extract.js";
import { SCAN_LIMITS, type ScanLimits } from "../src/scanner/limits.js";
import { Linker } from "../src/scanner/link.js";
import { emptyFacts } from "../src/scanner/factcheck.js";
import {
  ResultCollector,
  encodeFacts,
  encodeLinks,
  encodeMessage,
} from "../src/scanner/protocol.js";
import type { Links, RelationFact } from "../src/scanner/relations.js";
import { type ScannedFile, scanArchive } from "../src/scanner/scan.js";
import { parsableExtension } from "../src/scanner/symbols.js";
import { SHA, archive, chunks, file } from "./archive-fixtures.js";

export type Sources = Record<string, string>;

/** The result as the worker accepts it: every line passes its collector. */
export async function linkSources(
  sources: Sources,
  limits: Partial<ScanLimits> = {},
  isLate: () => boolean = () => false,
): Promise<ScanResult> {
  const all = { ...SCAN_LIMITS, ...limits };
  const collector = new ResultCollector(all);
  const send = (line: string) => collector.write(Buffer.from(line));
  const linker = new Linker(all);
  const { summary, parse } = await scanArchive(
    chunks(gzipSync(archive(...Object.entries(sources).map(([path, text]) => file(path, text))))),
    { commitSha: SHA, limits: all },
    {
      parse: async (path, contents, lines) =>
        extractFile(
          parsableExtension(path) as string,
          contents.toString(),
          lines,
          all.maxSymbolsPerFile,
        ),
    },
    (found) => {
      send(encodeMessage({ t: "file", file: found }));
      for (const symbol of found.symbols) send(encodeMessage({ t: "symbol", symbol }));
    },
    linker,
  );
  const links = linker.link(isLate);
  for (const line of encodeLinks(links)) send(line);
  for (const line of encodeFacts(
    emptyFacts({ state: "empty", reasons: [], evidence: [], apps: [] }),
  ))
    send(line);
  send(
    encodeMessage({
      t: "done",
      summary,
      parse,
      links: {
        packages: links.packages.length,
        routes: links.routes.length,
        relations: links.relations.length,
      },
    }),
  );
  return collector.result as ScanResult;
}

const nameOf = (files: readonly ScannedFile[], file: number, symbol: number | null) =>
  (files[file] as ScannedFile).path +
  (symbol === null ? "" : `#${files[file]?.symbols[symbol]?.qualifiedName}`);

const describeRoute = ({ routes }: Links, index: number) => {
  const route = routes[index];
  return route && `${route.method} ${route.complete ? "" : "…"}${route.path}`;
};

/** "TYPE from -> to [method confidence] first-last xcount" */
export function describeRelation({ files, links }: ScanResult, relation: RelationFact): string {
  const { target } = relation;
  const to =
    target.kind === "package"
      ? `<${links.packages[target.index]}>`
      : target.kind === "route"
        ? (describeRoute(links, target.index) as string)
        : nameOf(files, target.index, target.symbol);
  return [
    relation.type,
    nameOf(files, relation.file, relation.symbol),
    "->",
    to,
    `[${relation.method} ${relation.confidence}${relation.group === null ? "" : ` ${relation.group}`}]`,
    ...(relation.typeOnly ? ["type"] : []),
    `${relation.startLine}-${relation.endLine}`,
    ...(relation.count > 1 ? [`x${relation.count}`] : []),
  ].join(" ");
}

/** The whole graph, sorted: every edge has to be expected. */
export async function graph(sources: Sources, limits?: Partial<ScanLimits>) {
  const result = await linkSources(sources, limits);
  return {
    edges: result.links.relations.map((relation) => describeRelation(result, relation)).sort(),
    routes: result.links.routes.map(
      (route, index) =>
        `${route.framework} ${describeRoute(result.links, index)} ${nameOf(result.files, route.file, null)}:${route.startLine}`,
    ),
    counts: Object.fromEntries(
      result.links.outcomes.flatMap((outcome, index) =>
        outcome && (Object.keys(outcome.counts).length > 0 || outcome.status !== "resolved")
          ? [
              [
                result.files[index]?.path,
                outcome.status === "resolved" ? outcome.counts : outcome,
              ] as const,
            ]
          : [],
      ),
    ),
  };
}
