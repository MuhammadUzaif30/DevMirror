import type { AnalysisFile, AnalysisRun, AnalysisSymbol } from "@devmirror/shared";
import type { Pool, PoolClient } from "pg";
import { SHOWN_FIRST } from "../explanations/store.js";
import { projectSentence } from "../flows/words.js";
import type { FlowFacts, ProjectFact } from "../scanner/facts.js";
import { ENGINE_VERSION } from "./config.js";
import { lockUserAnalyses } from "./store.js";

/** Analyses a user may submit in any 24 hours. */
export const DAILY_ANALYSIS_LIMIT = 10;
export const RUN_LIST_LIMIT = 50;
export const FILES_PER_PAGE = 100;
export const SYMBOLS_PER_PAGE = 100;

/** One page of one file's symbols. */
export interface FileSymbols {
  parseStatus: AnalysisFile["parseStatus"];
  /** All symbols of the file, not only this page's. */
  total: number;
  symbols: AnalysisSymbol[];
}

export type SubmitResult =
  | { kind: "created" | "existing"; id: string }
  /** Another repository of this user is being analyzed. */
  | { kind: "busy" }
  /** The worker is still deleting the earlier results of this repository. */
  | { kind: "deleting" }
  | { kind: "quota"; retryAt: Date };

export type AgainResult =
  | Exclude<SubmitResult, { kind: "deleting" }>
  /** No finished result of this user. */
  | { kind: "missing" }
  /** Nothing in it was left out by a limit, or it is from an earlier version. */
  | { kind: "complete" };

const ACTIVE = "('PENDING', 'QUEUED', 'RUNNING')";

const RUN_COLUMNS = `
  run.id, run.repository_id, run.name,
  run.status, run.stage, run.commit_sha, run.branch_name, run.engine_version, run.starts,
  run.error_code, run.retry_at, run.summary, run.reused_run_id IS NOT NULL AS reused,
  COALESCE(run.reused_run_id, run.id) AS result_id,
  run.cancel_requested_at IS NOT NULL AS cancel_requested, run.created_at, run.completed_at,
  insight.project, insight.totals, shapes.pages, explained.about`;

/**
 * The runs of VISIBLE_RUNS with what a list says about their projects: two small rows
 * for each run, found by their keys, and none of the routes, flows or texts. Pages are
 * counted as the Overview draws them: one for each component and file of a website, however
 * many addresses it has. Shared parts are not pages.
 */
const withProjects = (runs: string) => `
  SELECT ${RUN_COLUMNS}
  FROM (SELECT run.*, COALESCE(repository.full_name, run.requested_name) AS name FROM ${runs}) AS run
  LEFT JOIN insights AS insight
    ON run.status = 'COMPLETED' AND insight.analysis_id = COALESCE(run.reused_run_id, run.id)
  LEFT JOIN LATERAL (
    SELECT count(DISTINCT (item.outline ->> 'app', item.outline ->> 'name',
                           COALESCE(item.outline -> 'place' ->> 0, item.key)))::int AS pages
    FROM insight_items AS item
    WHERE item.analysis_id = insight.analysis_id AND item.kind = 'page'
  ) AS shapes ON true
  LEFT JOIN LATERAL (
    -- What the user called wrong is not shown in a list either.
    SELECT CASE WHEN EXISTS (
      SELECT 1 FROM text_reports AS report
      WHERE report.user_id = run.user_id AND report.repository_id = run.repository_id
        AND report.texts @> jsonb_build_array(jsonb_build_object('kind', 'about', 'text', e.about))
    ) THEN NULL ELSE e.about END AS about
    FROM explanations AS e
    WHERE e.user_id = run.user_id AND e.repository_id = run.repository_id
      AND e.commit_sha = run.commit_sha AND e.engine_version = run.engine_version
    ORDER BY ${SHOWN_FIRST} LIMIT 1
  ) AS explained ON run.status = 'COMPLETED'
  ORDER BY run.created_at DESC, run.id`;

/**
 * The runs a user may see, for $1 = the user. Every query starts from it: a run
 * of a repository that is being deleted no longer exists for anybody, and
 * neither does a result that was replaced by a new one.
 */
const VISIBLE_RUNS = `
  analysis_runs AS run
  LEFT JOIN repositories AS repository
    ON repository.id = run.repository_id AND repository.owner_user_id = run.user_id
  WHERE run.user_id = $1 AND run.superseded_at IS NULL
    AND (run.repository_id IS NULL
         OR (repository.id IS NOT NULL AND repository.delete_requested_at IS NULL))`;

/**
 * The run $2, if it is finished and visible, as `source`: the one that holds its
 * result. Every query about a result reads through it, so none can leave the run
 * or the user. For use after WITH.
 */
