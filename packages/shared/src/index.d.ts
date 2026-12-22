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
  /** Untrusted text from the repository: show it escaped only. */
  path: string;
  language: string | null;
  sizeBytes: number;
  lineCount: number;
  generated: boolean;
}

/** GET /api/v1/analysis/:id/files */
export interface AnalysisFilesResponse {
  page: number;
  pageSize: number;
  files: AnalysisFile[];
}
