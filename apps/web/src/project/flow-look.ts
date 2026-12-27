import { AREA_COLOR } from "./flow-stage";
import type { Journey, Place, StopKind } from "./journey";
import { HEX } from "./personal";

/** The shapes of the story: each kind has its own, so that color is never the only sign. */

export type Form =
  "window" | "there" | "back" | "gate" | "store" | "cloud" | "tool" | "pill" | "sheet";

const FORMS: Partial<Record<StopKind, Form>> = {
  page: "window",
  shared_part: "window",
  component: "window",
  screen: "window",
  request: "there",
  route: "there",
  answer: "back",
  handler: "tool",
  check: "gate",
  checks: "gate",
  database: "store",
  outside: "cloud",
  library: "tool",
  browser_function: "pill",
  controller: "pill",
};

export const formOf = (kind: StopKind): Form => FORMS[kind] ?? "sheet";

/**
 * A little smaller, so that a long name is not cut off, but never too small to read. Then its
 * end is missing instead: all of it is shown when somebody points at the step or opens it.
 */
export const fitting = (text: string, room: number, size: number, least = 12.5) =>
  Math.max(least, Math.min(size, room / (Math.max(1, text.length) * 0.56)));

/** The same colors as in the Overview. */
export function colorOf({ area, kind }: Place): string {
  switch (kind) {
    case "controller":
      return HEX.pink;
    case "service":
    case "work":
      return HEX.green;
    case "request":
    case "route":
    case "answer":
      return HEX.purple;
    case "check":
    case "checks":
      return HEX.cyan;
    case "library":
    case "handler":
    case "gap":
    case "lost":
      return HEX.gray;
    default:
      return AREA_COLOR[area ?? "outside"];
  }
}

export type StepLook = "ahead" | "now" | "done" | "failed" | "never";

/** How a step looks when the message has come this far. */
export function lookOf(journey: Journey, landed: number, key: string): StepLook {
  if (journey.never.has(key)) return "never";
  const { visits } = journey;
  const fails = visits[journey.failsAt];
  if (fails?.place === key && landed >= journey.failsAt) return "failed";
  if (visits[landed]?.place === key) return "now";
  return visits.slice(0, landed).some(({ place }) => place === key) ? "done" : "ahead";
}
