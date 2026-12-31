import type { FlowDetail, FlowStart } from "@devmirror/shared";

/**
 * What a user does on purpose comes before what a page does by itself. Within these: what the
 * app is there for, then getting in, paying, changing, removing and looking something up.
 * Only general words of addresses count, nothing about one project.
 */

interface Watched {
  flow: FlowDetail;
  start: FlowStart;
}

/** Somebody clicks, sends or changes something. Otherwise it happens by itself. */
export const isOnPurpose = ({ trigger }: FlowStart) => trigger !== "load" && trigger !== "timer";

const LEAVE = /log-?out|sign-?out/i;
const ENTER = /log-?in|sign-?in|register|sign-?up|\bauth\b/i;
const PAY = /pay|checkout|billing|subscri|invoice|purchase/i;
const REMOVE = /delete|remove|destroy/i;
const CHANGE = /update|edit|change|cancel|complete|toggle|reset|\bset-/i;
const LOOK = /\b(get|list|all|search|find|fetch)\b/i;

function kindOf({ method, paths, title }: FlowDetail): number {
  const address = paths.join(" ");
  const isIn = (words: RegExp) => words.test(address) || words.test(title);
  if (isIn(LEAVE)) return 6;
  if (method === "GET") return 5;
  if (isIn(ENTER)) return 1;
  if (isIn(PAY)) return 2;
  if (method === "DELETE" || isIn(REMOVE)) return 4;
  if (method !== "POST" || isIn(CHANGE)) return 3;
  return LOOK.test(address) ? 5 : 0;
}

/** Getting in: that this needs no login is no news. */
export const isAboutLogin = ({ paths, title }: FlowDetail) =>
  [title, ...paths].some((text) => ENTER.test(text));

const stepsOf = ({ targets }: FlowDetail) =>
  Math.max(0, ...targets.map(({ steps }) => steps.length));

/** The most important one first. */
export function byImportance(a: Watched, b: Watched): number {
  const when = ({ start }: Watched) => (isOnPurpose(start) ? 0 : start.trigger === "load" ? 1 : 2);
  return (
    when(a) - when(b) ||
    kindOf(a.flow) - kindOf(b.flow) ||
    // More happens there: there is more to learn.
    stepsOf(b.flow) - stepsOf(a.flow)
  );
}
