import type { GraphEdge } from "@devmirror/shared";
import { isCode } from "./scene";

/** Files that a change to one file can reach: those that import it, those that import them. */
export interface Reach {
  /** By path: how many imports away. The file itself has 0. */
  steps: ReadonlyMap<string, number>;
  /** Files that were not looked at may be reached as well. */
  isAtLeast: boolean;
  /** All files that DevMirror looks into, if they are known. */
  codeFiles: number | undefined;
}

export function reachOf(
  paths: readonly string[],
  edges: readonly Pick<GraphEdge, "source" | "target" | "type">[],
  start: string,
): Map<string, number> {
  const importers = new Map<number, number[]>();

  for (const { source, target, type } of edges) {
    if (type !== "IMPORTS" && type !== "RE_EXPORTS") continue;
    importers.set(target, [...(importers.get(target) ?? []), source]);
  }

  const steps = new Map([[start, 0]]);
  let wave = [paths.indexOf(start)];

  for (let step = 1; wave.length > 0; step += 1) {
    const next: number[] = [];
    for (const file of wave) {
      for (const importer of importers.get(file) ?? []) {
        const path = paths[importer];
        if (path === undefined || steps.has(path)) continue;
        steps.set(path, step);
        next.push(importer);
      }
    }
    wave = next;
  }

  return steps;
}

export const countCode = (paths: readonly string[]) => paths.filter(isCode).length;
