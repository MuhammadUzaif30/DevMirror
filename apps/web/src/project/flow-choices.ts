import type { FlowDetail, FlowEnding, FlowStart, FlowStep, FlowTarget } from "@devmirror/shared";
import { sitesOf } from "./model";
import { inside, namesOf } from "./naming";
import type { ProjectData } from "./source";

/** What can be chosen in "Request flow", and what it is called in plain words. */

export interface PageChoice {
  id: string;
  name: string;
  /** The address of the page, or null for a part that is on every page. */
  path: string | null;
  isShared: boolean;
}

export interface Action {
  flow: FlowDetail;
  start: FlowStart;
  /** Its name, the same everywhere: "Book an appointment". */
  name: string;
  /** What somebody does for it: "By sending the form". Empty: it is not known. */
  by: string;
  /** The same as a part of a sentence, for the search: "sends the login form". */
  words: string;
}

const BY: Record<FlowStart["trigger"], string> = {
  load: "When the page opens",
  click: "With a click",
  submit: "By sending the form",
  change: "By changing something",
  timer: "By itself, again after a while",
  other: "",
};

const HAPPENS: Record<FlowStart["trigger"], string> = {
  load: "opens the page",
  click: "clicks",
  submit: "sends the form",
  change: "changes something",
  timer: "waits: the page asks by itself",
  other: "does something on the page",
};

/** "opens the page", or from somebody who has read the code: "sends the login form". */
export function actionWords(data: ProjectData, flow: FlowDetail, start: FlowStart): string {
  const written = data.actions.find(
    (one) => one.flowId === flow.id && (one.startId === null || one.startId === start.id),
  );
  return (
    written?.text ?? `${HAPPENS[start.trigger]}: ${inside(namesOf(data).action(flow.id, start.id))}`
  );
}

export const placeId = ({ pageId, sharedId }: FlowStart) => pageId ?? sharedId ?? "";

/** The pages of a website with something to show, then what is on every page. */
export function pagesOf(data: ProjectData, site: string | undefined): PageChoice[] {
  const { overview, flows } = data;
  const names = namesOf(data);
  const used = new Set(flows.flatMap(({ starts }) => starts.map(placeId)));
  const isHere = (one: { id: string; appId: string }) =>
    used.has(one.id) && (site === undefined || one.appId === site);
  return [
    ...overview.pages
      .filter(isHere)
      .map(({ id, path }) => ({ id, name: names.page(id), path, isShared: false })),
    ...overview.shared
      .filter(isHere)
      .map(({ id }) => ({ id, name: names.page(id), path: null, isShared: true })),
  ];
}

/** Clicks first: they are what somebody looks for. */
export const byTrigger = ({ trigger }: FlowStart) =>
  trigger === "submit" || trigger === "click" ? 0 : trigger === "load" ? 1 : 2;

/** What people do there. */
export function actionsOf(data: ProjectData, page: string): Action[] {
  const names = namesOf(data);
  return data.flows
    .flatMap((flow) =>
      flow.starts
        .filter((start) => placeId(start) === page)
        .map((start) => ({
          flow,
          start,
          name: names.action(flow.id, start.id),
          by: BY[start.trigger],
          words: actionWords(data, flow, start),
        })),
    )
    .sort((a, b) => byTrigger(a.start) - byTrigger(b.start));
}

/** The website that a flow belongs to. */
export const siteOf = (data: ProjectData, start: FlowStart | undefined) =>
  siteWith(data, start && placeId(start));

/** The same without its details: they may still be on their way. */
export function siteOfRequest(data: ProjectData, id: string | undefined) {
  const flow = data.overview.flows.find((one) => one.id === id);
  return siteWith(data, flow?.pageIds[0] ?? flow?.sharedIds[0]);
}

function siteWith({ overview }: ProjectData, id: string | undefined) {
  const app = [...overview.pages, ...overview.shared].find((one) => one.id === id)?.appId;
  return sitesOf(overview).some((site) => site.id === app) ? app : undefined;
}

/* ------------------------------------------------------------------ Endings */

export type ProblemKey =
  "login" | "expired" | "permission" | "characters" | "input" | "rate" | "server" | "unreachable";

export const PROBLEMS: Record<ProblemKey, string> = {
  login: "Not logged in",
  expired: "Session expired",
  permission: "No permission",
  characters: "Not allowed characters",
  input: "Invalid input",
  rate: "Too many requests",
  server: "Server error",
  unreachable: "Server not reachable",
};
const ORDER = Object.keys(PROBLEMS) as ProblemKey[];

