import { CONTROL_CHARACTERS } from "./paths.js";
import {
  type AppFact,
  CODE_ROLES,
  EFFECT_KINDS,
  type FlowFact,
  type FlowFacts,
  GAP_CODES,
  LOGIN_STATES,
  type ModelFact,
  type PageFact,
  PROJECT_STATES,
  ROLE_REASONS,
  ROUTE_PURPOSES,
  type RoleFact,
  type RouteFact,
  STEP_KINDS,
  type ScreenFact,
  type SharedFact,
  type Spot,
  type StepFact,
  TRIGGERS,
} from "./facts.js";
import { isMessage, isRoleName, isSecretName } from "./texts.js";

/**
 * The limits of the flow facts, and the check of every one of them (ADR 0008).
 * The tracer shortens its facts to these limits with `fitFacts`. The worker
 * trusts nothing of that: `FactCollector` accepts a fact only if all of it is
 * exact, inside the limits, and about files and lines that the scan has seen.
 */

export const FACT_LIMITS = {
  apps: 20,
  evidence: 40,
  reasons: 12,
  pages: 400,
  shared: 200,
  routes: 1_500,
  models: 300,
  flows: 1_500,
  forms: 100,
  roles: 5_000,
  uses: 40_000,
  steps: 120,
  endings: 40,
  messages: 12,
  fields: 60,
  starts: 60,
  targets: 8,
  effects: 30,
  names: 40,
  technologies: 10,
  /** Characters of a name, and of a path. */
  name: 200,
  path: 400,
} as const;

/** One fact as JSON; a longer one is left out. */
export const MAX_FACT_BYTES = 200_000;
/** All facts of one scan as JSON. */
export const MAX_ALL_FACT_BYTES = 16_000_000;
const MAX_LEVEL = 60;

export const FACT_KINDS = [
  "project",
  "pages",
  "shared",
  "routes",
  "models",
  "flows",
  "forms",
  "roles",
  "uses",
  "end",
] as const;
export type FactKind = (typeof FACT_KINDS)[number];

/* ------------------------------------------------------------------ Texts */

/** A text of the source that is an address or a name: printable, short, not a secret. */
const isPlain = (value: unknown, max: number): value is string =>
  typeof value === "string" &&
  value.length <= max &&
  !CONTROL_CHARACTERS.test(value) &&
  Buffer.from(value, "utf8").toString("utf8") === value &&
  !isSecretName(value);

const isName = (value: unknown): value is string => isPlain(value, FACT_LIMITS.name);
const isAddress = (value: unknown): value is string => isPlain(value, FACT_LIMITS.path);
const isField = (value: unknown): value is string => isPlain(value, 100) && value !== "";
const isKey = (value: unknown, letter: string): value is string =>
  typeof value === "string" && value[0] === letter && /^[a-z][0-9a-f]{12}$/.test(value);

/* ----------------------------------------------------------------- Shapes */

type JsonRecord = Record<string, unknown>;
type Check = (value: unknown) => boolean;

/** Exactly these fields, each of them right. */
function hasShape(value: unknown, shape: Record<string, Check>): value is JsonRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as JsonRecord;
  const names = Object.keys(shape);
  return (
    Object.keys(record).length === names.length &&
    names.every((name) => Object.hasOwn(record, name) && (shape[name] as Check)(record[name]))
  );
}

const isBoolean: Check = (value) => typeof value === "boolean";
const oneOf = (list: readonly unknown[]): Check => list.includes.bind(list) as Check;
const orNull =
  (check: Check): Check =>
  (value) =>
    value === null || check(value);
const listOf =
  (check: Check, max: number): Check =>
  (value) =>
    Array.isArray(value) && value.length <= max && value.every(check);
const isCount: Check = (value) =>
  Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= 1_000_000;

const isGap = orNull(oneOf(GAP_CODES));
const isMethod: Check = (value) => typeof value === "string" && /^[A-Z]{1,20}$/.test(value);

