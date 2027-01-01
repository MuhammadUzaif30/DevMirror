import type { CodeRole } from "./flows.js";

/**
 * What things are for, in plain words. The guide is docs/contract/README.md,
 * "Explanations". Everything in here is extra: no traced fact ever changes, and
 * wherever a text is missing the page shows the facts alone.
 */

/** `ai`: always show that an AI wrote it. */
export type WrittenBy = "ai" | "person";

/** What something is for, in one or two plain sentences. */
export interface Purpose {
  /** The role of the file, or `api_route` for a route. */
  role: CodeRole;
  /** The path of the file; for a route "METHOD /path". */
  path: string;
  /** The page, the model or the shared part. It tells apart what is in the same file. */
  name: string | null;
  text: string;
  writtenBy: WrittenBy;
}

/** What people call a page: "My thumbnails", not "MyGeneration". */
export interface PageName {
  pageId: string;
  name: string;
  writtenBy: WrittenBy;
}

/** What a route does, in two to five words. */
export interface RouteName {
  /** "METHOD /path" */
  path: string;
  name: string;
  writtenBy: WrittenBy;
}

/** What somebody does to start a request. It continues the sentence "Someone …". */
export interface ActionText {
  flowId: string;
  /** Null: for every way to start it. */
  startId: string | null;
  text: string;
  /** The same in a few words, for a list: "Make a thumbnail". Null: the title of the request. */
  label: string | null;
  /** What it is for, in two or three sentences without technical words. */
  about: string | null;
  writtenBy: WrittenBy;
}

/** What a step does and why. */
export interface StepText {
  /** Where the step is written, as in its `place`. `name` tells apart what is on one line. */
  path: string;
  line: number;
  name: string;
  /** Two or three words. */
  label: string;
  text: string;
  writtenBy: WrittenBy;
}

/** What the whole project is about, in one or two sentences. */
export interface ProjectAbout {
  text: string;
  writtenBy: WrittenBy;
}

export interface ExplanationTexts {
  purposes: Purpose[];
  pages: PageName[];
  routes: RouteName[];
  actions: ActionText[];
  steps: StepText[];
}

/** One text, as the page got it. `kind` says from which list, or that it is `about`. */
export type WrittenText =
  | ({ kind: "about" } & ProjectAbout)
  | ({ kind: "purpose" } & Purpose)
  | ({ kind: "page" } & PageName)
  | ({ kind: "route" } & RouteName)
  | ({ kind: "action" } & ActionText)
  | ({ kind: "step" } & StepText);

/**
 * "This is wrong": the user does not want to see these texts any more. The page shows the facts
 * instead, until there is another text. Nobody else sees it.
 */
export interface TextReport {
  id: string;
  /** Those of its texts that are in the same answer. */
  texts: WrittenText[];
  /** What is wrong, in the words of the user. Plain text, at most 500 characters. */
  note: string | null;
}

/** `POST …/explanations/reports`: what stands in one place, word for word as it was answered. */
export interface TextReportRequest {
  texts: WrittenText[];
}

/** `PUT …/explanations/reports/:reportId` */
export interface TextReportNoteRequest {
  note: string | null;
}

/** New states may be added: show `sentence` for all of them. */
export type ExplanationState =
  /** AI is turned off on this server. Nothing is missing from the facts. */
  | "off"
  /** Nobody asked for texts for this analysis, or this repository gets none. */
  | "none"
  /** Its turn comes soon. */
  | "waiting"
  /** The requests of today are used up. It goes on at `continuesAt`, in order. */
  | "waiting_until_tomorrow"
  /** Some texts may be there already. */
  | "running"
  | "ready"
  /** Finished, but some groups of texts could not be written. */
  | "partial"
  | "failed"
  /** The user stopped it. What was written until then stays. */
  | "cancelled";

export interface ExplanationsResponse extends ExplanationTexts {
  analysisId: string;
  commitSha: string;
  state: ExplanationState;
  sentence: string;
  /** Only for `waiting_until_tomorrow`: when it goes on at the earliest (ISO 8601). */
  continuesAt: string | null;
  /** How many parts are written, of how many. Null until they are counted. */
  progress: { done: number; total: number } | null;
  /** Null: not written yet, or left out. */
  about: ProjectAbout | null;
  /** What this user called wrong. The texts are still in the lists: do not show them. */
  reports: TextReport[];
}
