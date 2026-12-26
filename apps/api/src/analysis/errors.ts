import { GitHubError } from "../github/errors.js";
import { SCAN_ERROR_CODES, ScanError, type ScanErrorCode } from "../scanner/errors.js";

/**
 * Why a run failed, as stored in analysis_runs.error_code. Fixed codes only;
 * the API turns them into messages. Never a path, a name or GitHub's text.
 */
export const ANALYSIS_ERROR_CODES = [
  ...SCAN_ERROR_CODES,
  // GitHub.
  "GITHUB_NOT_CONFIGURED",
  "GITHUB_AUTH_FAILED",
  "GITHUB_REFUSED",
  "GITHUB_UNAVAILABLE",
  "GITHUB_BAD_ANSWER",
  "GITHUB_RATE_LIMITED",
  // The repository. A private one gives the same answer as a missing one.
  "REPOSITORY_NOT_FOUND",
  "REPOSITORY_MOVED",
  "REPOSITORY_EMPTY",
  "REPOSITORY_BLOCKED",
  // Submitted under a former name while it is being deleted.
  "REPOSITORY_DELETING",
  "BRANCH_UNSUPPORTED",
  // The run itself.
  "TIMED_OUT",
  "INTERRUPTED",
  "INTERNAL_ERROR",
] as const;

export type AnalysisErrorCode = ScanErrorCode | (typeof ANALYSIS_ERROR_CODES)[number];

/** What to do with a run whose attempt failed. */
export type Failure =
  /** The same input fails again: FAILED now. */
  | { kind: "final"; code: AnalysisErrorCode }
  /** Another start may succeed (network, 5xx, scanner crash). */
  | { kind: "transient"; code: AnalysisErrorCode }
  /** GitHub asked to wait: a delayed requeue that uses no start. */
  | { kind: "rate-limited"; waitMs: number };

export class AnalysisError extends Error {
  readonly code: AnalysisErrorCode;

  constructor(code: AnalysisErrorCode) {
    super(code);
    this.name = "AnalysisError";
    this.code = code;
  }
}

/** Used when GitHub names no time (its documented minimum for secondary limits). */
const DEFAULT_RATE_LIMIT_WAIT_MS = 60_000;

const TRANSIENT_SCAN_CODES: ReadonlySet<ScanErrorCode> = new Set([
  "SCANNER_FAILED",
  "SCANNER_BUSY",
] as const);

function classifyGitHubError(error: GitHubError): Failure {
  const final = (code: AnalysisErrorCode): Failure => ({ kind: "final", code });

  if (error.code === "RATE_LIMITED") {
    return { kind: "rate-limited", waitMs: error.retryAfterMs ?? DEFAULT_RATE_LIMIT_WAIT_MS };
  }

  // Without GitHub's rate-limit headers, for example from the archive's host.
  if (error.status === 429) {
    return { kind: "rate-limited", waitMs: DEFAULT_RATE_LIMIT_WAIT_MS };
  }

  if (
    error.code === "TIMEOUT" ||
    error.code === "NETWORK_ERROR" ||
    (error.status !== undefined && error.status >= 500)
  ) {
    return { kind: "transient", code: "GITHUB_UNAVAILABLE" };
  }

  // A failure to log in says nothing about the repository.
  if (error.duringMint || error.status === 401) {
    return final("GITHUB_AUTH_FAILED");
  }

  switch (error.code) {
    case "RESPONSE_TOO_LARGE":
      return final("ARCHIVE_TOO_LARGE");
    case "INVALID_REF":
      return final("BRANCH_UNSUPPORTED");
    case "INVALID_REPOSITORY_NAME":
      return final("REPOSITORY_NOT_FOUND");
    case "REDIRECT_REFUSED":
      return final(error.status === 301 ? "REPOSITORY_MOVED" : "GITHUB_BAD_ANSWER");
    case "HTTP_ERROR":
      switch (error.status) {
        case 404:
          return final("REPOSITORY_NOT_FOUND");
        case 409:
          return final("REPOSITORY_EMPTY");
        case 451:
          return final("REPOSITORY_BLOCKED");
        case 403:
          return final("GITHUB_REFUSED");
        default:
          return final("GITHUB_BAD_ANSWER");
      }
    default:
      return final("GITHUB_BAD_ANSWER");
  }
}

/** Undefined: not a failure of the analysis (for example the database is down). */
export function classifyFailure(error: unknown): Failure | undefined {
  if (error instanceof GitHubError) {
    return classifyGitHubError(error);
  }

  if (error instanceof ScanError) {
    return {
      kind: TRANSIENT_SCAN_CODES.has(error.code) ? "transient" : "final",
      code: error.code,
    };
  }

  return error instanceof AnalysisError ? { kind: "final", code: error.code } : undefined;
}
