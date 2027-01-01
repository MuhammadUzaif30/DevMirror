import type {
  AppFact,
  EffectFact,
  EndingFact,
  FlowFact,
  FlowFacts,
  GapCode,
  LockFact,
  ModelFact,
  PageFact,
  RoleFact,
  RouteFact,
  ScreenFact,
  SharedFact,
  Spot,
  StartFact,
  StepFact,
  StepKind,
  UseFact,
} from "../../src/scanner/facts.js";
import { flowKey, modelKey, pageKey, routeKey, sharedKey } from "../../src/scanner/keys.js";

/**
 * A short way to write down what a person found by reading the code. The files
 * thumbify.ts and medislot.ts were traced by hand with it, before the analysis
 * existed. Places are "path:line" or "path:first-last".
 */
export function spot(text: string): Spot {
  const match = /^(.+):(\d+)(?:-(\d+))?$/.exec(text);

  if (match === null) {
    throw new Error(`not a place: ${text}`);
  }

  const [, path = "", first = "", last] = match;
  return [path, Number(first), Number(last ?? first)];
}

const spotOrNull = (text: string | null | undefined) =>
  text === null || text === undefined ? null : spot(text);

export interface Step extends StepFact {
  label: string;
}

/** The step without the label, which is only for the traces themselves. */
function plain(step: Step): StepFact {
  const { kind, name, place, at, depth, sometimes, fields, gap } = step;
  return { kind, name, place, at, depth, sometimes, fields, gap };
}

interface StepOptions {
  /** To refer to it from an ending. The name is used otherwise. */
  as?: string;
  depth?: number;
  sometimes?: boolean;
  fields?: string[];
  gap?: GapCode;
}

const make =
  (kind: StepKind) =>
  (name: string, place: string | null, at?: string | null, options: StepOptions = {}): Step => ({
    label: options.as ?? name,
    kind,
    name,
    place: spotOrNull(place),
    at: spotOrNull(at),
    depth: options.depth ?? (["check", "controller"].includes(kind) ? 0 : 1),
    sometimes: options.sometimes ?? false,
    fields: options.fields ?? [],
    gap: options.gap ?? null,
  });

export const check = make("check");
export const controller = make("controller");
export const service = make("service");
export const component = make("component");
export const browser = make("browser_function");
const call = (kind: StepKind) => {
  const step = make(kind);
  return (name: string, place: string, options: StepOptions = {}) =>
    step(name, place, null, options);
};
export const database = call("database");
export const library = call("library");
export const outside = call("outside");

interface Ending extends Omit<EndingFact, "steps"> {
  labels: string[];
}

/** `message`: null for none, an array for "one of these". */
export function answer(
  status: number | null,
  message: string | string[] | null,
  place: string,
  labels: string[],
  options: { fields?: string[]; more?: boolean; handler?: string; ok?: boolean } = {},
): Ending {
  return {
    status,
    ok: options.ok ?? (status !== null && status < 400),
    messages: message === null ? [] : typeof message === "string" ? [message] : message,
    more: options.more ?? false,
    fields: options.fields ?? ["message"],
    place: spot(place),
    handler: spotOrNull(options.handler),
    labels,
  };
}

export const effect = (
  kind: EffectFact["kind"],
  place: string | null,
  options: Partial<Pick<EffectFact, "text" | "names" | "certain">> = {},
): EffectFact => ({
  kind,
  text: null,
  names: [],
  certain: true,
  ...options,
  place: spotOrNull(place),
});

export const screen = (...effects: EffectFact[]): ScreenFact => ({ effects, gap: null });

export const open: LockFact = { login: "not_required", role: null, place: null };
export const locked = (place: string, role: string | null = null): LockFact => ({
  login: "required",
  role,
  place: spot(place),
});

/** What the page does: `screens` gets every ending of the route. */
type Screens = (ending: EndingFact, route: RouteFact) => ScreenFact;

/** Starts after which the page does something else with the answer than after the first one. */
export interface Way {
  starts: number[];
  screens: Screens;
  offline: ScreenFact;
}

interface Start {
  /** The address of the page, or the name of the shared part. */
  page?: string;
  shared?: string;
  trigger: StartFact["trigger"];
  place: string;
  sometimes?: boolean;
  /** After the page itself. */
  steps?: Step[];
}

export class Trace {
  readonly pages: PageFact[] = [];
  readonly shared: SharedFact[] = [];
  readonly routes: RouteFact[] = [];
  readonly models: ModelFact[] = [];
  readonly flows: FlowFact[] = [];
  readonly roles: RoleFact[] = [];
  readonly uses: UseFact[] = [];

  constructor(readonly apps: AppFact[]) {}

  page(app: string, path: string, name: string, place: string | null, lock = open): void {
    this.pages.push({
      key: pageKey(app, path, name),
      app,
      path,
      name,
      place: spotOrNull(place),
      lock,
    });
  }

