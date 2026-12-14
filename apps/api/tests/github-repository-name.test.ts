import { describe, expect, it } from "vitest";
import { GitHubError } from "../src/github/errors.js";
import {
  branchRefSegments,
  commitShaSegment,
  repositoryPath,
} from "../src/github/repository-name.js";

const OWNER_MESSAGE =
  "The repository owner must be 1-39 letters, digits or single hyphens, not starting or ending with a hyphen.";
const REPOSITORY_MESSAGE =
  'The repository name must be 1-100 letters, digits, ".", "_" or "-", and not "." or "..".';

function outcome(owner: string, repository: string): string {
  try {
    return repositoryPath(owner, repository);
  } catch (error) {
    expect(error).toBeInstanceOf(GitHubError);
    expect((error as GitHubError).code).toBe("INVALID_REPOSITORY_NAME");
    return (error as Error).message;
  }
}

describe("repositoryPath", () => {
  const accepted: [string, string, string][] = [
    ["octo-org", "my.repo_x-1", "/repos/octo-org/my.repo_x-1"],
    ["a", "b", "/repos/a/b"],
    ["A1-b2-C3", ".github", "/repos/A1-b2-C3/.github"],
    ["o".repeat(39), "r".repeat(100), `/repos/${"o".repeat(39)}/${"r".repeat(100)}`],
    ["x", "...", "/repos/x/..."],
    ["x", "a..b", "/repos/x/a..b"],
  ];

  it.each(accepted)("accepts %j / %j (positive controls)", (owner, repository, path) => {
    expect(outcome(owner, repository)).toBe(path);
  });

  const badOwners = [
    "",
    "-a",
    "a-",
    "a--b",
    "a.b",
    "a_b",
    "a/b",
    "a%2fb",
    " a",
    "a\n",
    "ä",
    ".",
    "..",
    "o".repeat(40),
  ];

  it.each(badOwners)("refuses the owner %j", (owner) => {
    expect(outcome(owner, "repo")).toBe(OWNER_MESSAGE);
  });

  const badRepositories = [
    "",
    ".",
    "..",
    "a/b",
    "../x",
    "a%2e",
    "a b",
    "a\u0000",
    "a?x",
    "a#x",
    "ä",
    "r".repeat(101),
  ];

  it.each(badRepositories)("refuses the repository %j", (repository) => {
    expect(outcome("owner", repository)).toBe(REPOSITORY_MESSAGE);
  });

  it("tested a non-trivial number of refusals", () => {
    expect(badOwners.length + badRepositories.length).toBe(26);
  });
});

const BRANCH_MESSAGE =
  'The branch name is not supported by this client (allowed: letters, digits, ".", "_", "+", "-" and "/" between non-empty segments).';

function branchOutcome(branch: string): string {
  try {
    return branchRefSegments(branch);
  } catch (error) {
    expect((error as GitHubError).code).toBe("INVALID_REF");
    return (error as Error).message;
  }
}

describe("branchRefSegments", () => {
  it.each([
    ["main", "main"],
    ["release/1.2", "release/1.2"],
    ["feat+x", "feat%2Bx"],
    ["a_b-c", "a_b-c"],
    ["x".repeat(255), "x".repeat(255)],
  ])("accepts %s as %s", (branch, path) => {
    expect(branchOutcome(branch)).toBe(path);
  });

  it.each([
    "",
    "a//b",
    "/a",
    "a/",
    ".hidden",
    "a/.b",
    "a..b",
    "a.lock",
    "a/b.lock/c",
    "a.",
    "..",
    "a b",
    "a#b",
    "a@{1}",
    "a%2fb",
    "x".repeat(256),
    "caf\u00e9",
  ])("refuses %j without repeating it", (branch) => {
    expect(branchOutcome(branch)).toBe(BRANCH_MESSAGE);
  });
});

describe("commitShaSegment", () => {
  it("accepts a full lowercase SHA", () => {
    expect(commitShaSegment("0123456789abcdef0123456789abcdef01234567")).toBe(
      "0123456789abcdef0123456789abcdef01234567",
    );
  });

  it.each([
    "",
    "abc",
    "0123456789ABCDEF0123456789abcdef01234567",
    "0".repeat(41),
    "../" + "0".repeat(37),
  ])("refuses %j", (sha) => {
    expect(() => commitShaSegment(sha)).toThrow(
      "The commit SHA must be 40 lowercase hexadecimal characters.",
    );
  });
});
