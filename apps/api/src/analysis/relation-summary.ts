import type { AnalysisRelationSummary } from "@devmirror/shared";
import type { Outcome } from "../scanner/references.js";
import {
  CONFIDENCES,
  type Links,
  REFERENCE_STATUSES,
  RELATION_TYPES,
} from "../scanner/relations.js";

const zeros = <K extends string>(keys: readonly K[]) =>
  Object.fromEntries(keys.map((key) => [key, 0])) as Record<K, number>;

/** Known, although nothing of the repository is called: never "unresolved". */
const EXTERNAL_CALLS: ReadonlySet<string> = new Set<Outcome>(["call_builtin"]);

/** The totals of one run. Relations are counted once, calls as often as they are written. */
export function summarizeLinks({
  packages,
  routes,
  relations,
  outcomes,
}: Links): AnalysisRelationSummary {
  const summary: AnalysisRelationSummary = {
    files: zeros(REFERENCE_STATUSES),
    types: Object.fromEntries(
      RELATION_TYPES.map((type) => [type, zeros(CONFIDENCES)]),
    ) as AnalysisRelationSummary["types"],
    packages: packages.length,
    routes: routes.length,
    calls: { resolved: 0, ambiguous: 0, external: 0, unresolved: 0 },
    unresolved: {},
  };
  let lastGroup: number | null = null;

  for (const { type, confidence, target, group, count } of relations) {
    summary.types[type][confidence] += 1;

    // The candidates of one group follow each other and are one and the same call.
    if (type === "CALLS" && (group === null || group !== lastGroup)) {
      summary.calls[
        group !== null ? "ambiguous" : target.kind === "package" ? "external" : "resolved"
      ] += count;
    }

    lastGroup = group;
  }

  for (const outcome of outcomes) {
    if (!outcome) continue;
    summary.files[outcome.status] += 1;

    for (const [reason, times] of Object.entries(outcome.counts)) {
      summary.unresolved[reason] = (summary.unresolved[reason] ?? 0) + times;

      if (reason.startsWith("call_")) {
        summary.calls[EXTERNAL_CALLS.has(reason) ? "external" : "unresolved"] += times;
      }
    }
  }

  return summary;
}
