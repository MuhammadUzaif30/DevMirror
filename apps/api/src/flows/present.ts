import type {
  AccessLock,
  CodePlace,
  FlowDetail,
  FlowEnding,
  FlowGap,
  FlowGroup,
  FlowGroupKind,
  FlowStep,
  FlowSummary,
  FlowTarget,
  LooseEnd,
  OverviewLimit,
  PageSummary,
  ProjectOverview,
  RouteSummary,
  ScreenEffect,
  StartHereItem,
} from "@devmirror/shared";
import type {
  EndingFact,
  FlowFact,
  FlowFacts,
  FormFact,
  GapCode,
  LockFact,
  ModelFact,
  PageFact,
  ProjectFact,
  RoleFact,
  RouteFact,
  ScreenFact,
  SharedFact,
  Spot,
  StepFact,
  TargetFact,
  WayFact,
} from "../scanner/facts.js";
import * as words from "./words.js";

/** Turns the stored facts of one analysis into what the API answers. */

export interface Identity {
  analysisId: string;
  commitSha: string;
}

/** The id of a file of this analysis. Facts only ever name files that exist. */
export type FileIds = (path: string) => string | undefined;

export function placer(fileId: FileIds) {
  return (spot: Spot | null): CodePlace | null => {
    if (spot === null) {
      return null;
    }

    const [path, startLine, endLine] = spot;
    const id = fileId(path);
    return id === undefined ? null : { fileId: id, path, startLine, endLine };
  };
}

type Place = ReturnType<typeof placer>;

const gapOf = (
  code: GapCode | null,
  spot: Spot | null,
  place: Place,
  project?: ProjectFact,
): FlowGap | null =>
  code === null
    ? null
    : {
        code,
        sentence: words.gapSentence(
          code,
          project?.reasons.find((reason) => reason.code === code)?.detail,
        ),
        place: place(spot),
      };

/** `partly` and `unsure`: how many of its requests need a login, or may need one. */
const lockOf = (lock: LockFact, place: Place, partly = 0, unsure = 0): AccessLock => ({
  login:
    lock.login !== "not_required"
      ? lock.login
      : partly > 0
        ? "partly"
        : unsure > 0
          ? "unknown"
          : "not_required",
  role: lock.role,
  sentence: words.lockSentence(lock, partly, unsure),
  place: place(lock.place),
});

const unique = <T>(items: Iterable<T>): T[] => [...new Set(items)];

/** `keys` in the order of `all`. */
const known = (keys: Iterable<string | null>, all: ReadonlySet<string>) =>
  unique(keys).filter((key): key is string => key !== null && all.has(key));

/* ---------------------------------------------------------------- Overview */

/** Only what the overview needs of a flow and a route. */
export type RouteOutline = Omit<RouteFact, "endings">;
export type FlowOutline = Pick<
  FlowFact,
  "key" | "app" | "method" | "name" | "place" | "fields" | "more"
> & {
  starts: { page: string | null; shared: string | null }[];
  targets: Pick<TargetFact, "route" | "path" | "gap" | "certain">[];
};

export interface OverviewFacts {
  project: ProjectFact;
  pages: PageFact[];
  shared: SharedFact[];
  routes: RouteOutline[];
  models: ModelFact[];
  flows: FlowOutline[];
  roles: RoleFact[];
  totals: FlowFacts["totals"];
}

const controllerOf = (route: Pick<RouteFact, "steps"> | undefined) =>
  route?.steps.find(({ kind }) => kind === "controller");

export function flowTitle(
  flow: Pick<FlowFact, "name" | "method"> & {
    targets: readonly Pick<TargetFact, "route" | "path" | "certain">[];
  },
  routes: ReadonlyMap<string, Pick<RouteFact, "steps">>,
): string {
  const names = unique(
    flow.targets.map(({ route }) =>
      route === null ? "" : (controllerOf(routes.get(route))?.name ?? ""),
    ),
  );
  // Several controllers, or one that is not certain: the function of the browser says what it is about.
  const isKnown = isSure(flow) || flow.targets.length > 1;
  const name = isKnown && names.length === 1 && names[0] !== "" ? (names[0] as string) : flow.name;
  return words.readable(name) || `${flow.method} ${pathsOf(flow)[0] ?? "request"}`;
}

