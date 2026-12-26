import type { Confidence } from "@devmirror/shared";
import { count } from "../analysis-text";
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

export const contentText = ({ kind, files }: Pick<MapNode, "kind" | "files">) =>
  kind === "folder" ? count(files, "file") : "File";

/** Fixed texts for the API's fixed codes. */
export function loadErrorText(code: string | undefined): string {
  switch (code) {
    case "NOT_FOUND":
      return "There is nothing here. The folder may not exist in this analysis, or the analysis was deleted or replaced by a newer one.";
    case "ANALYSIS_NOT_COMPLETED":
      return "This analysis is not finished yet.";
    default:
      return "This could not be loaded. Check your connection and try again.";
  }
}
