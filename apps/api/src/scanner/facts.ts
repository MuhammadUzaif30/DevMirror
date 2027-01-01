/**
 * What the flow analysis may tell the rest of the system: names, places, paths,
 * and the few texts that ADR 0008 allows. The scanner makes these facts, the
 * worker checks them again (factcheck.ts), and the API turns them into sentences.
 */

/** Lines of a file, 1-based and inclusive. */
export type Spot = readonly [path: string, startLine: number, endLine: number];

export const STEP_KINDS = [
  "page",
  "shared_part",
  "component",
  "browser_function",
  "check",
  "controller",
  "service",
  "database",
  "library",
  "outside",
] as const;
export type StepKind = (typeof STEP_KINDS)[number];

export const GAP_CODES = [
  "unsupported_backend",
  "unsupported_framework",
  "no_backend",
  "path_unknown",
  "outside_request",
  "no_matching_route",
  "start_unknown",
  "handler_unknown",
  "check_unknown",
  "no_answer",
  "error_not_caught",
  "screen_unknown",
  "checked_before",
  "dynamic_code",
  "limit_reached",
] as const;
export type GapCode = (typeof GAP_CODES)[number];

export interface StepFact {
  kind: StepKind;
  /** "" for a function without a name. */
  name: string;
  /** Where it is written; for a call to a package or the database, the call. */
  place: Spot | null;
  /** Where it is called or registered. */
  at: Spot | null;
  depth: number;
  sometimes: boolean;
  fields: string[];
  gap: GapCode | null;
}

export interface EndingFact {
  /** Null if it is only known at runtime. */
  status: number | null;
  ok: boolean;
  messages: string[];
  /** There can be other messages. */
  more: boolean;
  fields: string[];
  /** The line that decides on this ending. */
  place: Spot | null;
  /** The error handler that sends it, if an error leads to it. */
  handler: Spot | null;
  /** Positions of the steps that can lead here. */
  steps: number[];
}

export const LOGIN_STATES = ["required", "not_required", "unknown"] as const;

export interface LockFact {
  login: (typeof LOGIN_STATES)[number];
  role: string | null;
  place: Spot | null;
}

export const ROUTE_PURPOSES = ["api", "webhook", "health", "website"] as const;

export interface RouteFact {
  key: string;
  app: string;
  method: string;
  path: string;
  place: Spot;
  purpose: (typeof ROUTE_PURPOSES)[number];
  lock: LockFact;
  steps: StepFact[];
  endings: EndingFact[];
  gap: GapCode | null;
}

export interface PageFact {
  key: string;
  app: string;
  path: string;
  name: string;
  place: Spot | null;
  lock: LockFact;
}

export interface SharedFact {
  key: string;
  app: string;
  name: string;
  place: Spot | null;
}

export interface ModelFact {
  key: string;
  name: string;
  place: Spot;
  fields: string[];
}

export const EFFECT_KINDS = ["message", "go_to", "update", "reload"] as const;

export interface EffectFact {
  kind: (typeof EFFECT_KINDS)[number];
  text: string | null;
  names: string[];
  certain: boolean;
  place: Spot | null;
}

export interface ScreenFact {
  effects: EffectFact[];
  gap: GapCode | null;
}

export const TRIGGERS = ["load", "click", "submit", "change", "timer", "other"] as const;

export interface StartFact {
  page: string | null;
  shared: string | null;
  trigger: (typeof TRIGGERS)[number];
  place: Spot | null;
  /** Of a request that leaves when the page opens: only if something else is so. */
  sometimes: boolean;
  steps: StepFact[];
}

export interface TargetFact {
  route: string | null;
  path: string;
  gap: GapCode | null;
  /** False if the address of the server is not known, and only the end of the path fits. */
  certain: boolean;
  /** One for every ending of the route, in the same order. */
  screens: ScreenFact[];
  /** When the server cannot be reached. */
  offline: ScreenFact;
  /** Starts after which the page does something else with the answer than after the first one. */
  others: WayFact[];
}

export interface WayFact {
  /** Their positions in the list of starts. */
  starts: number[];
  /** As above. Empty: they were not followed. */
  screens: ScreenFact[];
  offline: ScreenFact;
}

export interface FlowFact {
  key: string;
  app: string;
  method: string;
  /** The function that sends the request; "" for code outside of a named function. */
  name: string;
  place: Spot;
  fields: string[];
  more: boolean;
  starts: StartFact[];
  targets: TargetFact[];
}

export interface AppFact {
  key: string;
  kind: "frontend" | "backend";
  name: string;
  folder: string;
  technologies: string[];
  supported: boolean;
  entry: Spot | null;
  /** Where a frontend lists its pages. */
  list: Spot | null;
}

export interface EvidenceFact {
  technology: string;
  place: Spot | null;
}

export const PROJECT_STATES = ["ready", "partial", "unsupported", "empty"] as const;

export interface ReasonFact {
  code: GapCode;
  /** A technology, or the name of a limit. */
  detail: string;
}

export interface ProjectFact {
  state: (typeof PROJECT_STATES)[number];
  reasons: ReasonFact[];
  evidence: EvidenceFact[];
  apps: AppFact[];
}

export const CODE_ROLES = [
  "page",
  "api_route",
  "check",
  "controller",
  "service",
  "model",
  "shared",
  "test",
  "other",
] as const;
export type CodeRole = (typeof CODE_ROLES)[number];

/** Why a file has its role. `about` completes the sentence. */
export const ROLE_REASONS = [
  "shown_at",
  "registers_routes",
  "runs_before_route",
  "handles_errors",
  "answers_route",
  "called_by_controller",
  "database_work",
  "defines_model",
  "on_every_page",
  "used_by_pages",
  "test_name",
  "test_library",
  "starts_app",
  "component",
  "hook",
  "sends_requests",
  "schema",
  "settings",
  "helper",
  "not_reached",
] as const;

export interface RoleFact {
  path: string;
  role: CodeRole;
  reason: (typeof ROLE_REASONS)[number];
  about: string;
  place: Spot | null;
}

/** A form that shows something was sent, although no request leaves. */
export interface FormFact {
  page: string | null;
  name: string;
  place: Spot;
}

/** `from` uses `to`. "" stands for the file as a whole. */
export interface UseFact {
  from: readonly [path: string, symbol: string];
  to: readonly [path: string, symbol: string];
}

export interface FlowFacts {
  project: ProjectFact;
  pages: PageFact[];
  shared: SharedFact[];
  routes: RouteFact[];
  models: ModelFact[];
  flows: FlowFact[];
  forms: FormFact[];
  roles: RoleFact[];
  uses: UseFact[];
  /** Code that could be reached but not followed. */
  untraced: number;
  /** What was found before a limit cut the lists. */
  totals: { pages: number; routes: number; models: number; flows: number; roles: number };
}
