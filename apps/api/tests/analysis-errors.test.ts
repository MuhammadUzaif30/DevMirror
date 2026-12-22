import { describe, expect, it } from "vitest";
import { AnalysisError, classifyFailure } from "../src/analysis/errors.js";
import { GitHubError } from "../src/github/errors.js";
import { SCAN_ERROR_CODES, ScanError } from "../src/scanner/errors.js";

const http = (status: number, duringMint = false) =>
  new GitHubError("HTTP_ERROR", "x", { status, duringMint });
const final = (code: string) => ({ kind: "final", code });
const transient = (code: string) => ({ kind: "transient", code });

describe("classifyFailure", () => {
  it.each([
    [http(404), final("REPOSITORY_NOT_FOUND")],
    [http(409), final("REPOSITORY_EMPTY")],
    [http(451), final("REPOSITORY_BLOCKED")],
    [http(403), final("GITHUB_REFUSED")],
    [http(401), final("GITHUB_AUTH_FAILED")],
    [http(422), final("GITHUB_BAD_ANSWER")],
    [http(500), transient("GITHUB_UNAVAILABLE")],
    [http(503), transient("GITHUB_UNAVAILABLE")],
    // A failed login never looks like a missing repository.
    [http(404, true), final("GITHUB_AUTH_FAILED")],
    [http(502, true), transient("GITHUB_UNAVAILABLE")],
    [new GitHubError("REDIRECT_REFUSED", "x", { status: 301 }), final("REPOSITORY_MOVED")],
    [new GitHubError("REDIRECT_REFUSED", "x", { status: 302 }), final("GITHUB_BAD_ANSWER")],
    [new GitHubError("INVALID_REF", "x"), final("BRANCH_UNSUPPORTED")],
    [new GitHubError("INVALID_REPOSITORY_NAME", "x"), final("REPOSITORY_NOT_FOUND")],
    [new GitHubError("RESPONSE_TOO_LARGE", "x"), final("ARCHIVE_TOO_LARGE")],
    [new GitHubError("INVALID_RESPONSE", "x", { status: 200 }), final("GITHUB_BAD_ANSWER")],
    [new GitHubError("TIMEOUT", "x"), transient("GITHUB_UNAVAILABLE")],
    [new GitHubError("NETWORK_ERROR", "x"), transient("GITHUB_UNAVAILABLE")],
    [new AnalysisError("GITHUB_NOT_CONFIGURED"), final("GITHUB_NOT_CONFIGURED")],
    [
      new GitHubError("RATE_LIMITED", "x", { status: 403, retryAfterMs: 5 }),
      { kind: "rate-limited", waitMs: 5 },
    ],
    [http(429), { kind: "rate-limited", waitMs: 60_000 }],
    [new GitHubError("RATE_LIMITED", "x"), { kind: "rate-limited", waitMs: 60_000 }],
  ])("%o", (error, expected) => {
    expect(classifyFailure(error)).toEqual(expected);
  });

  it("repeats a scan only when the scanner itself failed", () => {
    const repeated = SCAN_ERROR_CODES.filter(
      (code) => classifyFailure(new ScanError(code))?.kind === "transient",
    );
    expect(repeated).toEqual(["SCANNER_BUSY", "SCANNER_FAILED"]);
  });

  it("does not take a database error for a failed analysis", () => {
    expect(classifyFailure(Object.assign(new Error("x"), { code: "57P01" }))).toBeUndefined();
  });
});