const pathsOf = (flow: { targets: readonly { path: string }[] }) =>
  unique(flow.targets.map(({ path }) => path).filter((path) => path !== ""));

const modelsOf = (route: Pick<RouteFact, "steps">) =>
  unique(
    route.steps
      .filter(({ kind }) => kind === "database")
      .map(({ name }) => name.slice(0, Math.max(name.lastIndexOf("."), 0)))
      .filter((name) => name !== ""),
  );

/** One route, and it surely answers. Of several, none is more than possible. */
export const isSure = ({ targets }: { targets: readonly Pick<TargetFact, "certain">[] }) =>
  targets.length === 1 && targets[0]?.certain === true;

const requestSentence = (flow: FlowOutline) =>
  words.requestSentence(flow.method, pathsOf(flow), flow.fields, flow.more);

export function presentOverview(
  identity: Identity,
  facts: OverviewFacts,
  fileId: FileIds,
): ProjectOverview {
  const place = placer(fileId);
  const { project, flows, routes } = facts;
  const routeByKey = new Map(routes.map((route) => [route.key, route]));
  const pageKeys = new Set(facts.pages.map(({ key }) => key));
  const sharedKeys = new Set(facts.shared.map(({ key }) => key));
  const routeKeys = new Set(routeByKey.keys());
  const flowsOf = (has: (flow: FlowOutline) => boolean) => flows.filter(has).map(({ key }) => key);

  const loginsOf = (flow: FlowOutline) =>
    flow.targets.map(({ route }) =>
      route === null ? undefined : routeByKey.get(route)?.lock.login,
    );
  // Wherever it goes, it needs a login: that is certain, even if the route is not.
  const needsLogin = (flow: FlowOutline) =>
    flow.targets.length > 0 && loginsOf(flow).every((login) => login === "required");
  const mayNeedLogin = (flow: FlowOutline) =>
    !needsLogin(flow) &&
    loginsOf(flow).some((login) => login === "required" || login === "unknown");

  const pages = facts.pages.map((page): PageSummary => {
    const own = flows.filter(({ starts }) => starts.some((start) => start.page === page.key));
    return {
      id: page.key,
      appId: page.app,
      path: page.path,
      name: page.name,
      place: place(page.place),
      lock: lockOf(
        page.lock,
        place,
        own.filter(needsLogin).length,
        own.filter(mayNeedLogin).length,
      ),
      sentence:
        own.length === 0
          ? `The page at ${page.path}. It sends no request of its own.`
          : `The page at ${page.path}. It can send ${words.counted(own.length, "request")}.`,
      flowIds: own.map(({ key }) => key),
    };
  });

  const routeList = routes.map((route): RouteSummary => {
    const controller = controllerOf(route);
    return {
      id: route.key,
      appId: route.app,
      method: route.method,
      path: route.path,
      place: place(route.place) as CodePlace,
      purpose: route.purpose,
      lock: lockOf(route.lock, place),
      checks: route.steps
        .filter(({ kind, depth }) => kind === "check" && depth === 0)
        .map((check) => ({
          name: check.name,
          place: place(check.place),
          sentence: words.stepSentence(check),
        })),
      controller:
        controller === undefined ? null : { name: controller.name, place: place(controller.place) },
      models: modelsOf(route),
      flowIds: flowsOf((flow) => isSure(flow) && flow.targets[0]?.route === route.key),
      possibleFlowIds: flowsOf(
        (flow) => !isSure(flow) && flow.targets.some((target) => target.route === route.key),
      ),
      gap: gapOf(route.gap, route.place, place, project),
    };
  });

  const flowList = flows.map((flow): FlowSummary => ({
    id: flow.key,
    title: flowTitle(flow, routeByKey),
    method: flow.method,
    paths: pathsOf(flow),
    sentence: requestSentence(flow),
    functionName: flow.name === "" ? null : flow.name,
    place: place(flow.place) as CodePlace,
    pageIds: known(
      flow.starts.map(({ page }) => page),
      pageKeys,
    ),
    sharedIds: known(
      flow.starts.map(({ shared }) => shared),
      sharedKeys,
    ),
    routeIds: known(isSure(flow) ? flow.targets.map(({ route }) => route) : [], routeKeys),
    possibleRouteIds: known(isSure(flow) ? [] : flow.targets.map(({ route }) => route), routeKeys),
    gap: flow.targets.some(({ gap, route }) => gap === null && route !== null)
      ? null
      : gapOf(flow.targets[0]?.gap ?? "path_unknown", flow.place, place, project),
  }));

  const { totals } = facts;
  const limits = (
    [
      ["pages", pages.length, totals.pages],
      ["routes", routeList.length, totals.routes],
      ["flows", flowList.length, totals.flows],
      ["models", facts.models.length, totals.models],
      ["roles", facts.roles.length, totals.roles],
    ] as const
  )
    .filter(([, shown, total]) => total > shown)
    .map(([list, shown, total]): OverviewLimit => ({ list, shown, total }));

  return {
    ...identity,
    state: project.state,
    sentence: words.projectSentence(project.state, project.apps, project.reasons),
    reasons: project.reasons.map(({ code, detail }) => ({
      code,
      sentence: words.gapSentence(code, detail),
      place: null,
    })),
    evidence: project.evidence.map(({ technology, place: spot }) => ({
      technology,
      sentence: words.evidenceSentence(technology, spot?.[0]),
      place: place(spot),
    })),
    apps: project.apps.map((app) => ({
      id: app.key,
      kind: app.kind,
      name: app.name,
      folder: app.folder,
      technologies: app.technologies,
      supported: app.supported,
      sentence: words.appSentence(app),
      entry: place(app.entry),
    })),
    pages,
    shared: facts.shared.map((part) => ({
      id: part.key,
      appId: part.app,
      name: part.name,
      place: place(part.place),
      flowIds: flowsOf(({ starts }) => starts.some(({ shared }) => shared === part.key)),
    })),
    routes: routeList,
    flows: flowList,
    models: facts.models.map((model) => ({
      id: model.key,
      name: model.name,
      place: place(model.place) as CodePlace,
      fields: model.fields,
      routeIds: routeList.filter(({ models }) => models.includes(model.name)).map(({ id }) => id),
    })),
    roles: facts.roles.flatMap((role) => {
      const id = fileId(role.path);
      return id === undefined
        ? []
        : [
            {
              fileId: id,
              path: role.path,
              role: role.role,
              detail: words.roleDetail(role.reason),
              reason: words.roleReason(role),
              place: place(role.place),
            },
          ];
    }),
    limits,
  };
}

