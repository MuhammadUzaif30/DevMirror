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
  /** The result of an earlier analysis of the same commit. */
  reused: boolean;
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
}

/** GET /api/v1/analysis/:id/files */
export interface AnalysisFilesResponse {
  page: number;
  pageSize: number;
  files: AnalysisFile[];
}

export interface AnalysisSymbol {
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
