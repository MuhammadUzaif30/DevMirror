/**
 * What DevMirror understands about a MERN project (Phase 6B). The guide with
 * examples is docs/contract/README.md. Later changes only add fields or codes.
 */

/** Lines of a file in the analysed commit, 1-based and inclusive. */
export interface CodePlace {
  fileId: string;
  path: string;
  startLine: number;
  endLine: number;
}

/** Why something could not be traced. New codes may be added: show `sentence` for all of them. */
export type FlowGapCode =
  /** The backend is not written in JavaScript or TypeScript, or does not use Express. */
  | "unsupported_backend"
  | "unsupported_framework"
  /** The repository has no server that could answer. */
  | "no_backend"
  /** The address of the request is only known when the app runs. */
  | "path_unknown"
  /** The request goes to another website. */
  | "outside_request"
  /** No route of this project matches. */
  | "no_matching_route"
  /** It was not possible to see which page starts this request. */
  | "start_unknown"
  /** The function that handles the route could not be found. */
  | "handler_unknown"
  /** A check comes from somewhere that could not be followed. */
  | "check_unknown"
  /** At least one way through the code sends no answer. */
  | "no_answer"
  /** An error here is not caught, so no answer is sent (Express 4). */
  | "error_not_caught"
  /** It was not possible to see what the user sees. */
  | "screen_unknown"
  /** The page itself has asked for what is missing here, so it never gets this answer. */
  | "checked_before"
  /** The code depends on values that are only known when the app runs. */
  | "dynamic_code"
  /** A limit of the analysis was reached. */
  | "limit_reached";

export interface FlowGap {
  code: FlowGapCode;
  sentence: string;
  place: CodePlace | null;
}

/* ---------------------------------------------------------------- Overview */

export type ProjectState =
  /** Everything below is filled in. */
  | "ready"
  /** Filled in, but limits left something out: see `reasons`. */
  | "partial"
  /** Not a project that flows can be traced in: see `reasons`. The folder map still works. */
  | "unsupported"
  /** No JavaScript or TypeScript was found. */
  | "empty";

export interface ProjectEvidence {
  /** "React", "Express", "Mongoose", "Spring Boot"… */
  technology: string;
  sentence: string;
  place: CodePlace | null;
}

export interface ProjectApp {
  id: string;
  kind: "frontend" | "backend";
  name: string;
  /** "" is the root of the repository. */
  folder: string;
  technologies: string[];
  supported: boolean;
  sentence: string;
  /** Where the app starts. */
  entry: CodePlace | null;
}

export type CodeRole =
  "page" | "api_route" | "check" | "controller" | "service" | "model" | "shared" | "test" | "other";

export interface FileRole {
  fileId: string;
  path: string;
  role: CodeRole;
  /** A second word for the role: "component", "hook", "error handler", "configuration"… */
  detail: string | null;
  /** Why it has this role. */
  reason: string;
  place: CodePlace | null;
}

export interface AccessLock {
  /** `partly` (pages only): it opens without a login, but some of its requests need one. */
  login: "required" | "partly" | "not_required" | "unknown";
  /** The role the code asks for: "admin". Null if any account will do. */
  role: string | null;
  sentence: string;
  /** The check, or the component that guards the page. */
  place: CodePlace | null;
}

export interface PageSummary {
  id: string;
  appId: string;
  /** The pattern from React Router: "/doctors/:id", or "*" for everything else. */
  path: string;
  /** The component. */
  name: string;
  place: CodePlace | null;
  lock: AccessLock;
  sentence: string;
  /** Requests this page can start, not counting shared parts. */
  flowIds: string[];
}

/** UI that is on every page of its app, such as a navigation bar. */
export interface SharedPart {
  id: string;
  appId: string;
  name: string;
  place: CodePlace | null;
  flowIds: string[];
}

export interface RouteCheck {
  name: string;
  place: CodePlace | null;
  sentence: string;
}

export interface RouteSummary {
  id: string;
  appId: string;
  method: string;
  path: string;
  /** Where the route is registered. */
  place: CodePlace;
  /** `webhook` and `health` are called by other systems, never by a page. */
  purpose: "api" | "webhook" | "health" | "website";
  lock: AccessLock;
  checks: RouteCheck[];
  controller: { name: string; place: CodePlace | null } | null;
  /** Names of the models it uses. */
  models: string[];
  /** Requests that surely go here. */
  flowIds: string[];
  /** Requests that go here or somewhere else. Never show or count them like the others. */
  possibleFlowIds: string[];
  gap: FlowGap | null;
}

export interface ModelSummary {
  id: string;
  name: string;
  place: CodePlace;
  fields: string[];
  routeIds: string[];
}

