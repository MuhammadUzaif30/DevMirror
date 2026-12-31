import type { AnalysisRun } from "@devmirror/shared";
import { isActive } from "../analysis-text";

/** A repository with all its analyses: one card. */
export interface Project {
  key: string;
  /** What the card shows: the newest result, or the newest attempt if there is no result yet. */
  run: AnalysisRun;
  /** A newer analysis than the result: it is running, or it did not work. */
  attempt: AnalysisRun | null;
  /** Results of earlier commits, the newest one first. */
  earlier: AnalysisRun[];
}

/** One for each repository, the one that was analyzed last first. */
export function projectsOf(runs: readonly AnalysisRun[]): Project[] {
  const all = new Map<string, AnalysisRun[]>();
  for (const run of [...runs].sort(
    (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || 0,
  )) {
    // GitHub does not tell large and small letters apart.
    const key = run.name.toLowerCase();
    const own = all.get(key);
    if (own) own.push(run);
    else all.set(key, [run]);
  }
  return [...all].flatMap(([key, own]) => {
    const latest = own[0];
    if (!latest) return [];
    const results = own.filter(({ status }) => status === "COMPLETED");
    const run = results[0] ?? latest;
    const isNews = latest !== run && (isActive(latest) || latest.status === "FAILED");
    return [{ key, run, attempt: isNews ? latest : null, earlier: results.slice(1) }];
  });
}

export interface Figure {
  /** The color of its territory on the project page. */
  land: "pages" | "api" | "models" | "files";
  value: number;
  noun: string;
}

/**
 * At most three numbers that say something to a student, and never a zero: a project without a
 * readable server has no routes to count.
 */
export function figuresOf({ project, summary }: AnalysisRun): Figure[] {
  if (!summary) return [];
  const known: Figure[] = [
    { land: "pages", value: project?.pages ?? 0, noun: "page" },
    { land: "api", value: project?.routes ?? 0, noun: "route" },
    { land: "models", value: project?.models ?? 0, noun: "model" },
  ];
  const own = known.filter(({ value }) => value > 0);
  return own.length > 0 ? own : [{ land: "files", value: summary.files, noun: "file" }];
}

/** What somebody should know before opening it. Nothing for a project like most others. */
export function hintOf({ summary }: AnalysisRun): string | null {
  if (!summary) return null;
  switch (summary.flows?.state) {
    case undefined:
      return "Made by an older version. Analyze it again to see how it works together.";
    case "unsupported":
      return "DevMirror can't follow this kind of project yet. Its folder map works.";
    case "empty":
      return "No pages and no routes were found. Its folder map works.";
    default:
      return null;
  }
}