/** Where the facts are about: how many lines each file has. */
export type FileLines = ReadonlyMap<string, number>;

export class FactCollector {
  readonly #lines: FileLines;
  readonly #facts: FlowFacts;
  readonly #keys = new Set<string>();
  /** Endings of each route, which a screen of a flow belongs to. */
  readonly #endings = new Map<string, number>();
  readonly #folders: ReadonlySet<string>;
  #at = -1;
  #bytes = 0;

  constructor(lines: FileLines) {
    this.#lines = lines;
    const folders = new Set([""]);
    for (const path of lines.keys()) {
      for (let end = path.lastIndexOf("/"); end > 0; end = path.lastIndexOf("/", end - 1)) {
        folders.add(path.slice(0, end));
      }
    }
    this.#folders = folders;
    this.#facts = emptyFacts({ state: "empty", reasons: [], evidence: [], apps: [] });
  }

  /** False if one of the rows is not acceptable. The kinds come in their order. */
  add(kind: unknown, rows: unknown): boolean {
    const at = FACT_KINDS.indexOf(kind as FactKind);
    if (at === -1 || at < this.#at || !Array.isArray(rows) || rows.length === 0) return false;
    // The first fact is what the project is.
    if (this.#at === -1 && at !== 0) return false;
    this.#at = at;
    const sizes = rows.map((row) => Buffer.byteLength(JSON.stringify(row) ?? ""));
    this.#bytes = sizes.reduce((sum, size) => sum + size, this.#bytes);
    return (
      this.#bytes <= MAX_ALL_FACT_BYTES &&
      sizes.every((size) => size <= MAX_FACT_BYTES) &&
      rows.every((row) => this.#row(kind as FactKind, row))
    );
  }

  /** Undefined if the facts did not come to their end. */
  finish(): FlowFacts | undefined {
    return this.#at === FACT_KINDS.length - 1 ? this.#facts : undefined;
  }

  #row(kind: FactKind, row: unknown): boolean {
    const facts = this.#facts;
    switch (kind) {
      case "project":
        if (this.#keys.has("project") || !this.#isProject(row)) return false;
        this.#keys.add("project");
        facts.project = row as unknown as FlowFacts["project"];
        for (const { key } of facts.project.apps) if (!this.#isNew(key)) return false;
        return true;
      case "pages":
        return this.#keep(facts.pages, this.#isPage(row), row, FACT_LIMITS.pages);
      case "shared":
        return this.#keep(facts.shared, this.#isShared(row), row, FACT_LIMITS.shared);
      case "routes": {
        if (!this.#keep(facts.routes, this.#isRoute(row), row, FACT_LIMITS.routes)) return false;
        const route = row as RouteFact;
        this.#endings.set(route.key, route.endings.length);
        return true;
      }
      case "models":
        return this.#keep(facts.models, this.#isModel(row), row, FACT_LIMITS.models);
      case "flows":
        return this.#keep(facts.flows, this.#isFlow(row), row, FACT_LIMITS.flows);
      case "forms":
        if (facts.forms.length >= FACT_LIMITS.forms || !this.#isForm(row)) return false;
        facts.forms.push(row as FlowFacts["forms"][number]);
        return true;
      case "roles": {
        if (facts.roles.length >= FACT_LIMITS.roles || !this.#isRole(row)) return false;
        const role = row as RoleFact;
        if (!this.#isNew(`role ${role.path}`)) return false;
        facts.roles.push(role);
        return true;
      }
      case "uses":
        if (facts.uses.length >= FACT_LIMITS.uses || !this.#isUse(row)) return false;
        facts.uses.push(row as FlowFacts["uses"][number]);
        return true;
      case "end": {
        const isEnd = hasShape(row, {
          untraced: isCount,
          totals: (totals) =>
            hasShape(totals, {
              pages: isCount,
              routes: isCount,
              models: isCount,
              flows: isCount,
              roles: isCount,
            }),
        });
        if (this.#keys.has("end") || !isEnd) return false;
        this.#keys.add("end");
        const { untraced, totals } = row as Pick<FlowFacts, "untraced" | "totals">;
        const names = ["pages", "routes", "models", "flows", "roles"] as const;
        if (names.some((name) => totals[name] < facts[name].length)) return false;
        facts.untraced = untraced;
        facts.totals = totals;
        return true;
      }
    }
  }

  #isNew(key: string): boolean {
    if (this.#keys.has(key)) return false;
    this.#keys.add(key);
    return true;
  }

  #keep<T extends { key: string }>(
    list: T[],
    isRight: boolean,
    row: unknown,
    max: number,
  ): boolean {
    if (!isRight || list.length >= max || !this.#isNew((row as T).key)) return false;
    list.push(row as T);
    return true;
  }

  /* ------------------------------------------------------ Each kind of fact */

  readonly #isSpot = (value: unknown): value is Spot => {
    if (!Array.isArray(value) || value.length !== 3) return false;
    const [path, start, end] = value as unknown[];
    const lines = typeof path === "string" ? this.#lines.get(path) : undefined;
    return (
      lines !== undefined &&
      Number.isInteger(start) &&
      Number.isInteger(end) &&
      (start as number) >= 1 &&
      (end as number) >= (start as number) &&
      (end as number) <= Math.max(lines, 1)
    );
  };

  readonly #isLock: Check = (value) =>
    hasShape(value, {
      login: oneOf(LOGIN_STATES),
      role: orNull(isRoleName),
      place: orNull(this.#isSpot),
    });

  readonly #isApp = (value: unknown) => this.#keys.has(value as string) && isKey(value, "a");
  readonly #isFolder: Check = (value) => this.#folders.has(value as string);

  #isProject(row: unknown): boolean {
    return hasShape(row, {
      state: oneOf(PROJECT_STATES),
      reasons: listOf(
        (reason) => hasShape(reason, { code: oneOf(GAP_CODES), detail: (it) => isPlain(it, 100) }),
        FACT_LIMITS.reasons,
      ),
      evidence: listOf(
        (one) =>
          hasShape(one, {
            technology: (it) => isPlain(it, 60) && it !== "",
            place: orNull(this.#isSpot),
          }),
        FACT_LIMITS.evidence,
      ),
      apps: listOf(
        (app) =>
          hasShape(app, {
            key: (key) => isKey(key, "a"),
            kind: oneOf(["frontend", "backend"]),
            name: isName,
            folder: this.#isFolder,
            technologies: listOf((it) => isPlain(it, 60) && it !== "", FACT_LIMITS.technologies),
            supported: isBoolean,
            entry: orNull(this.#isSpot),
            list: orNull(this.#isSpot),
          } satisfies Record<keyof AppFact, Check>),
        FACT_LIMITS.apps,
      ),
    });
  }

  #isPage(row: unknown): boolean {
    return hasShape(row, {
      key: (key) => isKey(key, "p"),
      app: this.#isApp,
      path: isAddress,
      name: isName,
      place: orNull(this.#isSpot),
      lock: this.#isLock,
    } satisfies Record<keyof PageFact, Check>);
  }

  #isShared(row: unknown): boolean {
    return hasShape(row, {
      key: (key) => isKey(key, "s"),
      app: this.#isApp,
      name: isName,
      place: orNull(this.#isSpot),
    } satisfies Record<keyof SharedFact, Check>);
  }

  readonly #isStep: Check = (value) =>
    hasShape(value, {
      kind: oneOf(STEP_KINDS),
      name: isName,
      place: orNull(this.#isSpot),
      at: orNull(this.#isSpot),
      depth: (depth) => isCount(depth) && (depth as number) <= MAX_LEVEL,
      sometimes: isBoolean,
      fields: listOf(isField, FACT_LIMITS.fields),
      gap: isGap,
    } satisfies Record<keyof StepFact, Check>);

  #isRoute(row: unknown): boolean {
    const steps = (row as Partial<RouteFact> | null)?.steps;
    const count = Array.isArray(steps) ? steps.length : 0;
    return hasShape(row, {
      key: (key) => isKey(key, "r"),
      app: this.#isApp,
      method: isMethod,
      path: isAddress,
      place: this.#isSpot,
      purpose: oneOf(ROUTE_PURPOSES),
      lock: this.#isLock,
      steps: listOf(this.#isStep, FACT_LIMITS.steps),
      endings: listOf(
        (ending) =>
          hasShape(ending, {
            status: orNull(
              (status) =>
                Number.isInteger(status) && (status as number) >= 100 && (status as number) <= 999,
            ),
            ok: isBoolean,
            messages: listOf(isMessage, FACT_LIMITS.messages),
            more: isBoolean,
            fields: listOf(isField, FACT_LIMITS.fields),
            place: orNull(this.#isSpot),
            handler: orNull(this.#isSpot),
            steps: listOf((step) => isCount(step) && (step as number) < count, FACT_LIMITS.steps),
          }),
        FACT_LIMITS.endings,
      ),
      gap: isGap,
    } satisfies Record<keyof RouteFact, Check>);
  }

  #isModel(row: unknown): boolean {
    return hasShape(row, {
      key: (key) => isKey(key, "m"),
      name: (name) => isName(name) && name !== "",
      place: this.#isSpot,
      fields: listOf(isField, FACT_LIMITS.fields),
    } satisfies Record<keyof ModelFact, Check>);
  }

  readonly #isScreen: Check = (value) =>
    hasShape(value, {
      effects: listOf(
        (effect) =>
          hasShape(effect, {
            kind: oneOf(EFFECT_KINDS),
            // A message is checked like the ones of the server. An address is one of the site.
            text: orNull((text) =>
              (effect as JsonRecord).kind === "message"
                ? isMessage(text)
                : (effect as JsonRecord).kind === "go_to" && isAddress(text),
            ),
            names: listOf(isField, FACT_LIMITS.names),
            certain: isBoolean,
            place: orNull(this.#isSpot),
          }),
        FACT_LIMITS.effects,
      ),
      gap: isGap,
    } satisfies Record<keyof ScreenFact, Check>);

  #isFlow(row: unknown): boolean {
    return hasShape(row, {
      key: (key) => isKey(key, "f"),
      app: this.#isApp,
      method: isMethod,
      name: isName,
      place: this.#isSpot,
      fields: listOf(isField, FACT_LIMITS.fields),
      more: isBoolean,
      starts: listOf(
        (start) =>
          hasShape(start, {
            page: orNull((key) => isKey(key, "p") && this.#keys.has(key)),
            shared: orNull((key) => isKey(key, "s") && this.#keys.has(key)),
            trigger: oneOf(TRIGGERS),
            place: orNull(this.#isSpot),
            sometimes: isBoolean,
            steps: listOf(this.#isStep, FACT_LIMITS.steps),
          }),
        FACT_LIMITS.starts,
      ),
      targets: listOf(
        (target) =>
          hasShape(target, {
            route: orNull((key) => this.#endings.has(key as string)),
            path: isAddress,
            gap: isGap,
            certain: isBoolean,
            // One for each ending of the route.
            screens: (screens) =>
              listOf(this.#isScreen, FACT_LIMITS.endings)(screens) &&
              (screens as unknown[]).length ===
                (this.#endings.get((target as JsonRecord).route as string) ?? 0),
            offline: this.#isScreen,
            others: listOf(
              (way) =>
                hasShape(way, {
                  starts: listOf(isCount, FACT_LIMITS.starts),
                  screens: (screens) =>
                    listOf(this.#isScreen, FACT_LIMITS.endings)(screens) &&
                    [0, this.#endings.get((target as JsonRecord).route as string) ?? 0].includes(
                      (screens as unknown[]).length,
                    ),
                  offline: this.#isScreen,
                }),
              FACT_LIMITS.starts,
            ),
          }),
        FACT_LIMITS.targets,
      ),
    } satisfies Record<keyof FlowFact, Check>);
  }

  #isForm(row: unknown): boolean {
    return hasShape(row, {
      page: orNull((key) => isKey(key, "p") && this.#keys.has(key)),
      name: isName,
      place: this.#isSpot,
    });
  }

  #isRole(row: unknown): boolean {
    return hasShape(row, {
      path: (path) => this.#lines.has(path as string),
      role: oneOf(CODE_ROLES),
      reason: oneOf(ROLE_REASONS),
      about: isAddress,
      place: orNull(this.#isSpot),
    } satisfies Record<keyof RoleFact, Check>);
  }

  #isUse(row: unknown): boolean {
    const isEnd: Check = (value) =>
      Array.isArray(value) &&
      value.length === 2 &&
      this.#lines.has(value[0] as string) &&
      isName(value[1]);
    return hasShape(row, { from: isEnd, to: isEnd });
  }
}

/* --------------------------------------------------------------- The tracer */

export const emptyFacts = (project: FlowFacts["project"]): FlowFacts => ({
  project,
  pages: [],
  shared: [],
  routes: [],
  models: [],
  flows: [],
  forms: [],
  roles: [],
  uses: [],
  untraced: 0,
  totals: { pages: 0, routes: 0, models: 0, flows: 0, roles: 0 },
});

/** What is said when tracing did not come to an end. */
export const unfinishedFacts = (): FlowFacts =>
  emptyFacts({
    state: "partial",
    reasons: [{ code: "limit_reached", detail: "trace" }],
    evidence: [],
    apps: [],
  });

/** Facts as rows of a kind, each kind in the order in which they are checked. */
export function* rowsOf(facts: FlowFacts): Generator<{ kind: FactKind; row: unknown }> {
  yield { kind: "project", row: facts.project };
  for (const kind of FACT_KINDS) {
    if (kind === "project" || kind === "end") continue;
    for (const row of facts[kind]) yield { kind, row };
  }
  yield { kind: "end", row: { untraced: facts.untraced, totals: facts.totals } };
}

const withoutOthers = (flow: FlowFact): FlowFact => ({
  ...flow,
  targets: flow.targets.map((target) => ({
    ...target,
    others: target.others.map(({ starts }) => ({
      starts,
      screens: [],
      offline: { effects: [], gap: "limit_reached" as const },
    })),
  })),
});

/**
 * Shortens the facts to the limits and drops what the worker would refuse, so
 * that one strange name never costs the whole answer. Says so in the reasons.
 */
export function fitFacts(facts: FlowFacts, lines: FileLines): FlowFacts {
  const cut = new Set<string>();
  const take = <T>(list: readonly T[], max: number, name: string): T[] => {
    if (list.length > max) cut.add(name);
    return list.slice(0, max);
  };
  const names = (list: readonly string[], max: number) => list.filter(isField).slice(0, max);
  const text = (value: string) => (isName(value) ? value : "");
  const clean = (step: StepFact): StepFact => ({
    ...step,
    name: text(step.name),
    depth: Math.min(step.depth, MAX_LEVEL),
    fields: names(step.fields, FACT_LIMITS.fields),
  });
  const screen = ({ effects, gap }: ScreenFact): ScreenFact => ({
    gap,
    effects: effects.slice(0, FACT_LIMITS.effects).map((effect) => ({
      ...effect,
      text:
        effect.kind === "message"
          ? effect.text
          : effect.text && isAddress(effect.text)
            ? effect.text
            : null,
      names: names(effect.names, FACT_LIMITS.names),
    })),
  });
  const routes = facts.routes.map((route): RouteFact => {
    const steps = take(route.steps, FACT_LIMITS.steps, "code").map(clean);
    return {
      ...route,
      steps,
      endings: take(route.endings, FACT_LIMITS.endings, "code").map((ending) => ({
        ...ending,
        messages: ending.messages.slice(0, FACT_LIMITS.messages),
        more: ending.more || ending.messages.length > FACT_LIMITS.messages,
        fields: names(ending.fields, FACT_LIMITS.fields),
        steps: ending.steps.filter((step) => step < steps.length),
      })),
    };
  });
  const flows = facts.flows.map((flow): FlowFact => ({
    ...flow,
    name: text(flow.name),
    fields: names(flow.fields, FACT_LIMITS.fields),
    starts: take(flow.starts, FACT_LIMITS.starts, "code").map((start) => ({
      ...start,
      steps: start.steps.slice(-FACT_LIMITS.steps).map(clean),
    })),
    targets: flow.targets.slice(0, FACT_LIMITS.targets).map((target) => ({
      ...target,
      screens: target.screens.slice(0, FACT_LIMITS.endings).map(screen),
      offline: screen(target.offline),
      others: target.others.slice(0, FACT_LIMITS.starts).map((way) => ({
        starts: way.starts.filter((at) => at < FACT_LIMITS.starts),
        screens: way.screens.slice(0, FACT_LIMITS.endings).map(screen),
        offline: screen(way.offline),
      })),
    })),
  }));
  // The other pages can make a row too long. Then they are not followed, but the request stays.
  const short = flows.map((flow) =>
    Buffer.byteLength(JSON.stringify(flow)) <= MAX_FACT_BYTES ? flow : withoutOthers(flow),
  );
  const fitted: FlowFacts = {
    ...facts,
    routes,
    flows: short,
    models: facts.models.map((model) => ({
      ...model,
      fields: names(model.fields, FACT_LIMITS.fields),
    })),
    project: {
      ...facts.project,
      apps: facts.project.apps.map((app) => ({ ...app, name: text(app.name) })),
    },
  };

  // Everything goes through the same check as in the worker, row by row.
  const check = new FactCollector(lines);
  const kept = emptyFacts(fitted.project);
  if (!check.add("project", [fitted.project])) return unfinishedFacts();
  for (const { kind, row } of rowsOf(fitted)) {
    if (kind === "project" || kind === "end") continue;
    const isShort = kind === "uses" || Buffer.byteLength(JSON.stringify(row)) <= MAX_FACT_BYTES;
    if (isShort && check.add(kind, [row])) (kept[kind] as unknown[]).push(row);
    else
      cut.add(
        ["pages", "routes", "models", "flows", "roles", "uses"].includes(kind) ? kind : "code",
      );
  }

  const known = new Set(
    fitted.project.reasons
      .filter(({ code }) => code === "limit_reached")
      .map(({ detail }) => detail),
  );
  const added = [...cut].filter((detail) => !known.has(detail));
  return {
    ...kept,
    untraced: Math.min(facts.untraced, 1_000_000),
    totals: {
      pages: Math.max(facts.totals.pages, kept.pages.length),
      routes: Math.max(facts.totals.routes, kept.routes.length),
      models: Math.max(facts.totals.models, kept.models.length),
      flows: Math.max(facts.totals.flows, kept.flows.length),
      roles: Math.max(facts.totals.roles, kept.roles.length),
    },
    project: {
      ...fitted.project,
      state:
        added.length > 0 && fitted.project.state === "ready" ? "partial" : fitted.project.state,
      reasons: [
        ...fitted.project.reasons,
        ...added.map((detail) => ({ code: "limit_reached" as const, detail })),
      ].slice(0, FACT_LIMITS.reasons),
    },
  };
}