export interface FlowSummary {
  id: string;
  title: string;
  method: string;
  /** Every address it can go to. "…" stands for a part that is only known at runtime. */
  paths: string[];
  sentence: string;
  /** The function that sends it, or null for code outside of a named function. */
  functionName: string | null;
  place: CodePlace;
  pageIds: string[];
  sharedIds: string[];
  /** The route that surely answers: one or none. */
  routeIds: string[];
  /** Routes that can answer, if it is not certain which one does. */
  possibleRouteIds: string[];
  /** Null if at least one route was found and followed. */
  gap: FlowGap | null;
}

/** Lists that were cut. `total` counts what was found. */
export interface OverviewLimit {
  list: "pages" | "routes" | "flows" | "models" | "roles";
  shown: number;
  total: number;
}

export interface ProjectOverview {
  analysisId: string;
  commitSha: string;
  state: ProjectState;
  /** "A MERN project: React, Express and Mongoose." */
  sentence: string;
  /** Why the state is not `ready`. */
  reasons: FlowGap[];
  evidence: ProjectEvidence[];
  apps: ProjectApp[];
  pages: PageSummary[];
  shared: SharedPart[];
  routes: RouteSummary[];
  flows: FlowSummary[];
  models: ModelSummary[];
  roles: FileRole[];
  limits: OverviewLimit[];
}

/* -------------------------------------------------------------------- Flow */

/** The boxes of the Simple view, in the order of a request. */
export type FlowGroupKind =
  "page" | "request" | "checks" | "work" | "database" | "answer" | "screen";

export type FlowStepKind =
  | "page"
  | "shared_part"
  | "component"
  /** A function in the browser. */
  | "browser_function"
  | "request"
  | "route"
  | "check"
  | "controller"
  /** A function the controller or a check calls. */
  | "service"
  | "database"
  /** A call to an installed package or to Node.js that can fail. */
  | "library"
  /** A call to another company's service. */
  | "outside";

export interface FlowFailure {
  sentence: string;
  /** Endings of the same target that this step can lead to. */
  endingIds: string[];
  gap: FlowGap | null;
}

export interface FlowStep {
  id: string;
  kind: FlowStepKind;
  group: FlowGroupKind;
  name: string;
  sentence: string;
  /** Where it is written. For a call to a package: the call. */
  place: CodePlace | null;
  /** Where it is called or registered, if that is somewhere else. */
  calledAt: CodePlace | null;
  /** 0 for the controller and the checks, 1 for what they call, and so on. */
  depth: number;
  /** Only runs in some cases. */
  sometimes: boolean;
  /** Names of the data fields that go into it. Never values. */
  fields: string[];
  /** Null if nothing here can fail on its own. */
  ifItFails: FlowFailure | null;
  gap: FlowGap | null;
}

export type FlowTrigger = "load" | "click" | "submit" | "change" | "timer" | "other";

/** One way a user, or the page itself, starts this request. */
export interface FlowStart {
  id: string;
  pageId: string | null;
  sharedId: string | null;
  trigger: FlowTrigger;
  sentence: string;
  /** Only when a page opens: the request is not sent every time. */
  sometimes: boolean;
  /** Where the button, form or effect is. */
  place: CodePlace | null;
  /** From the page to the function that sends the request. */
  steps: FlowStep[];
}

export type ScreenEffectKind =
  /** A message is shown. `text` is null if it is only known at runtime. */
  | "message"
  /** Another page or website opens. `text` is the path, or null. */
  | "go_to"
  /** Something on the page changes. `fields` names it. */
  | "update"
  /** The page asks the server again. */
  | "reload"
  /** The user is not told. */
  | "nothing";

export interface ScreenEffect {
  kind: ScreenEffectKind;
  text: string | null;
  fields: string[];
  /** False if it only happens in some cases, or if the text can also be another one. */
  certain: boolean;
  sentence: string;
  place: CodePlace | null;
}

export interface FlowScreen {
  sentence: string;
  effects: ScreenEffect[];
  gap: FlowGap | null;
}

export interface FlowEnding {
  id: string;
  /** `no_answer`: the server could not be reached, so there is no status. */
  kind: "answer" | "no_answer";
  outcome: "success" | "failure";
  /** Null if it is only known at runtime. */
  status: number | null;
  /** The message of the answer. More than one: it is one of these. */
  messages: string[];
  /** There can be other messages, only known at runtime. */
  otherMessages: boolean;
  /** Names of the fields in the answer: "data.token". */
  fields: string[];
  sentence: string;
  /** The line that decides on this ending. */
  place: CodePlace | null;
  /** The error handler that sends the answer, if an error leads to it. */
  errorHandler: CodePlace | null;
  /** Steps of this target that can lead here. */
  stepIds: string[];
  /** What the page of the first start does with the answer. For others: `otherScreens`. */
  screen: FlowScreen;
}

