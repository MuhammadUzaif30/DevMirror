import type { FlowFacts } from "../src/scanner/facts.js";
import type { ScannedFile } from "../src/scanner/scan.js";

/** Every file that the facts name, long enough for their lines. */
export function linesOf(facts: FlowFacts): Map<string, number> {
  const lines = new Map<string, number>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      const [path, , end] = value as unknown[];
      if (value.length === 3 && typeof path === "string" && typeof end === "number") {
        lines.set(path, Math.max(lines.get(path) ?? 1, end));
      } else {
        for (const one of value) visit(one);
      }
    } else if (typeof value === "object" && value !== null) {
      for (const one of Object.values(value)) visit(one);
    }
  };
  visit(facts);
  for (const { path } of facts.roles) if (!lines.has(path)) lines.set(path, 1);
  for (const { from, to } of facts.uses) {
    for (const [path] of [from, to]) if (!lines.has(path)) lines.set(path, 1);
  }
  return lines;
}

/** The functions of a file that the facts name. */
function namesIn(facts: FlowFacts, path: string): string[] {
  const steps = [...facts.routes, ...facts.flows.flatMap(({ starts }) => starts)].flatMap((one) =>
    one.steps.filter(({ place }) => place?.[0] === path).map(({ name }) => name),
  );
  return [...new Set(steps)].filter((name) => /^\w+$/.test(name));
}

/** The same files as a scan finds them. */
export const filesOf = (facts: FlowFacts): ScannedFile[] =>
  [...linesOf(facts)].map(([path, lines]) => ({
    path,
    lines,
    size: lines * 10,
    language: "typescript",
    sha256: "a".repeat(64),
    generated: false,
    parse: "parsed",
    symbols: namesIn(facts, path).map((name) => ({
      kind: "function",
      name,
      qualifiedName: name,
      startLine: 1,
      endLine: 1,
      parent: null,
      exported: true,
    })),
  }));