/* -------------------------------------------------------------------- Flow */

/** Checks keep what they call; everything else goes by what it is. */
function groupsOf(steps: readonly StepFact[]): FlowGroupKind[] {
  let inCheck = false;

  return steps.map(({ kind, depth }) => {
    if (depth === 0) {
      inCheck = kind === "check";
    }

    return inCheck ? "checks" : kind === "database" ? "database" : "work";
  });
}

const CAN_FAIL: ReadonlySet<StepFact["kind"]> = new Set(["database", "library", "outside"]);

function presentScreen(screen: ScreenFact, failed: boolean, place: Place): FlowEnding["screen"] {
  const effects = screen.effects.map((effect): ScreenEffect => ({
    kind: effect.kind,
    text: effect.text,
    fields: effect.names,
    certain: effect.certain,
    sentence: words.effectSentence(effect),
    place: place(effect.place),
  }));

  if (
    failed &&
    screen.gap === null &&
    !effects.some(({ kind }) => kind === "message" || kind === "go_to")
  ) {
    effects.unshift({
      kind: "nothing",
      text: null,
      fields: [],
      certain: true,
      sentence: words.NOT_TOLD,
      place: null,
    });
  }

  const gap = gapOf(screen.gap, null, place);
  // Ten places can show a message, but once is enough to say so.
  const sentences = [...new Set(effects.map(({ sentence }) => sentence))];
  return {
    sentence: sentences.join(" ") || (gap?.sentence ?? "Nothing visible happens on the page."),
    effects,
    gap,
  };
}

/**
 * Results from before every start was followed: another page, or another function, can do
 * something else with the answer. Nobody looked, so nothing is said.
 */
