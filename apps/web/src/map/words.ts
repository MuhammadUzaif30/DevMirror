import type { AnalysisRelation, Confidence } from "@devmirror/shared";
import { count, displayText, relationNote } from "../analysis-text";
import type { MapArrow, MapNode } from "./model";

/** What the page says about boxes and arrows, the same on the map and in the list. */
const KIND_WORDS = {
  imports: ["import", "imports"],
  calls: ["call", "calls"],
  extends: ["base type", "base types"],
  handles: ["handled route", "handled routes"],
} as const;

/** "3 imports, 12 calls". Several candidates for one reference are counted one by one. */
export function arrowText({ kinds, confidence }: Pick<MapArrow, "kinds" | "confidence">): string {
  return (
    (confidence === "uncertain" ? "up to " : "") +
    kinds
      .map(({ kind, count: n }) => `${n.toLocaleString()} ${KIND_WORDS[kind][n === 1 ? 0 : 1]}`)
      .join(", ")
  );
}

export const CONFIDENCE_WORDS: Readonly<Record<Confidence, string>> = {
  detected: "detected",
  inferred: "inferred",
  uncertain: "uncertain",
};

/** The pattern of an arrow's line. Never the only sign: an uncertain one also has a "?". */
export const DASHES: Readonly<Record<Confidence, string | undefined>> = {
  detected: undefined,
  inferred: "8 5",
  uncertain: "1.5 5",
};

/** A combined arrow is only as sure as its least sure part. */
export const confidenceText = ({ confidence, count: n }: Pick<MapArrow, "confidence" | "count">) =>
  confidence === "detected" || n === 1
    ? CONFIDENCE_WORDS[confidence]
    : `at least one ${CONFIDENCE_WORDS[confidence]}`;

export const unresolvedText = (n: number) => `${count(n, "reference")} not resolved`;

/** Under the name of an area. */
export const areaText = ({ files, unresolved }: Pick<MapNode, "files" | "unresolved">) =>
  files === 0
    ? ""
    : `${count(files, "file")}${unresolved > 0 ? `, ${unresolved.toLocaleString()} unresolved` : ""}`;

/** Next to what nothing on the map is connected with. */
export const asideText = (n: number) => `${n.toLocaleString()} without links to the rest`;

export const contentText = ({
  kind,
  files,
  steps,
  isUncounted,
}: Pick<MapNode, "kind" | "files" | "steps" | "isUncounted">) =>
  kind === "folder"
    ? isUncounted
      ? "number of files not loaded"
      : count(files, "file")
    : steps === undefined
      ? "File"
      : steps === 0
        ? "Start"
        : `${count(steps, "step")} away`;

const KIND_OF: Readonly<Record<AnalysisRelation["type"], keyof typeof KIND_WORDS>> = {
  IMPORTS: "imports",
  RE_EXPORTS: "imports",
  CALLS: "calls",
  EXTENDS: "extends",
  IMPLEMENTS: "extends",
  HANDLES: "handles",
};

/** "import, 3 calls": all that connects two files, in a few words. */
export function kindsText(relations: readonly AnalysisRelation[]): string {
  const counts = new Map<keyof typeof KIND_WORDS, number>();
  for (const { type, count: n } of relations) {
    counts.set(KIND_OF[type], (counts.get(KIND_OF[type]) ?? 0) + n);
  }
  const unsure = (["uncertain", "inferred"] as const).find((level) =>
    relations.some(({ confidence }) => confidence === level),
  );
  const isAll = relations.every(({ confidence }) => confidence === unsure);
  return [
    ...[...counts].map(([kind, n]) =>
      n === 1 ? KIND_WORDS[kind][0] : `${n.toLocaleString()} ${KIND_WORDS[kind][1]}`,
    ),
    ...(unsure === undefined ? [] : [isAll ? unsure : `at least one ${unsure}`]),
  ].join(", ");
}

const VERBS: Readonly<Record<AnalysisRelation["type"], string>> = {
  IMPORTS: "import",
  RE_EXPORTS: "",
  CALLS: "calls",
  EXTENDS: "extends",
  IMPLEMENTS: "implements",
  HANDLES: "handles",
};

/**
 * What one relationship is, and how sure it is. The name of the symbol or route is
 * separate: it needs a <bdi> of its own, or a right-to-left name would turn around
 * the words after it.
 */
