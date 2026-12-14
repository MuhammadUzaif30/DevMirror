import { type GitHubAppConfig, loadGitHubAppConfig } from "../config/github.js";
import { createGitHubAppClient } from "./client.js";
import { GitHubError } from "./errors.js";
import type { GitHubHttpOptions } from "./http.js";
import type { RateLimitInfo } from "./rate-limit.js";
import { redactSecrets } from "./redact.js";
import { repositoryPath } from "./repository-name.js";

export const RESOLVE_USAGE = "Usage: npm run github:resolve -- <owner>/<repo> [--archive]";

export const NOT_CONFIGURED_MESSAGE =
  "GitHub not configured: set GITHUB_APP_ID, GITHUB_APP_INSTALLATION_ID and GITHUB_APP_PRIVATE_KEY_FILE together. In Compose, export DEVMIRROR_GITHUB_APP_PRIVATE_KEY_FILE, GITHUB_APP_ID and GITHUB_APP_INSTALLATION_ID, then start the stack with scripts/dev-compose.mjs (see README).";

export interface ResolveDependencies {
  environment: NodeJS.ProcessEnv;
  /** One line of standard output. */
  out: (line: string) => void;
  /** One line of standard error. */
  err: (line: string) => void;
  /** Tests inject the configuration; by default it is read from the environment. */
  loadConfig?: (environment: NodeJS.ProcessEnv) => GitHubAppConfig;
  /** Tests inject fetch and the clock here. */
  http?: GitHubHttpOptions;
  /** Tests lower the archive cap here; the CLI always uses ARCHIVE_MAX_BYTES. */
  archiveMaxBytes?: number;
}

type FailureCode = "USAGE" | "NOT_CONFIGURED" | "CONFIG_INVALID" | "UNEXPECTED";

function describeRateLimit(rateLimit: RateLimitInfo | undefined): string {
  if (
    rateLimit === undefined ||
    (rateLimit.limit === undefined &&
      rateLimit.remaining === undefined &&
      rateLimit.resetEpochSeconds === undefined)
  ) {
    return "none";
  }

  const reset =
    rateLimit.resetEpochSeconds === undefined
      ? "unknown"
      : `${rateLimit.resetEpochSeconds} (${new Date(rateLimit.resetEpochSeconds * 1000).toISOString()})`;

  return [
    `limit ${rateLimit.limit ?? "unknown"}`,
    `remaining ${rateLimit.remaining ?? "unknown"}`,
    `used ${rateLimit.used ?? "unknown"}`,
    `reset ${reset}`,
    `resource ${rateLimit.resource ?? "unknown"}`,
  ].join(", ");
}

/**
 * `github:resolve <owner>/<repo> [--archive]`: the Phase 1b spike CLI. It
 * resolves a repository through the GitHub App (metadata, default branch,
 * its commit SHA, one recursive tree request) and, with --archive, measures
 * the archive download at that SHA. It prints identifiers, counts, statuses,
 * hosts and rate-limit headers only: never a token, key, Authorization header
 * or signed URL. Every output line is also passed through the redaction.
 * Returns the exit code: 0 success, 1 failure, 2 usage error.
 */
export async function runResolveCommand(
  args: readonly string[],
  dependencies: ResolveDependencies,
): Promise<number> {
  const print = (line: string) => dependencies.out(redactSecrets(line));
  const failWith = (code: FailureCode | GitHubError["code"], message: string, exitCode = 1) => {
    dependencies.err(redactSecrets(`github:resolve failed [${code}]: ${message}`));
    return exitCode;
  };

  const archive = args.includes("--archive");
  const positional = args.filter((argument) => argument !== "--archive");

  if (
    positional.length !== 1 ||
    positional[0]?.startsWith("-") ||
    args.filter((argument) => argument === "--archive").length > 1
  ) {
    return failWith("USAGE", RESOLVE_USAGE, 2);
  }

  const parts = (positional[0] as string).split("/");

  if (parts.length !== 2) {
    return failWith(
      "USAGE",
      `The repository must be written as <owner>/<repo>. ${RESOLVE_USAGE}`,
      2,
    );
  }

  const [owner, repository] = parts as [string, string];

  try {
    repositoryPath(owner, repository);
  } catch (error) {
    return failWith("INVALID_REPOSITORY_NAME", (error as Error).message, 2);
  }

  let config: GitHubAppConfig;

  try {
    config = (dependencies.loadConfig ?? loadGitHubAppConfig)(dependencies.environment);
  } catch (error) {
    // loadGitHubAppConfig's messages never contain the key's path or contents.
    return failWith(
      "CONFIG_INVALID",
      error instanceof Error ? error.message : "The GitHub App configuration is invalid.",
    );
  }

  if (!config.configured) {
    return failWith("NOT_CONFIGURED", NOT_CONFIGURED_MESSAGE);
  }

  const client = createGitHubAppClient(config, {
    log: { warn: (line) => dependencies.err(redactSecrets(line)) },
    ...dependencies.http,
  });

  try {
    const { repository: metadata, rateLimit: repositoryRateLimit } = await client.getRepository(
      owner,
      repository,
    );
    const head = await client.getBranchHead(owner, repository, metadata.defaultBranch);
    const tree = await client.getTreeSummary(owner, repository, head.sha);
    const repoLabel = `GET ${repositoryPath(owner, repository)}`;

    print(`repository: ${owner}/${repository}`);
    print(`repository id: ${metadata.id}`);
    print(`visibility: ${metadata.visibility}`);
    // Printed only after getBranchHead accepted the name (plain ASCII).
    print(`default branch: ${metadata.defaultBranch}`);
    print(`commit sha: ${head.sha}`);
    print(
      `tree: ${tree.entryCount} entries, truncated by GitHub: ${tree.truncated ? "yes" : "no"} (one request: GET ${tree.path})`,
    );
    print(`rate limit after ${repoLabel}: ${describeRateLimit(repositoryRateLimit)}`);
    print(`rate limit after GET ${head.path}: ${describeRateLimit(head.rateLimit)}`);
    print(`rate limit after GET ${tree.path}: ${describeRateLimit(tree.rateLimit)}`);

    if (archive) {
      const result = await client.measureArchive(
        owner,
        repository,
        head.sha,
        dependencies.archiveMaxBytes,
      );

      print(`archive request: GET ${result.path}`);
      print(`archive api status: ${result.apiStatus}`);
      print(`archive api rate limit: ${describeRateLimit(result.apiRateLimit)}`);
      print(
        `archive redirect host: ${result.redirect ? result.redirect.host : "none (no redirect)"}`,
      );
      print(`archive status: ${result.status}`);
      print(`archive content-type: ${result.contentType ?? "none"}`);
      print(`archive bytes: ${result.bytes} (cap ${result.maxBytes}; counted and discarded)`);
      print(`archive elapsed: ${result.elapsedMs} ms`);

      if (result.redirect) {
        print(`archive host rate limit: ${describeRateLimit(result.redirect.rateLimit)}`);
      }
    }

    return 0;
  } catch (error) {
    if (error instanceof GitHubError) {
      return failWith(error.code, error.message);
    }

    // Any other error's message is not known to be safe: name its type only.
    return failWith(
      "UNEXPECTED",
      `an unexpected ${error instanceof Error ? error.name : "non-error"} was thrown.`,
    );
  }
}
