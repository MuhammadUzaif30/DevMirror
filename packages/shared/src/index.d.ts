import type { ProjectAbout } from "./explanations.js";

export * from "./flows.js";
export * from "./explanations.js";

export interface HealthResponse {
  status: "ok";
  service: "api";
}

export interface ReadinessResponse {
  status: "ok" | "unavailable";
  service: "api";
  dependencies: {
    postgres: "ok" | "unavailable";
    redis: "ok" | "unavailable";
  };
}

/** What became of one JavaScript or TypeScript file. */
export type ParseStatus =
  | "parsed"
  /** Has syntax errors: symbols may be missing. */
  | "partial"
  /** Generated, never parsed. */
  | "skipped"
  | "timed_out"
  /** Nested too deeply, or it needed too much memory. */
  | "too_complex"
  /** Only its first symbols are recorded. */
  | "limit_reached"
  /** A limit of the whole run came first. */
  | "not_parsed";

export interface AnalysisParseSummary {
  /** JavaScript and TypeScript files by status. */
  files: Record<ParseStatus, number>;
  symbols: number;
  /** Left out because of their name: computed, a string or number, or too long. */
  skippedNames: number;
}

/** What became of the imports, calls and routes of one file. */
export type ReferenceStatus =
  | "resolved"
  /** A limit was reached: the rest is only counted. */
  | "limit_reached"
  /** The time for the whole run was over: the rest is only counted. */
  | "timed_out";

export type RelationType =
  "IMPORTS" | "RE_EXPORTS" | "CALLS" | "EXTENDS" | "IMPLEMENTS" | "HANDLES";

export type Confidence =
  /** The name leads to exactly one declaration. */
  | "detected"
  /** A rule was needed. */
  | "inferred"
  /** One of several candidates. */
  | "uncertain";

export interface AnalysisRelationSummary {
  /** Parsed files by status. */
  files: Record<ReferenceStatus, number>;
  /** Stored relations. */
  types: Record<RelationType, Record<Confidence, number>>;
  /** External packages and modules of Node.js that are used. */
  packages: number;
  routes: number;
  /** Calls as often as they are written. External ones are known, not unresolved. */
  calls: Record<"resolved" | "ambiguous" | "external" | "unresolved", number>;
  /** References without a relation, by reason. */
  unresolved: Record<string, number>;
}

export interface AnalysisSummary {
  entries: number;
  directories: number;
  files: number;
  /** Files whose path differs from another one only by letter case. */
  caseCollisions: number;
  extractedBytes: number;
  /** False when the archive named no commit to compare with. */
  commitVerified: boolean;
  /** Entries left out, by reason. */
  skipped: Record<string, number>;
  /** Missing in results from before symbols were supported. */
  parse?: AnalysisParseSummary;
  /** Missing in results from before relations were supported. */
  relations?: AnalysisRelationSummary;
  /** Missing in results from before Phase 6B: their flows answer FLOWS_NOT_SUPPORTED. */
  flows?: AnalysisFlowSummary;
}

export interface AnalysisFlowSummary {
  state: "ready" | "partial" | "unsupported" | "empty";
  pages: number;
  routes: number;
  flows: number;
  /** A limit left something out. */
  limited: boolean;
}

/** What a list says about a project. */
export interface AnalysisProject {
  /** One or two sentences by an AI. Null: there are none (yet), so show `sentence`. */
  about: ProjectAbout | null;
  /** Traced from the code: "A MERN project: React, Express and Mongoose." */
  sentence: string;
  /**
   * As many as the Overview draws for all websites together, without shared parts: a page
   * with several addresses counts once.
   */
  pages: number;
  /** How many were found, also those that a limit left out. */
  routes: number;
  models: number;
}

export interface AnalysisRun {
  id: string;
  /** Null until GitHub confirmed the repository. */
  repositoryId: string | null;
  name: string;
  status: "PENDING" | "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED";
  stage: "FETCHING" | "SCANNING" | "FINALIZING" | null;
  commitSha: string | null;
  branch: string | null;
  engineVersion: string | null;
  starts: number;
  errorCode: string | null;
  retryAt: string | null;
  summary: AnalysisSummary | null;
  /** Null: not finished, or a result from before Phase 6B. Always there since 2026-12-29. */
  project?: AnalysisProject | null;
  /** The result of an earlier analysis of the same commit. */
  reused: boolean;
  /** The analysis that holds the result: another one after "Analyze again", with other file IDs. */
  resultId: string;
  /** Something was left out by a limit, so POST /api/v1/analysis/:id/again may find more. */
  retryable: boolean;
  cancelRequested: boolean;
  createdAt: string;
  completedAt: string | null;
}

/** GET /api/v1/analysis */
export interface AnalysisRunsResponse {
  runs: AnalysisRun[];
}

export interface AnalysisFile {
  id: string;
  /** Untrusted text from the repository: show it escaped only. */
  path: string;
  language: string | null;
  sizeBytes: number;
  lineCount: number;
  generated: boolean;
  /** Null: a language that is not parsed, or a result from before symbols were supported. */
  parseStatus: ParseStatus | null;
  /** Null: not parsed, or a result from before relationships were supported. */
  referenceStatus: ReferenceStatus | null;
  /** References of this file without a relationship, by reason. */
  referenceCounts: Record<string, number> | null;
}

/** GET /api/v1/analysis/:id/files */
export interface AnalysisFilesResponse {
  page: number;
  pageSize: number;
  files: AnalysisFile[];
}

