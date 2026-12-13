import type { GitHubAppConfig } from "../config/github.js";
import { GitHubError } from "./errors.js";
import { type GitHubHttpOptions, createGitHubHttp } from "./http.js";
import { createInstallationTokenProvider } from "./installation-token.js";
import type { RateLimitInfo } from "./rate-limit.js";
import { repositoryPath } from "./repository-name.js";

export interface RepositoryMetadata {
  id: number;
  fullName: string;
  private: boolean;
  defaultBranch: string;
}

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
          defaultBranch: data.default_branch,
        },
        rateLimit: response.rateLimit,
      };
    },
  };
}

export type GitHubAppClient = ReturnType<typeof createGitHubAppClient>;
