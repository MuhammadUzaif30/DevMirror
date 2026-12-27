import type {
  ChangeCheckResponse,
  CodeRole,
  FlowDetail,
  LooseEnd,
  PersonalItem,
  ProjectOverview,
  StartHereResponse,
} from "@devmirror/shared";

/**
 * What something is for, in one or two plain sentences. It is not in the contract yet: see
 * devmirror-ui-requests. Found like a personal change: by role and path, a route by
 * "METHOD /path". `name` tells apart what is in the same file.
 */
export interface Purpose {
  role: CodeRole;
  path: string;
  name: string | null;
  text: string;
  writtenBy: "ai" | "person";
}

/** What people call a page: "My thumbnails", not "MyGeneration". Not in the contract yet. */
export interface PageName {
  pageId: string;
  name: string;
  writtenBy: "ai" | "person";
}

/** What a route is called, if no action has a name for it. Not in the contract yet. */
export interface RouteName {
  /** "METHOD /path" */
  path: string;
  name: string;
  writtenBy: "ai" | "person";
}

/** What somebody does to start a request: "sends the login form". Not in the contract yet. */
export interface ActionText {
  flowId: string;
  /** Null: for every way to start it. */
  startId: string | null;
  text: string;
  /** The same in a few words, for a list: "Log in". Null: the title of the request. */
  label: string | null;
  /** What it is for, in two to four sentences without technical words. */
  about: string | null;
  writtenBy: "ai" | "person";
}

/** What a step does and why, for somebody who has never written code. Not in the contract yet. */
export interface StepText {
  /** Where the step is written, as in the contract. `name` tells apart what is on one line. */
  path: string;
  line: number;
  name: string;
  /** Two or three words for the shape. */
  label: string;
  text: string;
  writtenBy: "ai" | "person";
}

/** Everything the page shows about one project. */
export interface ProjectData {
  overview: ProjectOverview;
  /** The overview names no functions between a controller and a model: only the flows do. */
  flows: readonly FlowDetail[];
  looseEnds: readonly LooseEnd[];
  /** What could not be checked for loose ends. */
  looseEndsNote: string | null;
  startHere: StartHereResponse | null;
  /** Empty, or without some of them: then the page shows only the facts. */
  purposes: readonly Purpose[];
  /** The same: without them, the sentences of the contract are shown. */
  pages: readonly PageName[];
  actions: readonly ActionText[];
  routes: readonly RouteName[];
  steps: readonly StepText[];
}

export type SavedItem = PersonalItem & { missing: boolean };

export interface SavedPersonal {
  /** Goes up with every save, by whoever saves. 0: nobody has saved anything. */
  version: number;
  items: readonly SavedItem[];
}

/** A file as plain text. */
export interface SourceCode {
  text: string;
  /** False: it is not the text that was analyzed, so the lines may be other ones. */
  matches: boolean;
}

/** Why there is no answer. `code` is one of the fixed codes of the API. */
export class SourceError extends Error {
  readonly code: string | undefined;
  readonly retryAt: string | undefined;
  /** Nobody answered at all. */
  readonly isOffline: boolean;

  constructor({
    code,
    isOffline = false,
    retryAt,
  }: { code?: string | undefined; retryAt?: string | undefined; isOffline?: boolean } = {}) {
    super(code ?? (isOffline ? "No connection" : "No answer"));
    this.name = "SourceError";
    this.code = code;
    this.retryAt = retryAt;
    this.isOffline = isOffline;
  }
}

/** Where the page gets its data from. The page does not know if it is a sample. What fails throws
    a SourceError. */
export interface ProjectSource {
  /** Of the repository. */
  name: string;
  /** With the requests in detail, or without them: then `flow` has each of them. */
  load: () => Promise<ProjectData>;
  flow?: (id: string, signal: AbortSignal) => Promise<FlowDetail>;
  /** Null: there is no answer for this code. */
  changeCheck: (fileId: string, symbol: string | null) => Promise<ChangeCheckResponse | null>;
  /** Null: this source does not have the file. */
  code: (place: { fileId: string; path: string }) => Promise<SourceCode | null>;
  /** "owner/name" on GitHub, or null if it is not known. */
  repository: string | null;
  loadPersonal: () => Promise<SavedPersonal>;
  /**
   * Replaces all of them, and gives the new version. PERSONALIZATION_CHANGED: `version` is not the
   * latest one, and nothing was saved. `isLast`: the page is about to go away.
   */
  savePersonal: (
    version: number,
    items: readonly PersonalItem[],
    isLast?: boolean,
  ) => Promise<number>;
}