function notFollowed(starts: FlowFact["starts"]): WayFact[] {
  const workOf = ({ page, shared, steps }: FlowFact["starts"][number]) => {
    const last = steps.at(-1);
    return JSON.stringify([page, shared, last?.name, last?.place?.slice(0, 2)]);
  };
  const [first] = starts;
  const others = starts.flatMap((start, at) =>
    first && workOf(start) !== workOf(first) ? [at] : [],
  );
  return others.length === 0
    ? []
    : [{ starts: others, screens: [], offline: { effects: [], gap: "screen_unknown" } }];
}

function presentTarget(
  target: TargetFact,
  index: number,
  route: RouteFact | undefined,
  certain: boolean,
  starts: FlowFact["starts"],
  startStepIds: readonly string[],
  startSentence: string,
  request: FlowStep,
  project: ProjectFact,
  place: Place,
): FlowTarget {
  const id = `t${index + 1}`;
  const endingId = (at: number) => `${id}.e${at + 1}`;
  const stepId = (at: number) => `${id}.s${at + 1}`;
  const endings = route?.endings ?? [];
  const facts = route?.steps ?? [];
  const groups = groupsOf(facts);

  const steps = facts.map((step, at): FlowStep => {
    const failures = endings
      .map((ending, position) => ({ ending, position }))
      .filter(({ ending }) => !ending.ok && ending.steps.includes(at));
    const gap = gapOf(step.gap, step.place, place, project);
    const canFail = failures.length > 0 || CAN_FAIL.has(step.kind);
    return {
      id: stepId(at),
      kind: step.kind,
      group: groups[at] ?? "work",
      name: step.name,
      sentence: words.stepSentence(step),
      place: place(step.place),
      calledAt: place(step.at),
      depth: step.depth,
      sometimes: step.sometimes,
      fields: step.fields,
      ifItFails: canFail
        ? {
            sentence:
              failures.length === 0 && gap !== null
                ? gap.sentence
                : words.failureSentence(failures.map(({ ending }) => ending)),
            endingIds: failures.map(({ position }) => endingId(position)),
            gap: failures.length === 0 ? gap : null,
          }
        : null,
      gap,
    };
  });

  const answers = endings.map((ending: EndingFact, at): FlowEnding => ({
    id: endingId(at),
    kind: "answer",
    outcome: ending.ok ? "success" : "failure",
    status: ending.status,
    messages: ending.messages,
    otherMessages: ending.more,
    fields: ending.fields,
    sentence: words.endingSentence(ending),
    place: place(ending.place),
    errorHandler: place(ending.handler),
    stepIds: ending.steps.map(stepId),
    screen: presentScreen(
      target.screens[at] ?? { effects: [], gap: "screen_unknown" },
      !ending.ok,
      place,
    ),
  }));

  answers.push({
    id: endingId(answers.length),
    kind: "no_answer",
    outcome: "failure",
    status: null,
    messages: [],
    otherMessages: false,
    fields: [],
    sentence: words.OFFLINE,
    place: null,
    errorHandler: null,
    stepIds: [request.id],
    screen: presentScreen(target.offline, true, place),
  });

  const screensOf = ({ screens, offline }: WayFact) => [
    ...endings.map((ending, at) =>
      presentScreen(screens[at] ?? { effects: [], gap: offline.gap }, !ending.ok, place),
    ),
    presentScreen(offline, true, place),
  ];
  const otherScreens = (target.others ?? notFollowed(starts)).map((way) => ({
    startIds: way.starts.map((at) => `a${at + 1}`),
    screens: screensOf(way),
  }));

  const inGroup = (kind: FlowGroupKind) =>
    steps.filter((step) => step.group === kind).map((step) => step.id);
  const named = (ids: readonly string[]) =>
    unique(
      steps.filter((step) => ids.includes(step.id) && step.name !== "").map(({ name }) => name),
    );
  const box = (
    kind: FlowGroupKind,
    title: string,
    sentence: string,
    stepIds: string[],
    endingIds: string[] = [],
  ): FlowGroup => ({ kind, title, sentence, stepIds, endingIds });
  const checks = inGroup("checks");
  const work = inGroup("work");
  const database = inGroup("database");
  const good = answers.filter(({ outcome }) => outcome === "success");
  const bad = answers.filter(({ outcome, kind }) => outcome === "failure" && kind === "answer");
  const topChecks = steps.filter(({ kind, depth }) => kind === "check" && depth === 0);

  const boxes: FlowGroup[] = [
    box("page", "Page", startSentence, [...startStepIds]),
    box("request", "Request", request.sentence, [request.id]),
  ];

  if (checks.length > 0) {
    boxes.push(
      box(
        "checks",
        "Checks",
        `${words.counted(topChecks.length, "check")} first: ${words.someOf(topChecks.map(({ name }) => name || "a check"))}.`,
        checks,
      ),
    );
  }

  if (work.length > 0) {
    const [first] = steps.filter(({ kind }) => kind === "controller");
    boxes.push(
      box(
        "work",
        "Server work",
        first?.sentence ?? `The server runs ${words.someOf(named(work))}.`,
        work,
      ),
    );
  }

  if (database.length > 0) {
    boxes.push(
      box(
        "database",
        "Database",
        `The database is used: ${words.someOf(named(database))}.`,
        database,
      ),
    );
  }

  if (route !== undefined) {
    boxes.push(
      box(
        "answer",
        "Answer",
        `${words.counted(good.length, "way")} to succeed and ${words.counted(bad.length, "way")} to fail.`,
        [],
        answers.filter(({ kind }) => kind === "answer").map((ending) => ending.id),
      ),
    );
  }

  boxes.push(
    box(
      "screen",
      "Back on the page",
      good[0]?.screen.sentence ?? answers[0]?.screen.sentence ?? "",
      [],
      answers.map((ending) => ending.id),
    ),
  );

  return {
    id,
    routeId: route?.key ?? null,
    path: target.path,
    certainty: certain ? "certain" : "possible",
    sentence:
      route === undefined
        ? words.gapSentence(
            target.gap ?? "no_matching_route",
            project.reasons.find(({ code }) => code === target.gap)?.detail,
          )
        : `The server ${certain ? "receives" : "can receive"} it at ${route.method} ${route.path}.`,
    lock: route === undefined ? null : lockOf(route.lock, place),
    steps,
    endings: answers,
    otherScreens,
    groups: boxes,
    gap: gapOf(target.gap ?? route?.gap ?? null, route?.place ?? null, place, project),
  };
}