export const RESULT = `
  source AS (
    SELECT holder.id, holder.commit_sha
    FROM (SELECT run.id, run.reused_run_id, run.user_id
          FROM ${VISIBLE_RUNS} AND run.id = $2 AND run.status = 'COMPLETED') AS asked
    JOIN analysis_runs AS holder
      ON holder.id = COALESCE(asked.reused_run_id, asked.id) AND holder.user_id = asked.user_id
  )`;

interface RunRow {
  id: string;
  repository_id: string | null;
  name: string;
  status: AnalysisRun["status"];
  stage: AnalysisRun["stage"];
  commit_sha: string | null;
  branch_name: string | null;
  engine_version: string | null;
  starts: number;
  error_code: string | null;
  retry_at: Date | null;
  summary: AnalysisRun["summary"];
  reused: boolean;
  result_id: string;
  cancel_requested: boolean;
  created_at: Date;
  completed_at: Date | null;
  project: ProjectFact | null;
  totals: FlowFacts["totals"] | null;
  pages: number;
  about: string | null;
}

function toRun(row: RunRow): AnalysisRun {
  return {
    id: row.id,
    repositoryId: row.repository_id,
    name: row.name,
    status: row.status,
    stage: row.stage,
    commitSha: row.commit_sha,
    branch: row.branch_name,
    engineVersion: row.engine_version,
    starts: row.starts,
    errorCode: row.error_code,
    retryAt: row.retry_at?.toISOString() ?? null,
    summary: row.summary,
    project:
      row.project === null || row.totals === null
        ? null
        : {
            about: row.about === null ? null : { text: row.about, writtenBy: "ai" },
            sentence: projectSentence(row.project.state, row.project.apps, row.project.reasons),
            pages: row.pages,
            routes: row.totals.routes,
            models: row.totals.models,
          },
    reused: row.reused,
    resultId: row.result_id,
    retryable: row.status === "COMPLETED" && isRetryable(row.engine_version, row.summary),
    cancelRequested: row.cancel_requested,
    createdAt: row.created_at.toISOString(),
    completedAt: row.completed_at?.toISOString() ?? null,
  };
}

/**
 * Whether analyzing the same commit again may find more: a file ran out of time,
 * was not parsed any more, or reached a limit. Not for results of an earlier
 * version: a newer result of that commit may exist already, and submitting the
 * repository again does not reuse them.
 */
export function isRetryable(
  engineVersion: string | null,
  summary: AnalysisRun["summary"],
): boolean {
  const { parse, relations, flows } = summary ?? {};
  return (
    engineVersion === ENGINE_VERSION &&
    ((parse !== undefined &&
      parse.files.timed_out + parse.files.not_parsed + parse.files.limit_reached > 0) ||
      (relations !== undefined && relations.files.timed_out + relations.files.limit_reached > 0) ||
      flows?.limited === true)
  );
}

/**
 * The API's side of the analyses. Every statement names the user: a run or
 * repository of somebody else is exactly like one that does not exist.
 */
