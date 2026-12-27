import type {
  ChangeCheckResponse,
  CodeRole,
  FlowDetail,
  LooseEnd,
  PersonalItem,
  ProjectOverview,
  StartHereResponse,
} from "./flows";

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
}

export type SavedItem = PersonalItem & { missing: boolean };

/** Where the page gets its data from. The page does not know if it is a sample. */
export interface ProjectSource {
  /** Of the repository. */
  name: string;
  load: () => Promise<ProjectData>;
  /** Null: there is no answer for this code. */
  changeCheck: (fileId: string, symbol: string | null) => Promise<ChangeCheckResponse | null>;
  loadPersonal: () => Promise<readonly SavedItem[]>;
  savePersonal: (items: readonly PersonalItem[]) => Promise<void>;
}