export interface FlowParts {
  project: ProjectFact;
  flow: FlowFact;
  /** The routes its targets name. */
  routes: readonly RouteFact[];
  /** The pages and shared parts its starts name. */
  pages: readonly PageFact[];
  shared: readonly SharedFact[];
}

export function presentFlow(identity: Identity, parts: FlowParts, fileId: FileIds): FlowDetail {
  const place = placer(fileId);
  const { flow, project } = parts;
  const routes = new Map(parts.routes.map((route) => [route.key, route]));
  const pages = new Map(parts.pages.map((page) => [page.key, page]));
  const shared = new Map(parts.shared.map((part) => [part.key, part]));

  const starts = flow.starts.map((start, index) => {
    const page = start.page === null ? undefined : pages.get(start.page);
    const part = start.shared === null ? undefined : shared.get(start.shared);
    return {
      id: `a${index + 1}`,
      pageId: page?.key ?? null,
      sharedId: part?.key ?? null,
      trigger: start.trigger,
      sentence:
        words.startSentence(start.trigger, page, part) +
        (start.sometimes ? " Only in some cases." : ""),
      // Results from before this was known do not have it.
      sometimes: start.sometimes ?? false,
      place: place(start.place),
      steps: start.steps.map((step, at): FlowStep => ({
        id: `a${index + 1}.s${at + 1}`,
        kind: step.kind,
        group: "page",
        name: step.name,
        sentence: words.stepSentence(step),
        place: place(step.place),
        calledAt: place(step.at),
        depth: step.depth,
        sometimes: step.sometimes,
        fields: step.fields,
        ifItFails: null,
        gap: gapOf(step.gap, step.place, place, project),
      })),
    };
  });

  const paths = pathsOf(flow);
  const sentence = requestSentence(flow);
  const request: FlowStep = {
    id: "request",
    kind: "request",
    group: "request",
    name: `${flow.method} ${paths[0] ?? "…"}`,
    sentence,
    place: place(flow.place),
    calledAt: null,
    depth: 0,
    sometimes: false,
    fields: flow.fields,
    ifItFails: null,
    gap: paths.length === 0 ? gapOf("path_unknown", flow.place, place) : null,
  };

  const [first] = starts;
  const targets = flow.targets.map((target, index) =>
    presentTarget(
      target,
      index,
      target.route === null ? undefined : routes.get(target.route),
      isSure(flow) || (flow.targets.length === 1 && target.route === null),
      flow.starts,
      first?.steps.map(({ id }) => id) ?? [],
      first?.sentence ?? words.gapSentence("start_unknown"),
      request,
      project,
      place,
    ),
  );

  request.ifItFails = {
    sentence: words.OFFLINE,
    endingIds: targets.flatMap(({ endings }) =>
      endings.filter(({ kind }) => kind === "no_answer").map(({ id }) => id),
    ),
    gap: null,
  };

  return {
    ...identity,
    id: flow.key,
    title: flowTitle(flow, routes),
    method: flow.method,
    paths,
    sentence,
    starts,
    request,
    fields: flow.fields,
    otherFields: flow.more,
    targets,
  };
}

