import type { RateLimitInfo } from "./rate-limit.js";

export type GitHubErrorCode =
  | "INVALID_REPOSITORY_NAME"
  | "INVALID_REF"
  | "INVALID_REQUEST"
  | "REDIRECT_REFUSED"
  | "RESPONSE_TOO_LARGE"
  | "INVALID_RESPONSE"
  | "TIMEOUT"
  | "NETWORK_ERROR"
  | "HTTP_ERROR"
  | "RATE_LIMITED";

/**
 * Every failure of the GitHub client. The message is always passed through
 * the client's redaction first and never contains a token, an Authorization
 * header or a response body; no `cause` is attached, so an underlying error
 * (which might quote request headers) is never carried along.
 */
export class GitHubError extends Error {
  readonly code: GitHubErrorCode;
  readonly status: number | undefined;
  readonly rateLimit: RateLimitInfo | undefined;
  /** RATE_LIMITED only: how long GitHub asked to wait. */
  readonly retryAfterMs: number | undefined;

  constructor(
    code: GitHubErrorCode,
    message: string,
    details: { status?: number; rateLimit?: RateLimitInfo; retryAfterMs?: number } = {},
  ) {
    super(message);
    this.name = "GitHubError";
    this.code = code;
    this.status = details.status;
    this.rateLimit = details.rateLimit;
    this.retryAfterMs = details.retryAfterMs;
  }
}
