import { GitHubError } from "./errors.js";

// GitHub account names: 1-39 ASCII letters, digits and single hyphens, not
// starting or ending with a hyphen.
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
// Repository names: 1-100 ASCII letters, digits, ".", "_" and "-"; "." and
// ".." are refused separately (they would be path segments, not names).
const REPOSITORY = /^[A-Za-z0-9._-]{1,100}$/;

/**
 * Checks an owner and repository name strictly and returns the encoded API
 * path /repos/{owner}/{repo}. Nothing else (no slash, percent sign, dot
 * segment, whitespace, control or non-ASCII character) can reach the URL.
 */
export function repositoryPath(owner: string, repository: string): string {
  if (typeof owner !== "string" || !OWNER.test(owner)) {
    throw new GitHubError(
      "INVALID_REPOSITORY_NAME",
      "The repository owner must be 1-39 letters, digits or single hyphens, not starting or ending with a hyphen.",
    );
  }

  if (
    typeof repository !== "string" ||
    !REPOSITORY.test(repository) ||
    repository === "." ||
    repository === ".."
  ) {
    throw new GitHubError(
      "INVALID_REPOSITORY_NAME",
      'The repository name must be 1-100 letters, digits, ".", "_" or "-", and not "." or "..".',
    );
  }

  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}`;
}