export interface EndingChoice {
  ending: FlowEnding;
  /** Its message, or its sentence. */
  label: string;
  /** "or 2 others", or where two with the same message differ. */
  more: string | null;
  problem: ProblemKey | null;
}

const messageKey = ({ status, messages }: FlowEnding) => `${status} ${messages[0] ?? ""}`;

/** How many flows can end like this. The same everywhere: then it says little about this one. */
function spread(flows: readonly FlowDetail[]): ReadonlyMap<string, number> {
  const found = new Map<string, number>();
  for (const flow of flows) {
    const keys = new Set(flow.targets.flatMap(({ endings }) => endings.map(messageKey)));
    for (const key of keys) found.set(key, (found.get(key) ?? 0) + 1);
  }
  return found;
}

function problemOf(ending: FlowEnding, steps: readonly FlowStep[], isUsual: boolean) {
  const text = ending.messages.join(" ");
  const isCheck = steps.length > 0 && steps.every(({ group }) => group === "checks");
  if (ending.kind === "no_answer") return "unreachable";
  switch (ending.status) {
    case 500:
      return "server";
    case 401:
      if (isCheck && /expired|session/i.test(text)) return "expired";
      return isCheck || /unauthori[sz]ed|not logged in|invalid user/i.test(text) ? "login" : null;
    case 403:
      return isCheck ? "permission" : null;
    case 429:
      return isUsual ? "rate" : null;
    case 400:
      if (isCheck && /characters/i.test(text)) return "characters";
      return isUsual || (isCheck && /^(invalid|bad) (request|input)/i.test(text)) ? "input" : null;
    default:
      return null;
  }
}

/** What the answer says. A bare "OK" says nothing. */
export const messageOf = ({ messages: [first] }: FlowEnding): string | undefined =>
  first === undefined || /^(ok|okay|success|done)[.!]?$/i.test(first.trim()) ? undefined : first;

/** "or another message", if there can be more than the one that is shown. */
export function othersOf({ messages, otherMessages }: FlowEnding): string | null {
  const others = messages.length - 1;
  if (others < 1) return otherMessages ? "or another message" : null;
  return `or ${others} ${others === 1 ? "other" : "others"}${otherMessages ? " and more" : ""}`;
}

/** Success first, then what is special here, then what can happen everywhere. */
export function endingsOf(flows: readonly FlowDetail[], target: FlowTarget): EndingChoice[] {
  const usual = spread(flows);
  const many = Math.max(3, flows.length / 4);
  const steps = new Map(target.steps.map((step) => [step.id, step]));
  const all = target.endings.map((ending): EndingChoice => {
    const own = ending.stepIds.flatMap((id) => steps.get(id) ?? []);
    const isUsual = (usual.get(messageKey(ending)) ?? 0) >= many;
    return {
      ending,
      label: messageOf(ending) ?? (ending.outcome === "success" ? "It works" : ending.sentence),
      more: othersOf(ending),
      problem: ending.outcome === "success" ? null : problemOf(ending, own, isUsual),
    };
  });
  // Two with the same message: then the step tells them apart.
  const named = all.map((one) => {
    const twins = all.filter(
      ({ label, problem }) => label === one.label && problem === one.problem,
    );
    const last = steps.get(one.ending.stepIds.at(-1) ?? "");
    return twins.length > 1 && last ? { ...one, more: `found out at ${last.name}` } : one;
  });
  const rank = ({ ending, problem }: EndingChoice) =>
    ending.outcome === "success" ? -1 : problem === null ? 0 : 1 + ORDER.indexOf(problem);
  return named.sort((a, b) => rank(a) - rank(b));
}

/** What is chosen before anybody chooses: success. Null, if none is known. */
export const usualEnding = (target: FlowTarget): FlowEnding | null =>
  target.gap ? null : (target.endings.find(({ outcome }) => outcome === "success") ?? null);

/** What the page of this start does with the answers. Another page can do something else. */
export function seenFrom(start: FlowStart, target: FlowTarget): FlowTarget {
  const way = target.otherScreens.find(({ startIds }) => startIds.includes(start.id));
  if (!way) return target;
  return {
    ...target,
    endings: target.endings.map((ending, at) => ({
      ...ending,
      screen: way.screens[at] ?? ending.screen,
    })),
  };
}
