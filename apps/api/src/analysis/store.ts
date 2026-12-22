import type { Pool, PoolClient } from "pg";
import type { ScannedFile, ScanSummary } from "../scanner/scan.js";
import {
  FAILED_RUN_RETENTION_DAYS,
  MAX_CLEAN_REQUEUES,
  MAX_RATE_LIMIT_WAIT_MS,
  MAX_STARTS,
} from "./config.js";
import type { AnalysisErrorCode } from "./errors.js";

/** The right to work on a run: valid until another worker claims it. */
export interface Claim {
  runId: string;
  /** Number of this claim. Every write below requires it to be the latest. */
  claim: number;
}

export interface ClaimedRun extends Claim {
  userId: string;
  requestedName: string;
  starts: number;
}

export interface ConfirmedRepository {
  gitHubId: number;
  fullName: string;
  defaultBranch: string;
  commitSha: string;
}

export type Stage = "FETCHING" | "SCANNING" | "FINALIZING";
export type RunCheck = "ok" | "cancelled" | "lost";

// "$1 = the run, $2 = the claim": a write by a worker that lost its run (for
// example after a stall) matches no row.
const MINE = "id = $1 AND claims = $2 AND status = 'RUNNING'";

/**
 * Serializes, per user, what must not overlap: the API's submit (quota, one
 * active run) and repository delete, and the worker tying a run to a
 * repository. Held until the transaction ends.
 */
export async function lockUserAnalyses(
  client: Pick<PoolClient, "query">,
  userId: string,
): Promise<void> {
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtextextended('devmirror:analyses:' || $1::text, 0))",
    [userId],
  );
}