export interface FlowGroup {
  kind: FlowGroupKind;
  title: string;
  sentence: string;
  /** Steps of the start and of this target, in order. */
  stepIds: string[];
  endingIds: string[];
}

/** A route that can receive the request. */
export interface FlowTarget {
  id: string;
  routeId: string | null;
  path: string;
  /** `possible`: one of several, depending on something only known at runtime. */
  certainty: "certain" | "possible";
  sentence: string;
  lock: AccessLock | null;
  steps: FlowStep[];
  endings: FlowEnding[];
  /**
   * Starts after which something else happens on the page than after the first one: one screen
   * for each ending, in the same order. A start that is not named here does the same.
   */
  otherScreens: { startIds: string[]; screens: FlowScreen[] }[];
  /** The Simple view: the same steps in at most seven boxes. */
  groups: FlowGroup[];
  gap: FlowGap | null;
}

export interface FlowDetail {
  analysisId: string;
  commitSha: string;
  id: string;
  title: string;
  method: string;
  paths: string[];
  sentence: string;
  starts: FlowStart[];
  /** The step that sends the request. It is part of the `request` group. */
  request: FlowStep;
  /** Names of the fields that are sent; `otherFields` if there can be more. */
  fields: string[];
  otherFields: boolean;
  /** Always at least one. Without a route it holds the gap. */
  targets: FlowTarget[];
}

/* -------------------------------------------- Loose ends, start here, changes */

export interface LooseEnd {
  id: string;
  kind: "form_without_request" | "request_without_route" | "route_without_request";
  /** Never more than possible: something outside of the traced code may explain it. */
  certainty: "possible";
  sentence: string;
  reason: string;
  place: CodePlace;
  pageId: string | null;
  flowId: string | null;
  routeId: string | null;
}

export interface LooseEndsResponse {
  analysisId: string;
  commitSha: string;
  looseEnds: LooseEnd[];
  /** What could not be checked, if anything. */
  note: string | null;
}

export interface StartHereItem {
  order: number;
  fileId: string;
  path: string;
  role: CodeRole;
  reason: string;
}

export interface StartHereResponse {
  analysisId: string;
  commitSha: string;
  /** At most five. */
  files: StartHereItem[];
  /** The rule that picked them. */
  rule: string;
}

export interface AffectedCode {
  fileId: string;
  path: string;
  /** The function or class, or null for the file as a whole. */
  symbol: string | null;
  role: CodeRole;
  /** 1 uses the changed code directly, 2 uses something that does, and so on. */
  distance: number;
  sentence: string;
}

export interface AffectedFlow {
  flowId: string;
  title: string;
  distance: number;
  sentence: string;
}

export interface ChangeCheckResponse {
  analysisId: string;
  commitSha: string;
  /** What was checked: for a method, the class it belongs to. */
  target: { fileId: string; path: string; symbol: string | null };
  /** "Changing this could affect 12 files and 3 flows." */
  sentence: string;
  /** Nearest first. */
  affected: AffectedCode[];
  flows: AffectedFlow[];
  /** Requests that only possibly run the code. They are in no number. */
  possibleFlows: AffectedFlow[];
  /** Tests that reach the code. */
  tests: AffectedCode[];
  unaffected: {
    sentence: string;
    files: number;
    flows: number;
    /** A few names, so that the page can show examples. */
    examples: string[];
  };
  /** What could not be followed, so that it may be affected too. */
  untraced: { count: number; sentence: string };
  /** The lists above were cut. */
  truncated: boolean;
}

/* --------------------------------------------------------- Personalization */

export type PersonalColor =
  "gray" | "red" | "orange" | "yellow" | "green" | "blue" | "purple" | "pink";

/** What a user changed about one item of the map. It is found by its path and role. */
export interface PersonalItem {
  /** Empty: everything with this role, as one territory. */
  path: string;
  role: CodeRole;
  position: { x: number; y: number } | null;
  size: { width: number; height: number } | null;
  color: PersonalColor | null;
  hidden: boolean;
  /** Plain text. */
  note: string;
}

export interface PersonalizationResponse {
  repositoryId: string;
  /** Goes up by one with every save. Send it back, so that no change is lost. */
  version: number;
  /** `missing`: not in the analysis that was asked about. It is kept. */
  items: (PersonalItem & { missing: boolean })[];
}

export interface PersonalizationRequest {
  version: number;
  items: PersonalItem[];
  /**
   * Only for a page that goes away while its last save has no answer yet: what that save sent,
   * with the same `version`. If exactly this was saved in between, `items` replaces it.
   */
  previous?: PersonalItem[];
}