  part(app: string, name: string, place: string): void {
    const at = spot(place);
    this.shared.push({ key: sharedKey(app, at[0], name), app, name, place: at });
  }

  model(name: string, place: string, fields: string[]): void {
    const at = spot(place);
    this.models.push({ key: modelKey(at[0], name), name, place: at, fields });
  }

  route(
    app: string,
    method: string,
    path: string,
    place: string,
    lock: LockFact,
    steps: Step[],
    endings: Ending[],
    purpose: RouteFact["purpose"] = "api",
  ): void {
    const labels = steps.map(({ label }) => label);
    this.routes.push({
      key: routeKey(app, method, path),
      app,
      method,
      path,
      place: spot(place),
      purpose,
      lock,
      steps: steps.map(plain),
      endings: endings.map(({ labels: own, ...ending }) => ({
        ...ending,
        steps: own
          .flatMap((label) => {
            const found = labels.flatMap((name, at) => (name === label ? [at] : []));
            if (found.length === 0) {
              throw new Error(`${method} ${path}: no step ${label}`);
            }
            return found;
          })
          .sort((a, b) => a - b),
      })),
      gap: null,
    });
  }

  flow(
    app: string,
    method: string,
    name: string,
    place: string,
    fields: string[],
    starts: Start[],
    targets: string[],
    screens: Screens,
    offline: ScreenFact,
    options: { more?: boolean; gap?: GapCode; ways?: Way[] } = {},
  ): void {
    const at = spot(place);
    const routes = targets.map((path) =>
      this.routes.find(
        (route) => route.method === method && matches(route.path, path) && route.purpose === "api",
      ),
    );
    this.flows.push({
      key: flowKey(at[0], name, method, targets),
      app,
      method,
      name,
      place: at,
      fields,
      more: options.more ?? false,
      starts: starts.map((start) => this.#start(app, start)),
      targets:
        targets.length === 0
          ? [
              {
                route: null,
                path: "",
                gap: options.gap ?? "path_unknown",
                certain: false,
                screens: [],
                offline,
                others: [],
              },
            ]
          : targets.map((path, index) => {
              const route = routes[index];
              return {
                route: route?.key ?? null,
                path,
                gap: route === undefined ? (options.gap ?? "no_matching_route") : null,
                certain: targets.length === 1,
                screens: route?.endings.map((ending) => screens(ending, route)) ?? [],
                offline,
                others: (options.ways ?? []).map((way) => ({
                  starts: way.starts,
                  screens: route?.endings.map((ending) => way.screens(ending, route)) ?? [],
                  offline: way.offline,
                })),
              };
            }),
    });
  }

  #start(
    app: string,
    { page, shared, trigger, place, sometimes = false, steps = [] }: Start,
  ): StartFact {
    const own = this.pages.find((fact) => fact.app === app && fact.path === page);
    const part = this.shared.find((fact) => fact.app === app && fact.name === shared);
    const first = own ?? part;

    if (first === undefined) {
      throw new Error(`no page ${page ?? shared}`);
    }

    return {
      page: own?.key ?? null,
      shared: own === undefined ? (part?.key ?? null) : null,
      trigger,
      place: spot(place),
      sometimes,
      steps: [
        {
          kind: own === undefined ? "shared_part" : "page",
          name: first.name,
          place: first.place,
          at: null,
          depth: 0,
          sometimes: false,
          fields: [],
          gap: null,
        },
        ...steps.map((step, index) => ({ ...plain(step), depth: index + 1 })),
      ],
    };
  }

  role(role: RoleFact["role"], reason: RoleFact["reason"], about: string, ...paths: string[]) {
    for (const path of paths) {
      this.roles.push({ path, role, reason, about, place: null });
    }
  }

  /** `from` uses `to`: "path#function", or only a path for code outside of functions. */
  use(from: string, to: string): void {
    const end = (text: string): [string, string] => {
      const [path = "", symbol = ""] = text.split("#");
      return [path, symbol];
    };
    this.uses.push({ from: end(from), to: end(to) });
  }

  facts(rest: Pick<FlowFacts, "project" | "forms">): FlowFacts {
    const { pages, shared, routes, models, flows, roles, uses } = this;
    return {
      ...rest,
      pages,
      shared,
      routes,
      models,
      flows,
      roles: [...roles].sort((a, b) => (a.path < b.path ? -1 : 1)),
      uses,
      untraced: 0,
      totals: {
        pages: pages.length,
        routes: routes.length,
        models: models.length,
        flows: flows.length,
        roles: roles.length,
      },
    };
  }
}

/** "/doctors/:id" and "/doctors/…" are the same address. */
export function matches(route: string, path: string): boolean {
  const a = route.split("/");
  const b = path.split("/");
  return (
    a.length === b.length &&
    a.every((part, at) => (part.startsWith(":") ? (b[at] ?? "") !== "" : part === b[at]))
  );
}
