import type {
  AnalysisGraphResponse,
  AnalysisRun,
  Confidence,
  GraphEdge,
  OutsideLink,
  RelationType,
} from "@devmirror/shared";

/** Nobody signs out in the tests of the map. */
export const ACCOUNT = { displayName: "Octo", onSignOut: () => undefined, signOutFailed: false };

type GraphNode = AnalysisGraphResponse["nodes"][number];

/** Made-up results for the tests of the map. */
export const RUN = "00000000-0000-4000-8000-000000000001";
export const fileId = (n: number) =>
  `00000000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`;

export const folder = (path: string, files = 1, unresolved = 0): GraphNode => ({
  kind: "folder",
  path,
  files,
  unresolved,
});

export const file = (path: string, n: number, unresolved = 0): GraphNode => ({
  kind: "file",
  id: fileId(n),
  path,
  unresolved,
});

const sum = (counts: Partial<Record<Confidence, number>>) => {
  const all = { detected: 0, inferred: 0, uncertain: 0, ...counts };
  return {
    counts: all,
    count: all.detected + all.inferred + all.uncertain,
    confidence:
      (["uncertain", "inferred", "detected"] as const).find((one) => all[one] > 0) ?? "detected",
  };
};

export const edge = (
  source: number,
  target: number,
  type: RelationType,
  counts: Partial<Record<Confidence, number>>,
): GraphEdge => ({ source, target, type, ...sum(counts) });

export const outsideLink = (
  node: number,
  path: string,
  n: number,
  direction: "in" | "out",
  type: RelationType,
  counts: Partial<Record<Confidence, number>>,
): OutsideLink => ({ node, path, fileId: fileId(n), direction, type, ...sum(counts) });

export const graph = (overrides: Partial<AnalysisGraphResponse> = {}): AnalysisGraphResponse => ({
  level: "folder",
  within: "",
  commitSha: "a".repeat(40),
  nodes: [],
  edges: [],
  truncated: false,
  outside: { total: 0, links: [] },
  ...overrides,
});

const none = { detected: 0, inferred: 0, uncertain: 0 };

export const completedRun = (overrides: Partial<AnalysisRun> = {}): AnalysisRun => ({
  id: RUN,
  repositoryId: "00000000-0000-4000-8000-000000000002",
  name: "octo/hello",
  status: "COMPLETED",
  stage: null,
  commitSha: "a".repeat(40),
  branch: "main",
  engineVersion: "scan-3",
  starts: 1,
  errorCode: null,
  retryAt: null,
  summary: {
    entries: 5,
    directories: 2,
    files: 3,
    caseCollisions: 0,
    extractedBytes: 1,
    commitVerified: true,
    skipped: {},
    relations: {
      files: { resolved: 3, limit_reached: 0, timed_out: 0 },
      types: {
        IMPORTS: none,
        RE_EXPORTS: none,
        CALLS: none,
        EXTENDS: none,
        IMPLEMENTS: none,
        HANDLES: none,
      },
      packages: 0,
      routes: 0,
      calls: { resolved: 0, ambiguous: 0, external: 0, unresolved: 0 },
      unresolved: {},
    },
  },
  reused: false,
  resultId: RUN,
  retryable: false,
  cancelRequested: false,
  createdAt: "2026-12-26T00:00:00.000Z",
  completedAt: "2026-12-26T00:01:00.000Z",
  ...overrides,
});