/* -------------------------------------------------------------- Loose ends */

export interface LooseFacts {
  project: ProjectFact;
  routes: RouteOutline[];
  flows: FlowOutline[];
  forms: FormFact[];
}

const HARMLESS = new Set(["HEAD", "OPTIONS"]);

/** Requests that DevMirror could not follow may be the reason for a route without one. */
const isOpen = (flow: FlowOutline) =>
  flow.targets.some(({ gap }) => gap === "path_unknown" || gap === "limit_reached");

const wordsOf = (path: string) =>
  path
    .toLowerCase()
    .split("/")
    .filter((part) => part !== "" && !/[:*{}…]/.test(part))
    .map((part) => part.replace("?", ""));

/** A request that goes nowhere, but ends like this route: perhaps it is meant for it. */
function isMeantFor(route: RouteOutline, flow: FlowOutline): boolean {
  if (flow.method !== route.method && flow.method !== "ANY" && route.method !== "ALL") return false;
  const last = wordsOf(route.path).at(-1);
  return flow.targets.some(
    ({ gap, route: known, path }) =>
      known === null && gap !== null && (last === undefined || wordsOf(path).includes(last)),
  );
}

export function presentLooseEnds(facts: LooseFacts, fileId: FileIds): LooseEnd[] {
  const place = placer(fileId);
  const { project, flows, routes } = facts;
  const ends: LooseEnd[] = [];
  const add = (
    kind: LooseEnd["kind"],
    key: string,
    spot: Spot,
    sentence: string,
    reason: string,
    ids: Partial<Pick<LooseEnd, "pageId" | "flowId" | "routeId">>,
  ) => {
    const at = place(spot);
    if (at !== null) {
      ends.push({
        id: `${kind}:${key}`,
        kind,
        certainty: "possible",
        sentence,
        reason,
        place: at,
        pageId: null,
        flowId: null,
        routeId: null,
        ...ids,
      });
    }
  };

  for (const form of facts.forms) {
    add(
      "form_without_request",
      `${form.place[0]}:${form.name}`,
      form.place,
      `The form of ${form.name === "" ? "this page" : form.name} possibly never sends what the user typed.`,
      "Sending the form runs code that DevMirror followed to the end, and no request leaves the browser.",
      { pageId: form.page },
    );
  }

  const supported = project.apps.some((app) => app.kind === "backend" && app.supported);

  for (const flow of flows) {
    if (
      supported &&
      flow.targets.length > 0 &&
      flow.targets.every(({ gap }) => gap === "no_matching_route")
    ) {
      add(
        "request_without_route",
        flow.key,
        flow.place,
        `${flow.method} ${pathsOf(flow)[0] ?? ""} possibly has no route that answers it.`,
        "DevMirror compared it with every route it found on the server.",
        { flowId: flow.key },
      );
    }
  }

  const complete = !project.reasons.some(({ code }) => code === "limit_reached");
  const hasPages = project.apps.some((app) => app.kind === "frontend" && app.supported);
  const called = new Set(flows.flatMap(({ targets }) => targets.map(({ route }) => route)));

  // One request that could go anywhere is enough to say nothing about its method.
  const openMethods = new Set(flows.filter(isOpen).map(({ method }) => method));

  if (complete && hasPages) {
    for (const route of routes) {
      if (
        route.purpose === "api" &&
        !called.has(route.key) &&
        !HARMLESS.has(route.method) &&
        !openMethods.has(route.method) &&
        !openMethods.has("ANY") &&
        !flows.some((flow) => isMeantFor(route, flow))
      ) {
        add(
          "route_without_request",
          route.key,
          route.place,
          `${route.method} ${route.path} is possibly not used by any page of this project.`,
          "No request that DevMirror found goes there. Another app could still use it.",
          { routeId: route.key },
        );
      }
    }
  }

  return ends;
}