export interface AnalysisSymbol {
  id: string;
  kind:
    | "function"
    | "class"
    | "method"
    | "interface"
    | "type_alias"
    | "enum"
    | "namespace"
    | "variable";
  /** Untrusted text from the repository: an identifier, but it may look like another one. */
  name: string;
  /** With its containers, joined by dots. */
  qualifiedName: string;
  /** 1-based and inclusive. */
  startLine: number;
  endLine: number;
  exported: boolean;
}

/** GET /api/v1/analysis/:id/symbols?file=<file ID> */
export interface AnalysisSymbolsResponse {
  page: number;
  pageSize: number;
  parseStatus: ParseStatus | null;
  /** Symbols of the whole file. */
  total: number;
  symbols: AnalysisSymbol[];
}

/** Where something stands. Together with the response's commit: a place on GitHub. */
export interface Evidence {
  /** Untrusted text from the repository: show it escaped only. */
  path: string;
  startLine: number;
  endLine: number;
}

export interface RelationSymbol {
  id: string;
  kind: AnalysisSymbol["kind"];
  /** Untrusted text from the repository: show it escaped only. */
  qualifiedName: string;
}

/** One end of a relationship: a file, or a symbol in it. Paths are untrusted text. */
export interface RelationEnd {
  fileId: string;
  path: string;
  symbol: RelationSymbol | null;
}

export interface AnalysisRelation {
  type: RelationType;
  /** Which rule found the target. */
  method: string;
  confidence: Confidence;
  /** The candidates of one uncertain relationship share this number. */
  group: number | null;
  /** An import of types only. */
  typeOnly: boolean;
  /** How often it is written in the source; the evidence is the first place. */
  count: number;
  source: RelationEnd;
  target:
    | ({ kind: "file" } & RelationEnd)
    /** "node:" and a name: a module of Node.js. Untrusted text. */
    | { kind: "package"; name: string }
    | { kind: "route"; id: string; method: string; path: string; complete: boolean };
  /** In the source file; for a handled route, in the file of the route. */
  evidence: Evidence & { fileId: string };
}

/** GET /api/v1/analysis/:id/relations?file=<ID> or symbol=<ID>, &direction=in|out&type=&page= */
export interface AnalysisRelationsResponse {
  commitSha: string;
  page: number;
  pageSize: number;
  total: number;
  relations: AnalysisRelation[];
}

/** All relationships of one type from one node to another. */
export interface GraphEdge {
  /** Positions in `nodes`. */
  source: number;
  target: number;
  type: RelationType;
  count: number;
  /** The lowest of them. */
  confidence: Confidence;
  /** The same relationships by their confidence. */
  counts: Record<Confidence, number>;
}

/** Relationships between a node and one file outside of the folder. */
export interface OutsideLink {
  /** Position in `nodes`. */
  node: number;
  fileId: string;
  /** Of the file outside. Untrusted text from the repository: show it escaped only. */
  path: string;
  /** "out": the node uses the file. */
  direction: "in" | "out";
  type: RelationType;
  count: number;
  /** The lowest of them. */
  confidence: Confidence;
  counts: Record<Confidence, number>;
}

/** GET /api/v1/analysis/:id/graph?level=folder|file&within=<path> */
export interface AnalysisGraphResponse {
  commitSha: string;
  level: "folder" | "file";
  /** The folder that is shown; empty: the whole repository. */
  within: string;
  nodes: (
    | {
        kind: "folder";
        path: string;
        /** In it and below. */
        files: number;
        /** Of all these files together. */
        unresolved: number;
      }
    | {
        kind: "file";
        path: string;
        id: string;
        /** Imports, calls, base types and routes that lead to no relationship. Those of the platform are known and not counted. */
        unresolved: number;
      }
  )[];
  edges: GraphEdge[];
  /** What connects these nodes with files outside of `within`. */
  outside: {
    /** All relationships of the nodes above, also those not listed. */
    total: number;
    /** The most frequent first, at most 100. */
    links: OutsideLink[];
  };
  /** Nodes or edges were left out: there are more than can be shown. */
  truncated: boolean;
}

/** GET /api/v1/analysis/:id/source?file=<ID> */
export interface AnalysisSourceResponse {
  /** "owner/name", as analyzed. */
  repository: string;
  commitSha: string;
  /** Untrusted text from the repository, like `text`: show it escaped only. */
  path: string;
  text: string;
  /** False: not the content that was analyzed, so line numbers may be off. */
  matches: boolean;
}

/** GET /api/v1/analysis/:id/neighbors?file=<ID>&depth=1..5 */
export interface AnalysisNeighborsResponse {
  commitSha: string;
  depth: number;
  /** The file itself has depth 0. */
  nodes: { id: string; path: string; depth: number; unresolved: number }[];
  edges: GraphEdge[];
  truncated: boolean;
}

export interface AnalysisRoute {
  id: string;
  framework: "express" | "next";
  method: string;
  /** Untrusted text from the repository: show it escaped only. */
  path: string;
  /** False: the router is mounted at a place that is not known, so more may stand before the path. */
  complete: boolean;
  fileId: string;
  evidence: Evidence;
  /** Several: candidates. None: the handler was not found. */
  handlers: (RelationEnd & { confidence: Confidence })[];
}

/** GET /api/v1/analysis/:id/routes?page= */
export interface AnalysisRoutesResponse {
  commitSha: string;
  page: number;
  pageSize: number;
  total: number;
  routes: AnalysisRoute[];
}
