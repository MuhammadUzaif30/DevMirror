import { type Closed, closedBy } from "./closed";
import type {
  CodePlace,
  FlowDetail,
  FlowEnding,
  FlowGroup,
  FlowGroupKind,
  FlowStart,
  FlowStep,
  FlowStepKind,
  FlowTarget,
} from "@devmirror/shared";

/**
 * The way of one request, as the contract tells it: which shapes there are, and in which
 * order the message visits them. Nothing here guesses: what is not known becomes a gap.
 */

export type View = "simple" | "detailed";
export type AreaKey = "browser" | "server" | "database" | "outside";
export type StopKind = FlowStepKind | FlowGroupKind | "handler" | "lost" | "gap";

/** One shape on the stage. */
export interface Place {
  key: string;
  kind: StopKind;
  /** Null: it stands between the browser and the server. */
  area: AreaKey | null;
  group: FlowGroupKind | null;
  name: string;
  step: FlowStep | null;
  /** In the simple view: the group, and what is in it. */
  box: { group: FlowGroup; steps: readonly FlowStep[] } | null;
  sometimes: boolean;
}

export type Fate = "pass" | "fail" | "gap" | "lost" | "back";

/** One stop of the message. A step that waits for others is visited a second time. */
export interface Visit {
  key: string;
  place: string;
  fate: Fate;
  isAgain: boolean;
}

export interface Journey {
  view: View;
  ending: FlowEnding | null;
  places: ReadonlyMap<string, Place>;
  visits: readonly Visit[];
  /** The visit where it goes wrong, or -1. */
  failsAt: number;
  /** Shapes that the message does not reach: they never ran. */
  never: ReadonlySet<string>;
  /** Steps that only run sometimes, where the code does not tell if they did. */
  unsure: readonly FlowStep[];
  /** How many other steps can lead to the same ending. */
  others: number;
  /** The sentence of the gap at which the known part ends. */
  gap: string | null;
  /** The server that the message goes to, if nobody can look into it. */
  closed: Closed | null;
}

export interface Way {
  flow: FlowDetail;
  start: FlowStart;
  target: FlowTarget;
  /** Null: the ending is not known. */
  ending: FlowEnding | null;
  /** What if this step fails: then it goes wrong there. */
  failing?: string | undefined;
}

const AREAS: Partial<Record<FlowStepKind, AreaKey>> = {
  page: "browser",
  shared_part: "browser",
  component: "browser",
  browser_function: "browser",
  request: "browser",
  database: "database",
  outside: "outside",
};

export const ANSWER = "answer";
export const SCREEN = "screen";
export const HANDLER = "handler";
export const LOST = "lost";
export const GAP = "gap";

const placeOf = (step: FlowStep): Place => ({
  key: step.id,
  kind: step.kind,
  area: AREAS[step.kind] ?? "server",
  group: step.group,
  name: step.name,
  step,
  box: null,
  sometimes: step.sometimes,
});

const special = (key: string, kind: StopKind, area: AreaKey | null, name: string): Place => ({
  key,
  kind,
  area,
  group: key === ANSWER || key === HANDLER ? "answer" : key === SCREEN ? "screen" : null,
  name,
  step: null,
  box: null,
  sometimes: false,
});

const isWithin = (inner: CodePlace, outer: CodePlace) =>
  inner.path === outer.path &&
  outer.startLine <= inner.startLine &&
  inner.startLine <= outer.endLine;

/** Where it stands in the code of the step that calls it. */
const lineOf = (step: FlowStep) => step.calledAt ?? step.place;

/**
 * A step often goes wrong because of what others told it: it looks for a user first, and then
 * says no. Those others did run, so they are not "after" it. Known by the line that decides.
 */
function ranWithin(steps: readonly FlowStep[], at: number, decidedAt: CodePlace | null) {
  const ran: FlowStep[] = [];
  const unsure: FlowStep[] = [];
  const own = steps[at];
  if (!own?.place || !decidedAt || !isWithin(decidedAt, own.place)) return { ran, unsure };
  let isIn: "ran" | "unsure" | undefined;
  for (const step of steps.slice(at + 1)) {
    if (step.depth <= own.depth) break;
    if (step.depth === own.depth + 1) {
      const line = lineOf(step);
      const isBefore =
        line !== null && line.path === own.place.path && line.startLine < decidedAt.startLine;
      isIn = isBefore ? (step.sometimes ? "unsure" : "ran") : undefined;
    }
    if (isIn === "ran" && !step.sometimes) ran.push(step);
    else if (isIn !== undefined) unsure.push(step);
  }
  return { ran, unsure };
}

