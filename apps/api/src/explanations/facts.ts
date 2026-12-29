import type { Pool } from "pg";
import { createFlowService } from "../flows/service.js";
import type { ExplainedProject, KnownFile } from "./plan.js";
import type { ExplanationSource } from "./store.js";

/** Components that a page shows are small. A large one would push others out. */
const MAX_COMPONENT_BYTES = 9_000;
const MAX_COMPONENTS = 10;

export interface AnalyzedFile extends KnownFile {
  /** SHA-256 of the content that was analyzed. */
  contentHash: string;
}

export interface AnalyzedProject extends ExplainedProject {
  userId: string;
  runId: string;
  repositoryId: string;
  /** As decimal text: GitHub's ID of the repository that was analyzed. */
  gitHubId: string;
  fullName: string;
  commitSha: string;
  files: ReadonlyMap<string, AnalyzedFile>;
}

/**
 * Everything that is known about the source of an explanation, or undefined if it is
 * gone: from the worker's own database, always with the user it belongs to.
 */
export function createFactReader(pool: Pool) {
  const flows = createFlowService(pool);

  return async (
    source: Pick<ExplanationSource, "userId" | "repositoryId" | "commitSha" | "engineVersion">,
  ): Promise<AnalyzedProject | undefined> => {
    const runs = await pool.query<{ id: string; gitHubId: string; fullName: string }>(
      `SELECT run.id, r.github_repo_id::text AS "gitHubId", r.full_name AS "fullName"
       FROM analysis_runs run
       JOIN repositories r ON r.id = run.repository_id AND r.owner_user_id = run.user_id
         AND r.delete_requested_at IS NULL AND r.visibility = 'public'
       WHERE run.user_id = $1 AND run.repository_id = $2 AND run.commit_sha = $3
         AND run.engine_version = $4 AND run.status = 'COMPLETED' AND run.superseded_at IS NULL
         AND run.reused_run_id IS NULL
       ORDER BY run.completed_at DESC, run.id LIMIT 1`,
      [source.userId, source.repositoryId, source.commitSha, source.engineVersion],
    );
    const run = runs.rows[0];
    const everything = run && (await flows.everything(source.userId, run.id));

    if (!everything) {
      return undefined;
    }

    const files = await pool.query<AnalyzedFile & { path: string }>(
      `SELECT id, path, size_bytes AS "sizeBytes", line_count AS "lineCount",
              content_hash AS "contentHash"
       FROM analysis_files WHERE analysis_id = $1`,
      [run.id],
    );
    const pages = everything.overview.pages.map(({ place }) => place?.fileId ?? null);
    const imported = await pool.query<{ page: string; component: string }>(
      `SELECT page.path AS page, component.path AS component
       FROM relations relation
       JOIN analysis_files page
         ON page.analysis_id = $1 AND page.id = relation.source_file_id
       JOIN analysis_files component
         ON component.analysis_id = $1 AND component.id = relation.target_file_id
       WHERE relation.analysis_id = $1 AND relation.type = 'IMPORTS'
         AND relation.source_file_id = ANY ($2::uuid[])
         AND component.path ~ '\\.[jt]sx$' AND component.size_bytes < $3
       ORDER BY relation.position`,
      [run.id, pages.filter((id) => id !== null), MAX_COMPONENT_BYTES],
    );
    const imports = new Map<string, string[]>();

    for (const { page, component } of imported.rows) {
      const known = imports.get(page) ?? [];

      if (known.length < MAX_COMPONENTS && !known.includes(component)) {
        imports.set(page, [...known, component]);
      }
    }

    return {
      ...everything,
      userId: source.userId,
      runId: run.id,
      repositoryId: source.repositoryId,
      commitSha: source.commitSha,
      gitHubId: run.gitHubId,
      fullName: run.fullName,
      files: new Map(files.rows.map(({ path, ...file }) => [path, file])),
      imports,
    };
  };
}

export type FactReader = ReturnType<typeof createFactReader>;
