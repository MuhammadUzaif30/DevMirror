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
  /**
   * HTTP_ERROR only: the top-level "message" string of GitHub's error body
   * (never of a 2xx body), without control characters, redacted, at most
   * GITHUB_MESSAGE_MAX_CHARS characters.
   */
  readonly githubMessage: string | undefined;
  /**
   * True when minting the installation token failed: the status then says
   * something about the App's configuration, not about a repository.
   */
  readonly duringMint: boolean;

  constructor(
    code: GitHubErrorCode,
    message: string,
    details: {
      status?: number;
      rateLimit?: RateLimitInfo;
      retryAfterMs?: number;
      githubMessage?: string;
      duringMint?: boolean;
    } = {},
  ) {
    super(message);
    this.name = "GitHubError";
    this.code = code;
    this.status = details.status;
    this.rateLimit = details.rateLimit;
    this.retryAfterMs = details.retryAfterMs;
    this.githubMessage = details.githubMessage;
    this.duringMint = details.duringMint ?? false;
  }
}
