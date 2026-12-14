import type { GitHubAppConfig } from "../config/github.js";
import { GitHubError } from "./errors.js";
import { type ArchiveMeasurement, type GitHubHttpOptions, createGitHubHttp } from "./http.js";
import { createInstallationTokenProvider } from "./installation-token.js";
import type { RateLimitInfo } from "./rate-limit.js";
import { branchRefSegments, commitShaSegment, repositoryPath } from "./repository-name.js";

export interface RepositoryMetadata {
  id: number;
  fullName: string;
  private: boolean;
  visibility: "public" | "private" | "internal";
  defaultBranch: string;
}

/**
 * The recursive tree request's own response cap. GitHub documents that a
 * recursive tree is truncated at 100,000 entries or 7 MB; the live spike
 * confirms the real sizes.
 */
export const TREE_MAX_RESPONSE_BYTES = 8 * 1_048_576;

const VISIBILITIES = new Set(["public", "private", "internal"]);

/**
 * The GitHub App client: every request is authenticated with an
 * installation token (there is no unauthenticated path), sent only to
 * https://api.github.com, and validated before it is used.
 */
export function createGitHubAppClient(
  config: Extract<GitHubAppConfig, { configured: true }>,
  options: GitHubHttpOptions = {},
) {
  const http = createGitHubHttp(options);
  const tokens = createInstallationTokenProvider({
    http,
    appId: config.appId,
    installationId: config.installationId,
    privateKey: config.privateKey,
    ...(options.now ? { now: options.now } : {}),
  });

  return {
    /** GET /repos/{owner}/{repo}: the repository's identity and default branch. */
    async getRepository(
      owner: string,
      repository: string,
    ): Promise<{ repository: RepositoryMetadata; rateLimit: RateLimitInfo }> {
      const path = repositoryPath(owner, repository);
      const token = await tokens.getToken();
      const response = await http.request({
        method: "GET",
        path,
        authorization: `Bearer ${token}`,
      });
      const data = response.data as Record<string, unknown> | null;

      if (
        typeof data?.id !== "number" ||
        !Number.isSafeInteger(data.id) ||
        typeof data.full_name !== "string" ||
        typeof data.private !== "boolean" ||
        typeof data.visibility !== "string" ||
        !VISIBILITIES.has(data.visibility) ||
        typeof data.default_branch !== "string" ||
        data.default_branch.length === 0 ||
        data.default_branch.length > 255
      ) {
        throw new GitHubError(
          "INVALID_RESPONSE",
          `GitHub's answer to GET ${path} did not describe a repository.`,
          { status: response.status, rateLimit: response.rateLimit },
        );
      }

      return {
        repository: {
          id: data.id,
          fullName: data.full_name,
          private: data.private,
          visibility: data.visibility as RepositoryMetadata["visibility"],
          defaultBranch: data.default_branch,
        },
        rateLimit: response.rateLimit,
      };
    },

    /** GET /repos/{owner}/{repo}/git/ref/heads/{branch}: the commit SHA the branch points to. */
    async getBranchHead(
      owner: string,
      repository: string,
      branch: string,
    ): Promise<{ sha: string; path: string; rateLimit: RateLimitInfo }> {
      const path = `${repositoryPath(owner, repository)}/git/ref/heads/${branchRefSegments(branch)}`;
      const token = await tokens.getToken();
      const response = await http.request({
        method: "GET",
        path,
        authorization: `Bearer ${token}`,
      });
      const data = response.data as Record<string, unknown> | null;
      const object = data?.object as Record<string, unknown> | null | undefined;

      if (
        data?.ref !== `refs/heads/${branch}` ||
        object?.type !== "commit" ||
        typeof object.sha !== "string" ||
        !/^[0-9a-f]{40}$/.test(object.sha)
      ) {
        throw new GitHubError(
          "INVALID_RESPONSE",
          `GitHub's answer to GET ${path} did not name a commit for that branch.`,
          { status: response.status, rateLimit: response.rateLimit },
        );
      }

      return { sha: object.sha, path, rateLimit: response.rateLimit };
    },

    /**
     * GET /repos/{owner}/{repo}/git/trees/{sha}?recursive=1, one request:
     * how many entries GitHub returned and whether it truncated the list.
     */
    async getTreeSummary(
      owner: string,
      repository: string,
      sha: string,
    ): Promise<{ entryCount: number; truncated: boolean; path: string; rateLimit: RateLimitInfo }> {
      const path = `${repositoryPath(owner, repository)}/git/trees/${commitShaSegment(sha)}`;
      const token = await tokens.getToken();
      const response = await http.request({
        method: "GET",
        path,
        query: { recursive: "1" },
        authorization: `Bearer ${token}`,
        maxResponseBytes: TREE_MAX_RESPONSE_BYTES,
      });
      const data = response.data as Record<string, unknown> | null;

      if (!Array.isArray(data?.tree) || typeof data.truncated !== "boolean") {
        throw new GitHubError(
          "INVALID_RESPONSE",
          `GitHub's answer to GET ${path} did not describe a tree.`,
          { status: response.status, rateLimit: response.rateLimit },
        );
      }

      return {
        entryCount: data.tree.length,
        truncated: data.truncated,
        path: `${path}?recursive=1`,
        rateLimit: response.rateLimit,
      };
    },

    /**
     * The archive spike: GET /repos/{owner}/{repo}/tarball/{sha}, the body
     * counted and discarded (see GitHubHttp.requestArchive).
     */
    async measureArchive(
      owner: string,
      repository: string,
      sha: string,
      maxBytes?: number,
    ): Promise<ArchiveMeasurement & { path: string }> {
      const path = `${repositoryPath(owner, repository)}/tarball/${commitShaSegment(sha)}`;
      const token = await tokens.getToken();
      const measurement = await http.requestArchive({
        path,
        authorization: `Bearer ${token}`,
        ...(maxBytes === undefined ? {} : { maxBytes }),
      });

      return { ...measurement, path };
    },
  };
}

export type GitHubAppClient = ReturnType<typeof createGitHubAppClient>;
