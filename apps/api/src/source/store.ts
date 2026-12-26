import type { Pool } from "pg";
import { RESULT } from "../analysis/service.js";
import type { SourceRequest } from "./protocol.js";

/** What the worker needs to know to fetch a file, from its own database only. */
export interface SourceFile {
  repositoryId: string;
  /** As decimal text: GitHub's ID of the repository that was analyzed. */
  gitHubId: string;
  fullName: string;
  commitSha: string;
  path: string;
  /** SHA-256 of the content that was analyzed. */
  contentHash: string;
}

/**
 * The file, if it belongs to a finished run that this user may see, of a
 * repository that is not being deleted; for anything else undefined. Asked by the
 * worker as `devmirror_worker`, whatever the API has already checked.
 */
export function createSourceStore(pool: Pool) {
  return {
    async file({ userId, runId, fileId }: SourceRequest): Promise<SourceFile | undefined> {
      const result = await pool.query<SourceFile>(
        `WITH ${RESULT}
         SELECT repository.id AS "repositoryId", repository.github_repo_id::text AS "gitHubId",
                repository.full_name AS "fullName", run.commit_sha AS "commitSha",
                file.path, file.content_hash AS "contentHash"
         FROM source
         JOIN analysis_runs AS run ON run.id = source.id
         JOIN repositories AS repository
           ON repository.id = run.repository_id AND repository.owner_user_id = $1
          AND repository.delete_requested_at IS NULL
         JOIN analysis_files AS file ON file.analysis_id = source.id AND file.id = $3`,
        [userId, runId, fileId],
      );
      return result.rows[0];
    },
  };
}

export type SourceStore = ReturnType<typeof createSourceStore>;
