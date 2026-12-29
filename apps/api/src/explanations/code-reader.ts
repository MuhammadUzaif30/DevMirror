import { createHash } from "node:crypto";
import { classifyFailure } from "../analysis/errors.js";
import type { GitHubAppClient } from "../github/client.js";
import { untilAborted } from "../net/until-aborted.js";
import type { SourceCache } from "../source/cache.js";
import { GITHUB_REQUESTS_RESERVED } from "../source/service.js";
import { codeLines, maySend } from "./code-text.js";
import type { AnalyzedProject } from "./facts.js";

/** Why the code cannot be read. Its message is a code, never a name or a path. */
export class CodeError extends Error {
  /** `GONE`: the repository is not public any more, is another one, or was removed. */
  readonly code: "GONE" | "LATER";
  readonly waitMs: number;

  constructor(code: "GONE" | "LATER", waitMs = 0) {
    super(`The code cannot be read: ${code}.`);
    this.name = "CodeError";
    this.code = code;
    this.waitMs = waitMs;
  }
}

const LATER_MS = 5 * 60_000;

export interface CodeReaderOptions {
  gitHub: Pick<GitHubAppClient, "getRepository" | "getFile">;
  cache: SourceCache;
  /** Records requests to GitHub for the user; never waited for. */
  record?: (project: AnalyzedProject, requests: number) => Promise<void>;
  now?: () => number;
}

const GONE: ReadonlySet<string> = new Set([
  "REPOSITORY_NOT_FOUND",
  "REPOSITORY_MOVED",
  "REPOSITORY_BLOCKED",
]);

function isAboutOneFile(error: unknown): boolean {
  const known = classifyFailure(error);
  return known?.kind === "final" && known.code !== "GITHUB_AUTH_FAILED";
}

function failure(error: unknown): unknown {
  if (error instanceof CodeError) {
    return error;
  }

  const known = classifyFailure(error);

  switch (known?.kind) {
    case undefined:
      return error;
    case "rate-limited":
      return new CodeError("LATER", known.waitMs);
    case "transient":
      return new CodeError("LATER", LATER_MS);
    case "final":
      // Everything else says something about GitHub or the App, and can pass.
      return GONE.has(known.code) ? new CodeError("GONE") : new CodeError("LATER", LATER_MS);
  }
}

/**
 * Reads files of an analysis from GitHub, at the analyzed commit and with the App's
 * token, in memory only. Before every use GitHub is asked if the repository is still
 * the same one and public: only then may its code be sent to the AI.
 */
export function createCodeReader({
  gitHub,
  cache,
  record = async () => undefined,
  now = Date.now,
}: CodeReaderOptions) {
  /** The lines of the files that can be sent. Others are missing in the answer, maybe all. */
  return async (
    project: AnalyzedProject,
    paths: readonly string[],
    signal: AbortSignal,
  ): Promise<Map<string, string[]>> => {
    const [owner = "", name = ""] = project.fullName.split("/");
    let requests = 1;

    try {
      const { repository, rateLimit } = await untilAborted(
        signal,
        gitHub.getRepository(owner, name, signal),
      );

      if (
        String(repository.id) !== project.gitHubId ||
        repository.private ||
        repository.visibility !== "public" ||
        repository.fullName.toLowerCase() !== project.fullName.toLowerCase()
      ) {
        cache.forget(project.repositoryId);
        throw new CodeError("GONE");
      }

      // Analyses go first.
      if (
        rateLimit.remaining !== undefined &&
        rateLimit.remaining < GITHUB_REQUESTS_RESERVED + paths.length
      ) {
        throw new CodeError(
          "LATER",
          Math.max(60_000, (rateLimit.resetEpochSeconds ?? 0) * 1_000 - now()),
        );
      }

      const found = new Map<string, string[]>();

      for (const path of paths) {
        const file = project.files.get(path);

        if (!file || !maySend(path, file.sizeBytes)) {
          continue;
        }

        const key = { repositoryId: project.repositoryId, commitSha: project.commitSha, path };
        let bytes = cache.get(key);

        if (!bytes) {
          requests += 1;
          bytes = await untilAborted(
            signal,
            gitHub.getFile(owner, name, project.commitSha, path, {
              // As long as it was: a longer one is not the analyzed content.
              maxBytes: Math.max(file.sizeBytes, 1),
              signal,
            }),
          ).catch((error: unknown) => {
            // One file that GitHub does not have, or not like this. The others may be there.
            if (isAboutOneFile(error)) {
              return undefined;
            }

            throw error;
          });

          if (!bytes) {
            continue;
          }

          // Not the content that was analyzed: the facts would not fit.
          if (createHash("sha256").update(bytes).digest("hex") !== file.contentHash) {
            continue;
          }

          cache.set(key, bytes);
        }

        const lines = codeLines(bytes);

        if (lines) {
          found.set(path, lines);
        }
      }

      return found;
    } catch (error) {
      signal.throwIfAborted();
      throw failure(error);
    } finally {
      void record(project, requests).catch(() => undefined);
    }
  };
}

export type CodeReader = ReturnType<typeof createCodeReader>;