export function createAnalysisService(pool: Pool) {
  /** Runs `work` in a transaction that holds the user's lock. */
  async function underUserLock<T>(
    userId: string,
    work: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await pool.connect();
    let broken: Error | undefined;

    try {
      await client.query("BEGIN");
      await lockUserAnalyses(client, userId);
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch((rollbackError: Error) => (broken = rollbackError));
      throw error;
    } finally {
      client.release(broken);
    }
  }

  /** The user's active run, if there is one; asked under the user's lock. */
  async function activeRun(client: PoolClient, userId: string) {
    const active = await client.query<{
      id: string;
      name: string;
      replaces: string | null;
      cancelled: boolean;
    }>(
      `SELECT id, lower(requested_name) AS name, replaces_run_id AS replaces,
              cancel_requested_at IS NOT NULL AS cancelled
       FROM analysis_runs WHERE user_id = $1 AND status IN ${ACTIVE}`,
      [userId],
    );
    return active.rows[0];
  }

  /**
   * Stores a PENDING run and its usage record together, if the quota allows it.
   * It counts usage records, which outlive runs and repositories.
   */
  async function start(
    client: PoolClient,
    userId: string,
    name: string,
    replaces: string | null = null,
  ): Promise<{ kind: "created"; id: string } | { kind: "quota"; retryAt: Date }> {
    const usage = await client.query<{ used: number; retry_at: Date | null }>(
      `SELECT COALESCE(sum(units_consumed), 0)::int AS used,
              min(created_at) + interval '24 hours' AS retry_at
       FROM usage_records
       WHERE user_id = $1 AND operation_type = 'analysis'
         AND created_at > now() - interval '24 hours'`,
      [userId],
    );
    const { used, retry_at: retryAt } = usage.rows[0]!;

    if (used >= DAILY_ANALYSIS_LIMIT) {
      return { kind: "quota", retryAt: retryAt ?? new Date() };
    }

    const created = await client.query<{ id: string }>(
      `INSERT INTO analysis_runs (user_id, requested_name, replaces_run_id)
       VALUES ($1, $2, $3) RETURNING id`,
      [userId, name, replaces],
    );
    const id = created.rows[0]!.id;
    await client.query(
      `INSERT INTO usage_records (user_id, operation_type, analysis_id, units_consumed)
       VALUES ($1, 'analysis', $2, 1)`,
      [userId, id],
    );
    return { kind: "created", id };
  }

  return {
    /**
     * Starts an analysis. The user's lock makes the checks and the inserts one
     * step, so concurrent submits can neither exceed the quota nor start two runs.
     */
    submit(userId: string, name: string): Promise<SubmitResult> {
      return underUserLock(userId, async (client): Promise<SubmitResult> => {
        const running = await activeRun(client, userId);

        if (running) {
          // "Analyze again" is about an earlier commit, a submit about the latest one.
          return running.name === name.toLowerCase() &&
            running.replaces === null &&
            !running.cancelled
            ? { kind: "existing", id: running.id }
            : { kind: "busy" };
        }

        const deleting = await client.query(
          `SELECT 1 FROM repositories
           WHERE owner_user_id = $1 AND lower(full_name) = lower($2)
             AND delete_requested_at IS NOT NULL`,
          [userId, name],
        );

        return deleting.rowCount !== 0 ? { kind: "deleting" } : start(client, userId, name);
      });
    },

    /**
     * Analyzes the commit of a finished result again. That result stays until the
     * new one is complete, and gives way to it at once.
     */
    again(userId: string, runId: string): Promise<AgainResult> {
      return underUserLock(userId, async (client): Promise<AgainResult> => {
        // Asked first: publishing does not wait for the lock. If the active run
        // takes this result's place meanwhile, the result is gone below.
        const running = await activeRun(client, userId);
        const result = await client.query<{
          id: string;
          name: string;
          engine: string | null;
          summary: AnalysisRun["summary"];
        }>(
          `WITH ${RESULT}
           SELECT run.id, repository.full_name AS name, run.engine_version AS engine, run.summary
           FROM source
           JOIN analysis_runs AS run ON run.id = source.id
           JOIN repositories AS repository ON repository.id = run.repository_id`,
          [userId, runId],
        );
        const earlier = result.rows[0];

        if (!earlier) {
          return { kind: "missing" };
        }

        if (running) {
          return running.replaces === earlier.id && !running.cancelled
            ? { kind: "existing", id: running.id }
            : { kind: "busy" };
        }

        return isRetryable(earlier.engine, earlier.summary)
          ? start(client, userId, earlier.name, earlier.id)
          : { kind: "complete" };
      });
    },

    /** Where a file of the user's finished run stands. The worker asks the same again. */
    async file(
      userId: string,
      runId: string,
      fileId: string,
    ): Promise<{ path: string; commitSha: string; repository: string } | undefined> {
      const result = await pool.query<{ path: string; commitSha: string; repository: string }>(
        `WITH ${RESULT}
         SELECT file.path, source.commit_sha AS "commitSha", repository.full_name AS repository
         FROM source
         JOIN analysis_files AS file ON file.analysis_id = source.id AND file.id = $3
         JOIN analysis_runs AS run ON run.id = source.id
         JOIN repositories AS repository ON repository.id = run.repository_id`,
        [userId, runId, fileId],
      );
      return result.rows[0];
    },

    async list(userId: string): Promise<AnalysisRun[]> {
      const result = await pool.query<RunRow>(
        withProjects(
          `${VISIBLE_RUNS} ORDER BY run.created_at DESC, run.id LIMIT ${RUN_LIST_LIMIT}`,
        ),
        [userId],
      );
      return result.rows.map(toRun);
    },

    async get(userId: string, runId: string): Promise<AnalysisRun | undefined> {
      const result = await pool.query<RunRow>(withProjects(`${VISIBLE_RUNS} AND run.id = $2`), [
        userId,
        runId,
      ]);
      return result.rows[0] && toRun(result.rows[0]);
    },

    /**
     * One page of a finished run's files (of the earlier run it reuses, if any),
     * or with `fileId` only that file, if it is one of them.
     */
    async files(
      userId: string,
      runId: string,
      page: number,
      fileId?: string,
    ): Promise<AnalysisFile[]> {
      const result = await pool.query<AnalysisFile>(
        `WITH ${RESULT}
         SELECT file.id, file.path, file.language, file.size_bytes AS "sizeBytes",
                file.line_count AS "lineCount", file.is_generated AS "generated",
                file.parse_status AS "parseStatus",
                file.reference_status AS "referenceStatus",
                file.reference_counts AS "referenceCounts"
         FROM source JOIN analysis_files AS file ON file.analysis_id = source.id
         WHERE $4::uuid IS NULL OR file.id = $4::uuid
         ORDER BY file.path LIMIT ${FILES_PER_PAGE} OFFSET $3::int`,
        [userId, runId, (page - 1) * FILES_PER_PAGE, fileId ?? null],
      );
      return result.rows;
    },

    /**
     * One page of the symbols of one file, in the order of the file's
     * analysis. Undefined unless the file belongs to this finished run of this
     * user (or to the user's earlier run it reuses).
     */
    async symbols(
      userId: string,
      runId: string,
      fileId: string,
      page: number,
    ): Promise<FileSymbols | undefined> {
      type Row = AnalysisSymbol & {
        parse_status: FileSymbols["parseStatus"];
        total: number;
        position: number | null;
      };
      const result = await pool.query<Row>(
        `WITH ${RESULT}
         SELECT file.parse_status,
                (SELECT count(*)::int FROM symbols WHERE symbols.file_id = file.id) AS total,
                symbol.position, symbol.id, symbol.kind, symbol.name,
                symbol.qualified_name AS "qualifiedName", symbol.start_line AS "startLine",
                symbol.end_line AS "endLine", symbol.is_exported AS "exported"
         FROM source
         JOIN analysis_files AS file ON file.analysis_id = source.id AND file.id = $3
         LEFT JOIN LATERAL (
           SELECT * FROM symbols WHERE symbols.file_id = file.id
           ORDER BY symbols.position LIMIT ${SYMBOLS_PER_PAGE} OFFSET $4::int
         ) AS symbol ON true
         ORDER BY symbol.position`,
        [userId, runId, fileId, (page - 1) * SYMBOLS_PER_PAGE],
      );
      const first = result.rows[0];

      return (
        first && {
          parseStatus: first.parse_status,
          total: first.total,
          symbols: result.rows
            // The one row of a file without symbols (on this page).
            .filter((row) => row.position !== null)
            .map(({ id, kind, name, qualifiedName, startLine, endLine, exported }) => ({
              id,
              kind,
              name,
              qualifiedName,
              startLine,
              endLine,
              exported,
            })),
        }
      );
    },

    /**
     * Asks for a cancellation; the worker ends the run. If the worker
     * publishes at the same moment, whoever commits first wins: this statement
     * then finds a finished run.
     */
    async cancel(userId: string, runId: string): Promise<"requested" | "finished" | "missing"> {
      const result = await pool.query(
        `UPDATE analysis_runs SET cancel_requested_at = COALESCE(cancel_requested_at, now())
         WHERE id = $2 AND user_id = $1 AND status IN ${ACTIVE}`,
        [userId, runId],
      );

      if (result.rowCount === 1) {
        return "requested";
      }

      const exists = await pool.query(`SELECT 1 FROM ${VISIBLE_RUNS} AND run.id = $2`, [
        userId,
        runId,
      ]);
      return exists.rowCount === 1 ? "finished" : "missing";
    },

    /**
     * Marks a repository as being deleted, unless one of its runs is active (or
     * an active run names it but is not tied to it yet). Nothing shows it from
     * then on; the worker deletes its runs, files, symbols and relations.
     */
    deleteRepository(
      userId: string,
      repositoryId: string,
    ): Promise<"deleting" | "active" | "missing"> {
      return underUserLock(userId, async (client) => {
        const marked = await client.query(
          `UPDATE repositories AS repository SET delete_requested_at = now()
           WHERE repository.id = $2 AND repository.owner_user_id = $1
             AND repository.delete_requested_at IS NULL
             AND NOT EXISTS (
               SELECT 1 FROM analysis_runs AS run
               WHERE run.user_id = $1 AND run.status IN ${ACTIVE}
                 AND (run.repository_id = repository.id
                      OR lower(run.requested_name) = lower(repository.full_name)))`,
          [userId, repositoryId],
        );

        if (marked.rowCount === 1) {
          return "deleting";
        }

        const exists = await client.query(
          `SELECT 1 FROM repositories
           WHERE id = $2 AND owner_user_id = $1 AND delete_requested_at IS NULL`,
          [userId, repositoryId],
        );
        return exists.rowCount === 1 ? "active" : "missing";
      });
    },
  };
}

export type AnalysisService = ReturnType<typeof createAnalysisService>;
