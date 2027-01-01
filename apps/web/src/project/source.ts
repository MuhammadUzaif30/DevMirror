import type {
  ActionText,
  ChangeCheckResponse,
  ExplanationsResponse,
  FlowDetail,
  LooseEnd,
  PageName,
  PersonalItem,
  ProjectAbout,
  ProjectOverview,
  Purpose,
  RouteName,
  StartHereResponse,
  StepText,
  TextReport,
  WrittenText,
} from "@devmirror/shared";

export type { ActionText, PageName, Purpose, RouteName, StepText };

/** Everything the page shows about one project. */
export interface ProjectData {
  overview: ProjectOverview;
  /** The overview names no functions between a controller and a model: only the flows do. */
  flows: readonly FlowDetail[];
  looseEnds: readonly LooseEnd[];
  /** What could not be checked for loose ends. */
  looseEndsNote: string | null;
  startHere: StartHereResponse | null;
  /** What the whole project is for. Null: nobody has written it. */
  about: ProjectAbout | null;
  /** Empty, or without some of them: then the page shows only the facts. */
  purposes: readonly Purpose[];
  /** The same: without them, the sentences of the contract are shown. */
  pages: readonly PageName[];
  actions: readonly ActionText[];
  routes: readonly RouteName[];
  steps: readonly StepText[];
  /**
   * Requests with an action whose name this user has hidden, and these names by the start of the
   * action. The names of their other actions are not a name for all of the request.
   */
  unnamed?: ReadonlyMap<string, ReadonlyMap<string | null, string>>;
}

/** The written words of a project: extra, and any of them can be missing. */
export type Texts = Pick<
  ProjectData,
  "about" | "purposes" | "pages" | "actions" | "routes" | "steps" | "unnamed"
>;

export const NO_TEXTS: Texts = {
  about: null,
  purposes: [],
  pages: [],
  actions: [],
  routes: [],
  steps: [],
};

/** How far the texts are, with those that are there. */
export interface Explained {
  answer: ExplanationsResponse;
  /** Another one as soon as anything in the answer is another one. */
  version: string | undefined;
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
  /**
   * The words that an AI writes, after everything else: nothing waits for them. Null: the
   * same as `known`. Without it, there are only the texts that `load` gave.
   */
  explanations?: (known: string | undefined, signal: AbortSignal) => Promise<Explained | null>;
  /** The user wants no more of them. False: they were finished already. */
  stopExplanations?: () => Promise<boolean>;
  /**
   * "This is wrong": texts that this user does not want to see. Only where somebody keeps it: the
   * example has no such thing. The requests may outlive the page.
   */
  reports?: {
    add: (texts: readonly WrittenText[]) => Promise<TextReport>;
    note: (id: string, note: string | null) => Promise<void>;
    remove: (id: string) => Promise<void>;
  };
  /** Null: there is no answer for this code. */
  changeCheck: (fileId: string, symbol: string | null) => Promise<ChangeCheckResponse | null>;
  /** Null: this source does not have the file. */
  code: (place: { fileId: string; path: string }) => Promise<SourceCode | null>;
  /** "owner/name" on GitHub, or null if it is not known. */
  repository: string | null;
  /**
   * The example on the homepage. It is a part of a longer page, which has to stay scrollable, and
   * there is nothing behind it: no code, and nobody who keeps anything, not even this browser.
   */
  example?: {
    /** The requests that can be watched: only these are known step by step. */
    watched: ReadonlySet<string>;
  };
  loadPersonal: () => Promise<SavedPersonal>;
  /**
   * Replaces all of them, and gives the new version. PERSONALIZATION_CHANGED: `version` is not the
   * latest one, and nothing was saved. `isLast`: the page is about to go away. `previous`: what
   * was sent just before with the same version, if its answer is not here yet. It is no change of
   * somebody else.
   */
  savePersonal: (
    version: number,
    items: readonly PersonalItem[],
    isLast?: boolean,
    previous?: readonly PersonalItem[],
  ) => Promise<number>;
}