/** The first step on the way with something unknown in it. */
const gapIn = (steps: readonly FlowStep[]) => steps.findIndex(({ gap }) => gap !== null);

/** Every step in its real order. */
export function detailed({ flow, start, target, ending, failing }: Way): Journey {
  const places = new Map<string, Place>();
  const visits: Visit[] = [];
  const add = (place: Place) => places.set(place.key, place);
  const visit = (place: string, fate: Fate = "pass", isAgain = false) =>
    visits.push({
      key: isAgain ? `${place}+` : fate === "fail" ? `${place}!` : place,
      place,
      fate,
      isAgain,
    });
  const journey = (rest: Partial<Journey> = {}): Journey => ({
    view: "detailed",
    ending,
    places,
    visits,
    failsAt: visits.findIndex(({ fate }) => fate === "fail"),
    never: new Set([...places.keys()].filter((key) => !visits.some(({ place }) => place === key))),
    unsure: [],
    others: 0,
    gap: null,
    closed: null,
    ...rest,
  });
  const goBack = () => {
    add(special(ANSWER, "answer", "server", "The answer"));
    add(special(SCREEN, "screen", "browser", "The screen"));
  };

  for (const step of [...start.steps, flow.request]) add(placeOf(step));
  for (const step of start.steps) visit(step.id);

  const unknown = flow.request.gap ?? target.gap;
  /** Of the server, only the name is known. */
  const closed = unknown && closedBy(unknown);

  // It never gets there, so nothing behind the request is a part of this story.
  if (ending?.kind === "no_answer") {
    visit(flow.request.id);
    add(special(LOST, "lost", null, "Lost on the way"));
    visit(LOST, "lost");
    for (const step of target.steps) add(placeOf(step));
    add(special(SCREEN, "screen", "browser", "The screen"));
    visit(SCREEN, "back");
    return journey({ closed });
  }

  visit(flow.request.id);
  if (unknown || target.steps.length === 0) {
    add(special(GAP, "gap", closed ? "server" : null, closed?.name ?? "Not known"));
    visit(GAP, "gap");
    return journey({ closed, gap: unknown?.sentence ?? target.sentence });
  }

  const { steps } = target;
  const gapAt = gapIn(steps);
  const wanted = failing ?? (ending?.outcome === "failure" ? ending.stepIds[0] : undefined);
  const found = steps.findIndex(({ id }) => id === wanted);
  const failsAt = wanted === undefined ? -1 : found === -1 ? steps.length - 1 : found;
  const last = failsAt === -1 ? steps.length - 1 : failsAt;

  if ((gapAt !== -1 && gapAt <= last) || !ending) {
    const end = gapAt === -1 ? steps.length - 1 : gapAt;
    for (const step of steps.slice(0, end + 1)) {
      add(placeOf(step));
      visit(step.id);
    }
    add(special(GAP, "gap", "server", "Not known"));
    visit(GAP, "gap");
    return journey({ gap: steps[end]?.gap?.sentence ?? target.sentence });
  }

  for (const step of steps) add(placeOf(step));
  const { ran, unsure } =
    failsAt === -1 ? { ran: [], unsure: [] } : ranWithin(steps, failsAt, ending.place);
  steps.slice(0, last + 1).forEach(({ id }, at) => {
    visit(id, at === failsAt && ran.length === 0 ? "fail" : "pass");
  });
  if (ran.length > 0) {
    for (const { id } of ran) visit(id);
    visit((steps[failsAt] as FlowStep).id, "fail", true);
  }

  if (ending.outcome === "failure" && ending.errorHandler) {
    add(special(HANDLER, "handler", "server", "Error handler"));
    visit(HANDLER, "back");
  }
  goBack();
  visit(ANSWER, "back");
  // The answer arrives, but what the page does with it is not known.
  const isOpen = ending.screen.gap !== null && ending.screen.effects.length === 0;
  if (isOpen) {
    places.delete(SCREEN);
    add(special(GAP, "gap", null, "Not known"));
    visit(GAP, "gap");
  } else visit(SCREEN, "back");
  return journey({
    gap: isOpen ? (ending.screen.gap?.sentence ?? null) : null,
    unsure,
    others: ending.outcome === "failure" ? Math.max(0, ending.stepIds.length - 1) : 0,
  });
}