export function relationWords(relation: AnalysisRelation): {
  verb: string;
  name: string;
  note: string;
} {
  const { type, target, group } = relation;
  return {
    verb: VERBS[type],
    name:
      target.kind === "route"
        ? `${displayText(target.method)} ${target.complete ? "" : "..."}${displayText(target.path)}`
        : target.kind === "file" && target.symbol && type !== "IMPORTS" && type !== "RE_EXPORTS"
          ? displayText(target.symbol.qualifiedName)
          : "",
    note: [relationNote(relation), group === null ? "" : "one of several candidates"]
      .filter(Boolean)
      .join(", "),
  };
}

/** The same next to the line of a package: only what is not usual. */
export function packageNote(relation: AnalysisRelation): string {
  const { verb, note } = relationWords(relation);
  return [verb === "import" ? "" : verb, note === "detected" ? "" : note.replace(/, detected$/, "")]
    .filter(Boolean)
    .join(", ");
}

/** The one thing to do next. */
export const actionClass = "dp-button dp-strong mt-4";

/** Fixed texts for the API's fixed codes. */
export function loadErrorText(code: string | undefined): string {
  switch (code) {
    case "NOT_FOUND":
      return "There is nothing here. The folder may not exist in this analysis, or the analysis was deleted or replaced by a newer one.";
    case "ANALYSIS_NOT_COMPLETED":
      return "This analysis is not finished yet.";
    default:
      return "Check your connection and try again.";
  }
}

export interface SourceProblem {
  title: string;
  text: string;
  /** Trying again may help. */
  retry: boolean;
  /** The same file on GitHub may still be of use. */
  onGitHub: boolean;
}

const at = (retryAt: string | undefined) => {
  const time = new Date(retryAt ?? "");
  return Number.isNaN(time.getTime()) ? "in a moment" : `after ${time.toLocaleTimeString()}`;
};

/** A file that would make the page stand still. */
export const TOO_MANY_LINES: SourceProblem = {
  title: "Too many lines to show",
  text: "DevMirror shows files of up to 100,000 lines.",
  retry: false,
  onGitHub: true,
};

/** Why there is no source, in fixed texts for the API's fixed codes. */
export function sourceProblem({
  code,
  retryAt,
}: {
  code: string | undefined;
  retryAt: string | undefined;
}): SourceProblem {
  switch (code) {
    case "NOT_FOUND":
      return {
        title: "Not found",
        text: "This file is not part of this analysis, or the analysis was deleted.",
        retry: false,
        onGitHub: false,
      };
    case "SOURCE_UNAVAILABLE":
      return {
        title: "Source unavailable",
        text: "The repository was renamed, deleted, replaced or made private, or GitHub does not have this file any more. The map stays as it was analyzed.",
        retry: false,
        onGitHub: false,
      };
    case "SOURCE_NOT_TEXT":
      return {
        title: "Not shown as text",
        text: "This file is not UTF-8 text.",
        retry: false,
        onGitHub: true,
      };
    case "SOURCE_TOO_LARGE":
      return {
        title: "Too large to show",
        text: "DevMirror shows files of up to 1 MB.",
        retry: false,
        onGitHub: true,
      };
    case "SOURCE_LIMIT_REACHED":
      return {
        title: "Too many files in a short time",
        text: `You can open 60 files in a minute. Try again ${at(retryAt)}.`,
        retry: true,
        onGitHub: true,
      };
    case "SOURCE_BUSY":
      return {
        title: "Busy",
        text: "Other files are being loaded. Try again in a moment.",
        retry: true,
        onGitHub: true,
      };
    case "GITHUB_NOT_CONFIGURED":
    case "GITHUB_AUTH_FAILED":
      return {
        title: "No connection to GitHub",
        text: "This DevMirror instance cannot sign in to GitHub at the moment. Its administrator has to look at the GitHub App.",
        retry: true,
        onGitHub: true,
      };
    case "GITHUB_RATE_LIMITED":
      return {
        title: "GitHub's limit is reached",
        text: `Try again ${at(retryAt)}. The map does not need GitHub and works as before.`,
        retry: true,
        onGitHub: true,
      };
    case "GITHUB_UNAVAILABLE":
      return {
        title: "GitHub did not answer",
        text: "Try again in a moment. The map does not need GitHub and works as before.",
        retry: true,
        onGitHub: true,
      };
    default:
      return {
        title: "The source could not be loaded",
        text: "The part of DevMirror that reads files may be starting again. Try again in a moment. The map works as before.",
        retry: true,
        onGitHub: true,
      };
  }
}