/* -------------------------------------------------------------- Start here */

export const START_RULE =
  "At most five files: where the server starts, where the pages are listed, then the page, the controller and the model that take part in the most requests.";

/**
 * The fixed rule: 1. the entry of the server, 2. the file that lists the pages,
 * 3. the page file, 4. the controller file and 5. the model file that take part
 * in the most flows. Ties go to the first path in the alphabet. A file is named
 * once, and a place without a file stays empty.
 */
export function startHere(
  facts: Pick<OverviewFacts, "project" | "pages" | "routes" | "flows" | "models">,
  fileId: FileIds,
): StartHereItem[] {
  const items: StartHereItem[] = [];
  const add = (path: string | undefined, role: StartHereItem["role"], reason: string) => {
    const id = path === undefined ? undefined : fileId(path);

    if (path !== undefined && id !== undefined && !items.some((item) => item.path === path)) {
      items.push({ order: items.length + 1, fileId: id, path, role, reason });
    }
  };

  const mostUsed = (uses: Iterable<string>): [path: string, count: number] | undefined => {
    const counts = new Map<string, number>();
    for (const path of uses) {
      counts.set(path, (counts.get(path) ?? 0) + 1);
    }
    return [...counts].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1))[0];
  };

  const routes = new Map(facts.routes.map((route) => [route.key, route]));
  // A route that can answer, but may not, is no reason to read a file first.
  const reached = facts.flows.map((flow) => ({
    flow,
    routes: known(
      isSure(flow) ? flow.targets.map(({ route }) => route) : [],
      new Set(routes.keys()),
    ).map((key) => routes.get(key) as RouteOutline),
  }));

  const server = facts.project.apps.find(({ kind, supported }) => kind === "backend" && supported);
  add(
    server?.entry?.[0],
    "other",
    "The server starts here. It shows which parts are connected, and in which order.",
  );
  const website = facts.project.apps.find(({ kind, list }) => kind === "frontend" && list !== null);
  add(website?.list?.[0], "other", "It lists the pages of the app and their addresses.");

  const pageOf = new Map(facts.pages.map((page) => [page.key, page.place?.[0]]));
  const page = mostUsed(
    facts.flows.flatMap(({ starts }) =>
      unique(
        starts
          .map(({ page: key }) => (key === null ? undefined : pageOf.get(key)))
          .filter((path): path is string => path !== undefined),
      ),
    ),
  );
  add(page?.[0], "page", `The page that takes part in the most requests: ${page?.[1] ?? 0}.`);

  const controller = mostUsed(
    reached.flatMap(({ routes: own }) =>
      unique(
        own
          .map((route) => controllerOf(route)?.place?.[0])
          .filter((path): path is string => path !== undefined),
      ),
    ),
  );
  add(
    controller?.[0],
    "controller",
    `Its functions answer the most requests of the pages: ${controller?.[1] ?? 0}.`,
  );

  const modelPath = new Map(facts.models.map((model) => [model.name, model.place[0]]));
  const model = mostUsed(
    reached.flatMap(({ routes: own }) =>
      unique(
        own
          .flatMap(modelsOf)
          .map((name) => modelPath.get(name))
          .filter((path): path is string => path !== undefined),
      ),
    ),
  );
  add(model?.[0], "model", `The data that the most requests use: ${model?.[1] ?? 0}.`);
  return items;
}