const GROUP_AREAS: Record<FlowGroupKind, AreaKey> = {
  page: "browser",
  request: "browser",
  checks: "server",
  work: "server",
  database: "database",
  answer: "server",
  screen: "browser",
};

const groupKey = (kind: FlowGroupKind) =>
  kind === "answer" ? ANSWER : kind === "screen" ? SCREEN : `group:${kind}`;

/** The same way in at most seven boxes. */
export function simple(way: Way): Journey {
  const { flow, start, target } = way;
  const full = detailed(way);
  const all = new Map(
    [...start.steps, flow.request, ...target.steps].map((step) => [step.id, step]),
  );
  const places = new Map<string, Place>();
  for (const group of target.groups) {
    // The groups describe the first start: the page of this one may be another.
    const isPage = group.kind === "page";
    const steps = isPage ? start.steps : group.stepIds.flatMap((id) => all.get(id) ?? []);
    if (steps.length === 0 && group.sentence === "") continue;
    places.set(groupKey(group.kind), {
      key: groupKey(group.kind),
      kind: group.kind,
      area: GROUP_AREAS[group.kind],
      group: group.kind,
      name: group.title,
      step: null,
      box: { group: isPage ? { ...group, sentence: start.sentence } : group, steps },
      sometimes: steps.length > 0 && steps.every(({ sometimes }) => sometimes),
    });
  }
  for (const key of [LOST, GAP]) {
    const place = full.places.get(key);
    if (place) places.set(key, full.closed ? place : { ...place, area: null });
  }
  for (const key of [ANSWER, SCREEN]) if (!full.places.has(key)) places.delete(key);

  const groupOf = ({ place }: Visit) => {
    const one = full.places.get(place);
    return one?.key === LOST || one?.key === GAP ? one.key : one?.group && groupKey(one.group);
  };
  const reached = new Set(full.visits.map(groupOf));
  const failing = full.visits[full.failsAt];
  const failingKey = failing && groupOf(failing);
  const visits: Visit[] = [];
  const back = new Set<string>([ANSWER, SCREEN]);
  // Boxes are visited once, in the order of the contract. Only what goes wrong comes last.
  const there = [...places.keys()].filter(
    (key) => !back.has(key) && key !== LOST && key !== GAP && reached.has(key),
  );
  there.forEach((key, at) => {
    const fails = key === failingKey && at === there.length - 1;
    visits.push({
      key: fails ? `${key}!` : key,
      place: key,
      fate: fails ? "fail" : "pass",
      isAgain: false,
    });
  });
  if (failingKey && there.at(-1) !== failingKey) {
    visits.push({ key: `${failingKey}+`, place: failingKey, fate: "fail", isAgain: true });
  }
  if (reached.has(LOST)) visits.push({ key: LOST, place: LOST, fate: "lost", isAgain: false });
  for (const key of back) {
    if (places.has(key) && reached.has(key)) {
      visits.push({ key, place: key, fate: "back", isAgain: false });
    }
  }
  if (reached.has(GAP)) visits.push({ key: GAP, place: GAP, fate: "gap", isAgain: false });

  return {
    ...full,
    view: "simple",
    places,
    visits,
    failsAt: visits.findIndex(({ fate }) => fate === "fail"),
    never: new Set([...places.keys()].filter((key) => !visits.some(({ place }) => place === key))),
  };
}

export const journeyOf = (way: Way, view: View) =>
  view === "simple" ? simple(way) : detailed(way);

/**
 * The same point in the other view: of a group its first step, of a step its group. Where it
 * went wrong stays where it went wrong.
 */
export function sameStop(from: Journey, at: number, to: Journey): number {
  const visit = from.visits[at];
  const place = visit && from.places.get(visit.place);
  if (!visit || !place) return 0;
  if (visit.fate === "fail" && to.failsAt !== -1) return to.failsAt;
  const exact = to.visits.findIndex((one) => one.place === visit.place);
  if (exact !== -1) return exact;
  const inGroup = to.visits.findIndex((one) => to.places.get(one.place)?.group === place.group);
  return Math.max(0, inGroup);
}

/** The last stop that both have in common: up to there, nothing is different. */
export function lastShared(one: Journey, two: Journey): number {
  let at = 0;
  while (
    at + 1 < Math.min(one.visits.length, two.visits.length) &&
    one.visits[at + 1]?.key === two.visits[at + 1]?.key
  ) {
    at += 1;
  }
  return at;
}
