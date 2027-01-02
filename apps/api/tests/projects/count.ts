import { type OverviewFacts, presentFlow, presentOverview } from "../../src/flows/present.js";
import type { FlowFacts } from "../../src/scanner/facts.js";

/** What is counted about one project: numbers only, never a name or a line of its code. */
export interface Counts {
  state: FlowFacts["project"]["state"];
  /** Parts of the analysis that ended at a limit. */
  limits: string[];
  pages: number;
  pagesLoginUnknown: number;
  routes: number;
  routesLoginUnknown: number;
  routesWithoutSuccess: number;
  requests: number;
  requestsWithoutPage: number;
  requestsWithoutRoute: number;
  /** DevMirror says that no route answers, and not only that it does not know. */
  requestsNoRouteAnswers: number;
  requestsPossible: number;
  /** What somebody sees after an answer, for requests that a page sends. */
  screens: number;
  screensNotSeen: number;
  /** Answers that never come, because the page has asked for everything before it sends. */
  screensNeverComing: number;
  /** The same for requests without a page: nobody can see anything there. */
  screensWithoutPage: number;
}

const IDENTITY = { analysisId: "1", commitSha: "0".repeat(40) };

/** Counted from what the app would show, so a change of a sentence's rule is counted as well. */
export function countsOf(facts: FlowFacts): Counts {
  const overview = presentOverview(IDENTITY, facts as OverviewFacts, (path) => path);
  const counts: Counts = {
    state: facts.project.state,
    limits: facts.project.reasons
      .filter(({ code }) => code === "limit_reached")
      .map(({ detail }) => detail),
    pages: overview.pages.length,
    pagesLoginUnknown: overview.pages.filter(({ lock }) => lock.login === "unknown").length,
    routes: overview.routes.length,
    routesLoginUnknown: overview.routes.filter(({ lock }) => lock.login === "unknown").length,
    routesWithoutSuccess: facts.routes.filter(
      ({ endings, gap }) => gap === null && endings.length > 0 && !endings.some(({ ok }) => ok),
    ).length,
    requests: overview.flows.length,
    requestsWithoutPage: 0,
    requestsWithoutRoute: 0,
    requestsNoRouteAnswers: 0,
    requestsPossible: 0,
    screens: 0,
    screensNotSeen: 0,
    screensNeverComing: 0,
    screensWithoutPage: 0,
  };

  for (const flow of facts.flows) {
    const shown = presentFlow(IDENTITY, { ...facts, flow }, (path) => path);
    const isReached = shown.targets.some(({ routeId }) => routeId !== null);
    const hasPage = shown.starts.length > 0;
    if (!hasPage) counts.requestsWithoutPage += 1;
    if (!isReached) counts.requestsWithoutRoute += 1;
    else if (shown.targets.some(({ certainty }) => certainty === "possible")) {
      counts.requestsPossible += 1;
    }
    if (!isReached && flow.targets.every(({ gap }) => gap === "no_matching_route")) {
      counts.requestsNoRouteAnswers += 1;
    }

    for (const { endings, otherScreens } of shown.targets) {
      const screens = [
        ...endings.map(({ screen }) => screen),
        ...otherScreens.flatMap((way) => way.screens),
      ];
      if (!hasPage) {
        counts.screensWithoutPage += screens.length;
        continue;
      }
      counts.screens += screens.length;
      const open = screens.filter(({ gap, effects }) => gap !== null && effects.length === 0);
      const never = open.filter(({ gap }) => gap?.code === "checked_before");
      counts.screensNeverComing += never.length;
      counts.screensNotSeen += open.length - never.length;
    }
  }

  return counts;
}

export interface Measured {
  name: string;
  commit: string;
  group: string;
  /** From the first byte of the archive to the last line of the answer. */
  seconds: number;
  /** The most that the whole scanner container used, 768 MB at most. */
  peakMb: number | null;
  /** An error code of the scanner. Null if there is a result. */
  failed: string | null;
  /** Changes whenever anything that was found changes. */
  print: string | null;
  counts: Counts | null;
}

const share = (part: number, whole: number) =>
  whole === 0 ? "-" : `${((100 * part) / whole).toFixed(1)} %`;

/** Some lines for the terminal about a group of projects. */
export function summaryOf(measured: readonly Measured[]): string[] {
  const all = measured.flatMap(({ counts }) => (counts ? [counts] : []));
  const sum = (key: { [K in keyof Counts]: Counts[K] extends number ? K : never }[keyof Counts]) =>
    all.reduce((total, counts) => total + counts[key], 0);
  const having = (key: Parameters<typeof sum>[0]) => all.filter((counts) => counts[key] > 0).length;
  const line = (name: string, part: Parameters<typeof sum>[0], whole: Parameters<typeof sum>[0]) =>
    `${name.padEnd(30)} ${String(sum(part)).padStart(6)} of ${String(sum(whole)).padStart(6)} = ` +
    `${share(sum(part), sum(whole)).padStart(7)}   in ${having(part)} projects`;
  const times = measured.map(({ seconds }) => seconds).sort((a, b) => a - b);
  const peaks = measured.flatMap(({ peakMb }) => (peakMb === null ? [] : [peakMb]));
  const states = ["ready", "partial", "unsupported", "empty"]
    .map((state) => `${state} ${all.filter((counts) => counts.state === state).length}`)
    .join(", ");
  return [
    `projects ${measured.length}: ${states}, failed ${measured.length - all.length}`,
    `time     middle ${times[times.length >> 1] ?? 0} s, longest ${times.at(-1) ?? 0} s; ` +
      `memory at most ${Math.max(0, ...peaks)} MB`,
    line("requests without a page", "requestsWithoutPage", "requests"),
    line("requests without a route", "requestsWithoutRoute", "requests"),
    line("  of them: no route answers", "requestsNoRouteAnswers", "requests"),
    line("requests that are possible", "requestsPossible", "requests"),
    line("could not see: the screen", "screensNotSeen", "screens"),
    line("answers that never come back", "screensNeverComing", "screens"),
    line("could not see: login of page", "pagesLoginUnknown", "pages"),
    line("could not see: login of route", "routesLoginUnknown", "routes"),
    line("routes without a success", "routesWithoutSuccess", "routes"),
  ];
}
