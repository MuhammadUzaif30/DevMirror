import { describe, expect, it } from "vitest";
import { GitHubError } from "../src/github/errors.js";
import { repositoryPath } from "../src/github/repository-name.js";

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