/** The worker's side of analysis_runs, repositories and analysis_files. */
export function createAnalysisStore(pool: Pool) {
  async function transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    let broken: Error | undefined;

    try {
      await client.query("BEGIN");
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

  const changed = async (sql: string, values: unknown[]): Promise<boolean> =>
    ((await pool.query(sql, values)).rowCount ?? 0) > 0;

  const store = {
    /**
     * Starts an attempt, unless the run is over, cancelled or out of starts.
     * A run left RUNNING by a crashed worker can be claimed again.
     */
    async claim(runId: string): Promise<ClaimedRun | undefined> {
      const result = await pool.query<{
        claims: number;
        starts: number;
        user_id: string;
        requested_name: string;
      }>(
        `UPDATE analysis_runs
         SET status = 'RUNNING', stage = 'FETCHING', claims = claims + 1, starts = starts + 1,
             retry_at = NULL, started_at = COALESCE(started_at, now()), updated_at = now()
         WHERE id = $1 AND status IN ('PENDING', 'QUEUED', 'RUNNING')
           AND cancel_requested_at IS NULL AND starts < $2
         RETURNING claims, starts, user_id, requested_name`,
        [runId, MAX_STARTS],
      );
      const row = result.rows[0];

      if (row) {
        return {
          runId,
          claim: row.claims,
          starts: row.starts,
          userId: row.user_id,
          requestedName: row.requested_name,
        };
      }

      // Not claimable: end it if it is still active (no effect otherwise).
      await pool.query(
        `UPDATE analysis_runs
         SET status = CASE WHEN cancel_requested_at IS NULL THEN 'FAILED' ELSE 'CANCELLED' END,
             error_code = CASE WHEN cancel_requested_at IS NULL THEN 'INTERRUPTED' END,
             stage = NULL, retry_at = NULL, completed_at = now(), updated_at = now()
         WHERE id = $1 AND status IN ('PENDING', 'QUEUED', 'RUNNING')
           AND (cancel_requested_at IS NOT NULL OR starts >= $2)`,
        [runId, MAX_STARTS],
      );
      return undefined;
    },

    /** Whether the claim is still valid and nobody asked to cancel the run. */
    async check({ runId, claim }: Claim): Promise<RunCheck> {
      const result = await pool.query<{ cancelled: boolean }>(
        `SELECT cancel_requested_at IS NOT NULL AS cancelled FROM analysis_runs WHERE ${MINE}`,
        [runId, claim],
      );
      const row = result.rows[0];

      return row ? (row.cancelled ? "cancelled" : "ok") : "lost";
    },

    setStage({ runId, claim }: Claim, stage: Stage): Promise<boolean> {
      return changed(`UPDATE analysis_runs SET stage = $3, updated_at = now() WHERE ${MINE}`, [
        runId,
        claim,
        stage,
      ]);
    },

    /**
     * Records what GitHub confirmed: creates or updates the user's repository
     * and ties the run to it. Under the user's lock, so a concurrent delete
     * either sees the active run or comes first, and the repository is then
     * simply created again.
     */
    confirmRepository(
      run: ClaimedRun,
      repository: ConfirmedRepository,
      engineVersion: string,
    ): Promise<string | undefined> {
      return transaction(async (client) => {
        await lockUserAnalyses(client, run.userId);
        // A worker that lost the run must not write the repository either: it
        // may have been deleted together with the run.
        const mine = await client.query(`SELECT 1 FROM analysis_runs WHERE ${MINE} FOR UPDATE`, [
          run.runId,
          run.claim,
        ]);

        if (mine.rowCount !== 1) {
          return undefined;
        }

        const upserted = await client.query<{ id: string }>(
          `INSERT INTO repositories
             (owner_user_id, github_repo_id, full_name, visibility, default_branch, last_commit_sha)
           VALUES ($1, $2, $3, 'public', $4, $5)
           ON CONFLICT (owner_user_id, github_repo_id) DO UPDATE
             SET full_name = EXCLUDED.full_name, default_branch = EXCLUDED.default_branch,
                 last_commit_sha = EXCLUDED.last_commit_sha, updated_at = now()
           RETURNING id`,
          [
            run.userId,
            repository.gitHubId,
            repository.fullName,
            repository.defaultBranch,
            repository.commitSha,
          ],
        );
        const repositoryId = upserted.rows[0]!.id;
        await client.query(
          `UPDATE analysis_runs
           SET repository_id = $3, commit_sha = $4, branch_name = $5, engine_version = $6,
               updated_at = now()
           WHERE ${MINE}`,
          [
            run.runId,
            run.claim,
            repositoryId,
            repository.commitSha,
            repository.defaultBranch,
            engineVersion,
          ],
        );

        return repositoryId;
      });
    },

    /**
     * Completes the run with the user's earlier result for the same commit
     * and engine version, if there is one. The same rule as publish: a cancel
     * committed first wins.
     */
    reuse({ runId, claim }: Claim): Promise<boolean> {
      return changed(
        `UPDATE analysis_runs AS run
         SET status = 'COMPLETED', stage = NULL, reused_run_id = earlier.id,
             summary = earlier.summary, completed_at = now(), updated_at = now()
         FROM analysis_runs AS earlier
         WHERE run.id = $1 AND run.claims = $2 AND run.status = 'RUNNING'
           AND run.cancel_requested_at IS NULL
           AND earlier.user_id = run.user_id AND earlier.repository_id = run.repository_id
           AND earlier.commit_sha = run.commit_sha AND earlier.engine_version = run.engine_version
           AND earlier.status = 'COMPLETED' AND earlier.reused_run_id IS NULL`,
        [runId, claim],
      );
    },

    /**
     * Publishes the result: COMPLETED and every file in one transaction, or
     * nothing. The first statement decides the race with a cancellation: it
     * locks the row and, if the cancel was committed first, matches nothing;
     * a cancel that comes later waits for this commit and then finds a
     * finished run.
     */
    publish(
      { runId, claim }: Claim,
      files: readonly ScannedFile[],
      summary: ScanSummary,
    ): Promise<boolean> {
      return transaction(async (client) => {
        const completed = await client.query(
          `UPDATE analysis_runs
           SET status = 'COMPLETED', stage = NULL, summary = $3, completed_at = now(),
               updated_at = now()
           WHERE ${MINE} AND cancel_requested_at IS NULL`,
          [runId, claim, JSON.stringify(summary)],
        );

        if (completed.rowCount !== 1) {
          return false;
        }

        await client.query(
          `INSERT INTO analysis_files
             (analysis_id, path, language, content_hash, size_bytes, line_count, is_generated)
           SELECT $1, * FROM unnest($2::text[], $3::text[], $4::text[], $5::int[], $6::int[],
                                    $7::boolean[])`,
          [
            runId,
            files.map((file) => file.path),
            files.map((file) => file.language),
            files.map((file) => file.sha256),
            files.map((file) => file.size),
            files.map((file) => file.lines),
            files.map((file) => file.generated),
          ],
        );
        return true;
      });
    },

    /** Ends the attempt as CANCELLED if that was asked for, else as FAILED. */
    fail({ runId, claim }: Claim, code: AnalysisErrorCode, retryInMs?: number): Promise<boolean> {
      return changed(
        `UPDATE analysis_runs
         SET status = CASE WHEN cancel_requested_at IS NULL THEN 'FAILED' ELSE 'CANCELLED' END,
             error_code = CASE WHEN cancel_requested_at IS NULL THEN $3 END,
             retry_at = CASE WHEN cancel_requested_at IS NULL
                             THEN now() + $4::float8 * interval '1 millisecond' END,
             stage = NULL, completed_at = now(), updated_at = now()
         WHERE ${MINE}`,
        [runId, claim, code, retryInMs ?? null],
      );
    },

    /** Back to the queue after a transient failure, while starts remain. */
    retryLater({ runId, claim }: Claim, delayMs: number): Promise<boolean> {
      return changed(
        `UPDATE analysis_runs
         SET status = 'QUEUED', stage = NULL, updated_at = now(),
             retry_at = now() + $3::float8 * interval '1 millisecond'
         WHERE ${MINE} AND starts < $4`,
        [runId, claim, delayMs, MAX_STARTS],
      );
    },

    /** A rate-limit wait: gives the start back; at most 10 minutes per run in total. */
    waitForRateLimit({ runId, claim }: Claim, delayMs: number): Promise<boolean> {
      return changed(
        `UPDATE analysis_runs
         SET status = 'QUEUED', stage = NULL, starts = starts - 1, updated_at = now(),
             rate_limit_wait_ms = rate_limit_wait_ms + $3::int,
             retry_at = now() + $3::int * interval '1 millisecond'
         WHERE ${MINE} AND rate_limit_wait_ms + $3::int <= $4`,
        [runId, claim, Math.min(delayMs, MAX_RATE_LIMIT_WAIT_MS + 1), MAX_RATE_LIMIT_WAIT_MS],
      );
    },

    /** The worker is stopping: gives the start back, at most 10 times per run. */
    requeueForShutdown({ runId, claim }: Claim): Promise<boolean> {
      return changed(
        `UPDATE analysis_runs
         SET status = 'QUEUED', stage = NULL, starts = starts - 1,
             clean_requeues = clean_requeues + 1, updated_at = now()
         WHERE ${MINE} AND clean_requeues < $3`,
        [runId, claim, MAX_CLEAN_REQUEUES],
      );
    },

    async recordGitHubRequests(run: ClaimedRun, requests: number): Promise<void> {
      await pool.query(
        `INSERT INTO usage_records (user_id, operation_type, analysis_id, units_consumed)
         VALUES ($1, 'github_request', $2, $3)`,
        [run.userId, run.runId, requests],
      );
    },

    /** Runs the API accepted that no job exists for yet, oldest first. */
    async pending(): Promise<string[]> {
      const result = await pool.query<{ id: string }>(
        `SELECT id FROM analysis_runs WHERE status = 'PENDING' AND cancel_requested_at IS NULL
         ORDER BY created_at LIMIT 50`,
      );
      return result.rows.map((row) => row.id);
    },

    /** No effect if a worker has already claimed the run. */
    markQueued(runId: string): Promise<boolean> {
      return changed(
        `UPDATE analysis_runs SET status = 'QUEUED', updated_at = now()
         WHERE id = $1 AND status = 'PENDING'`,
        [runId],
      );
    },

    /** Cancels runs no worker is working on; a running one stops by itself. */
    async cancelWaiting(): Promise<string[]> {
      const result = await pool.query<{ id: string }>(
        `UPDATE analysis_runs
         SET status = 'CANCELLED', stage = NULL, retry_at = NULL, completed_at = now(),
             updated_at = now()
         WHERE status IN ('PENDING', 'QUEUED') AND cancel_requested_at IS NOT NULL
         RETURNING id`,
      );
      return result.rows.map((row) => row.id);
    },

    /**
     * Active runs without news for a while. One that waits on purpose
     * (retry_at) is quiet only once that time has passed as well.
     */
    async quiet(afterMs: number): Promise<string[]> {
      const result = await pool.query<{ id: string }>(
        `SELECT id FROM analysis_runs
         WHERE status IN ('QUEUED', 'RUNNING')
           AND GREATEST(updated_at, retry_at) < now() - $1::float8 * interval '1 millisecond'
         ORDER BY updated_at LIMIT 50`,
        [afterMs],
      );
      return result.rows.map((row) => row.id);
    },

    /** Ends a run whose job is gone. Checks again that it is still quiet. */
    interrupt(runId: string, afterMs: number): Promise<boolean> {
      return changed(
        `UPDATE analysis_runs
         SET status = CASE WHEN cancel_requested_at IS NULL THEN 'FAILED' ELSE 'CANCELLED' END,
             error_code = CASE WHEN cancel_requested_at IS NULL THEN 'INTERRUPTED' END,
             stage = NULL, retry_at = NULL, completed_at = now(), updated_at = now()
         WHERE id = $1 AND status IN ('QUEUED', 'RUNNING')
           AND GREATEST(updated_at, retry_at) < now() - $2::float8 * interval '1 millisecond'`,
        [runId, afterMs],
      );
    },

    /** Failed and cancelled runs are kept for 30 days; usage records stay. */
    async deleteOldRuns(): Promise<number> {
      const result = await pool.query(
        `DELETE FROM analysis_runs WHERE status IN ('FAILED', 'CANCELLED')
           AND completed_at < now() - $1::int * interval '1 day'`,
        [FAILED_RUN_RETENTION_DAYS],
      );
      return result.rowCount ?? 0;
    },
  };

  return store;
}

export type AnalysisStore = ReturnType<typeof createAnalysisStore>;
