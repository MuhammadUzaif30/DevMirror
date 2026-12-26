import type { AnalysisFile, AnalysisRun, AnalysisSymbol } from "@devmirror/shared";
import type { Pool, PoolClient } from "pg";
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

const ACTIVE = "('PENDING', 'QUEUED', 'RUNNING')";

const RUN_COLUMNS = `
  run.id, run.repository_id, COALESCE(repository.full_name, run.requested_name) AS name,
  run.status, run.stage, run.commit_sha, run.branch_name, run.engine_version, run.starts,
  run.error_code, run.retry_at, run.summary, run.reused_run_id IS NOT NULL AS reused,
  run.cancel_requested_at IS NOT NULL AS cancel_requested, run.created_at, run.completed_at`;

/**
 * The runs a user may see, for $1 = the user. Every query starts from it: a run
 * of a repository that is being deleted no longer exists for anybody.
 */
const VISIBLE_RUNS = `
  analysis_runs AS run
  LEFT JOIN repositories AS repository
    ON repository.id = run.repository_id AND repository.owner_user_id = run.user_id
  WHERE run.user_id = $1
    AND (run.repository_id IS NULL
         OR (repository.id IS NOT NULL AND repository.delete_requested_at IS NULL))`;

/** The run $2, if it is finished and visible, as `source`: the one that holds its result. */
const RESULT = `
  WITH source AS (
    SELECT holder.id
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
  cancel_requested: boolean;
  created_at: Date;
  completed_at: Date | null;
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
    reused: row.reused,
    cancelRequested: row.cancel_requested,
    createdAt: row.created_at.toISOString(),
    completedAt: row.completed_at?.toISOString() ?? null,
  };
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

  return {
    /**
     * Stores a PENDING run and its usage record together. The user's lock
     * makes the checks and the inserts one step, so concurrent submits can
     * neither exceed the quota nor start two runs. The quota counts usage
     * records, which outlive runs and repositories.
     */
    submit(userId: string, name: string): Promise<SubmitResult> {
      return underUserLock(userId, async (client) => {
        const active = await client.query<{ id: string; same: boolean }>(
          `SELECT id, lower(requested_name) = lower($2) AND cancel_requested_at IS NULL AS same
           FROM analysis_runs WHERE user_id = $1 AND status IN ${ACTIVE}`,
          [userId, name],
        );
        const running = active.rows[0];

        if (running) {
          return running.same ? { kind: "existing", id: running.id } : { kind: "busy" };
        }

        const deleting = await client.query(
          `SELECT 1 FROM repositories
           WHERE owner_user_id = $1 AND lower(full_name) = lower($2)
             AND delete_requested_at IS NOT NULL`,
          [userId, name],
        );

        if (deleting.rowCount !== 0) {
          return { kind: "deleting" };
        }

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
          "INSERT INTO analysis_runs (user_id, requested_name) VALUES ($1, $2) RETURNING id",
          [userId, name],
        );
        const id = created.rows[0]!.id;
        await client.query(
          `INSERT INTO usage_records (user_id, operation_type, analysis_id, units_consumed)
           VALUES ($1, 'analysis', $2, 1)`,
          [userId, id],
        );
        return { kind: "created", id };
      });
    },

    async list(userId: string): Promise<AnalysisRun[]> {
      const result = await pool.query<RunRow>(
        `SELECT ${RUN_COLUMNS} FROM ${VISIBLE_RUNS}
         ORDER BY run.created_at DESC, run.id LIMIT ${RUN_LIST_LIMIT}`,
        [userId],
      );
      return result.rows.map(toRun);
    },

    async get(userId: string, runId: string): Promise<AnalysisRun | undefined> {
      const result = await pool.query<RunRow>(
        `SELECT ${RUN_COLUMNS} FROM ${VISIBLE_RUNS} AND run.id = $2`,
        [userId, runId],
      );
      return result.rows[0] && toRun(result.rows[0]);
    },

    /** One page of a finished run's files (of the earlier run it reuses, if any). */
    async files(userId: string, runId: string, page: number): Promise<AnalysisFile[]> {
      const result = await pool.query<AnalysisFile>(
        `${RESULT}
         SELECT file.id, file.path, file.language, file.size_bytes AS "sizeBytes",
                file.line_count AS "lineCount", file.is_generated AS "generated",
                file.parse_status AS "parseStatus"
         FROM source JOIN analysis_files AS file ON file.analysis_id = source.id
         ORDER BY file.path LIMIT ${FILES_PER_PAGE} OFFSET $3::int`,
        [userId, runId, (page - 1) * FILES_PER_PAGE],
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
        `${RESULT}
         SELECT file.parse_status,
                (SELECT count(*)::int FROM symbols WHERE symbols.file_id = file.id) AS total,
                symbol.position, symbol.kind, symbol.name,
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
            .map(({ kind, name, qualifiedName, startLine, endLine, exported }) => ({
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
