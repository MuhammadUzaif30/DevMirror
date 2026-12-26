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

// Branch names this client accepts: ASCII letters, digits, ".", "_", "+",
// "-" and "/" separators, at most 255 characters. Stricter than Git (which
// also allows, for example, "#" or "@"): other names are refused, never
// passed on.
const BRANCH = /^[A-Za-z0-9._+/-]{1,255}$/;
const COMMIT_SHA = /^[0-9a-f]{40}$/;

/**
 * Checks a branch name and returns it as URL-encoded path segments, for
 * /git/ref/heads/{branch}. Refuses empty segments, segments starting with
 * "." or ending with ".lock", "..", and a trailing "." (Git's own rules), so
 * no dot segment can reach the URL. The message never repeats the name.
 */
export function branchRefSegments(branch: string): string {
  const segments = typeof branch === "string" ? branch.split("/") : [];

  if (
    typeof branch !== "string" ||
    !BRANCH.test(branch) ||
    branch.includes("..") ||
    branch.endsWith(".") ||
    segments.some(
      (segment) => segment === "" || segment.startsWith(".") || segment.endsWith(".lock"),
    )
  ) {
    throw new GitHubError(
      "INVALID_REF",
      'The branch name is not supported by this client (allowed: letters, digits, ".", "_", "+", "-" and "/" between non-empty segments).',
    );
  }

  return segments.map((segment) => encodeURIComponent(segment)).join("/");
}

/** Checks a full, lowercase 40-character hexadecimal commit SHA. */
export function commitShaSegment(sha: string): string {
  if (typeof sha !== "string" || !COMMIT_SHA.test(sha)) {
    throw new GitHubError(
      "INVALID_REF",
      "The commit SHA must be 40 lowercase hexadecimal characters.",
    );
  }

  return sha;
}

/**
 * The path of a file in a repository as URL-encoded path segments, for
 * /contents/{path}. Any name is possible, but nothing in it can become a
 * separator, a dot segment, a query or an escape of the URL. The message never
 * repeats the path.
 */
export function contentPathSegments(path: string): string {
  const segments = path.split("/");

  if (
    path.length > 1_024 ||
    segments.some((segment) => segment === "" || segment === "." || segment === "..")
  ) {
    throw new GitHubError("INVALID_REQUEST", "The file path was refused.");
  }

  return segments
    .map((segment) =>
      // encodeURIComponent leaves these five as they are.
      encodeURIComponent(segment).replace(
        /[!'()*]/g,
        (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
      ),
    )
    .join("/");
}
