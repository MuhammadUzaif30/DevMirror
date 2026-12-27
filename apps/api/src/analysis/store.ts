import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { insertInsights, summarizeFlows } from "../flows/store.js";
import type { ScanResult } from "../scanner/client.js";
import type { ScannedFile } from "../scanner/scan.js";
import type { Links, RelationFact, TargetKind } from "../scanner/relations.js";
import type { SymbolFact } from "../scanner/symbols.js";
import {
  BATCH_SIZE,
  DELETE_FILES,
  DELETE_ROWS,
  DELETE_RUNS,
  FAILED_RUN_RETENTION_DAYS,
  MAX_CLEAN_REQUEUES,
  MAX_RATE_LIMIT_WAIT_MS,
  MAX_STARTS,
} from "./config.js";
import { AnalysisError, type AnalysisErrorCode } from "./errors.js";
import { summarizeLinks } from "./relation-summary.js";

/** The right to work on a run: valid until another worker claims it. */
export interface Claim {
  runId: string;
  /** Number of this claim. Every write below requires it to be the latest. */
  claim: number;
}

export interface ClaimedRun extends Claim {
  userId: string;
  requestedName: string;
  /** Set for "Analyze again": the result to replace, of the same commit. */
  replaces?: { commitSha: string; branch: string };
  starts: number;
}

/** What the worker deletes in the background. */
export interface Deletion {
  kind: "repository" | "analysis";
  id: string;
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

/** Rolls a publish back: the run was cancelled or belongs to another worker. */
class NotPublishedError extends Error {}

/** Rows in groups of a bounded size. */
function* inBatches<T>(rows: Iterable<T>): Generator<T[]> {
  let batch: T[] = [];

  for (const row of rows) {
    batch.push(row);

    if (batch.length === BATCH_SIZE) {
      yield batch;
      batch = [];
    }
  }

  if (batch.length > 0) {
    yield batch;
  }
}

/** Every symbol of a result with its file's ID. */
function* symbolRows(files: readonly ScannedFile[], fileIds: readonly string[]) {
  for (const [index, file] of files.entries()) {
    for (const [position, symbol] of file.symbols.entries()) {
      yield { fileId: fileIds[index] as string, position, symbol };
    }
  }
}

/** The IDs of the files, in their order. */
async function insertFiles(
  client: PoolClient,
  runId: string,
  files: readonly ScannedFile[],
  outcomes: Links["outcomes"],
): Promise<string[]> {
  const inserted = await client.query<{ id: string; path: string }>(
    `INSERT INTO analysis_files
       (analysis_id, path, language, content_hash, size_bytes, line_count, is_generated,
        parse_status, reference_status, reference_counts)
     SELECT $1, * FROM unnest($2::text[], $3::text[], $4::text[], $5::int[], $6::int[],
                              $7::boolean[], $8::text[], $9::text[], $10::jsonb[])
     RETURNING id, path`,
    [
      runId,
      files.map((file) => file.path),
      files.map((file) => file.language),
      files.map((file) => file.sha256),
      files.map((file) => file.size),
      files.map((file) => file.lines),
      files.map((file) => file.generated),
      files.map((file) => file.parse),
      files.map((_file, index) => outcomes[index]?.status ?? null),
      files.map((_file, index) => {
        const counts = outcomes[index]?.counts;
        return counts ? JSON.stringify(counts) : null;
      }),
    ],
  );
  const ids = new Map(inserted.rows.map((row) => [row.path, row.id]));
  return files.map((file) => ids.get(file.path) as string);
}

async function insertSymbols(
  client: PoolClient,
  batch: readonly { fileId: string; position: number; symbol: SymbolFact }[],
): Promise<void> {
  await client.query(
    `INSERT INTO symbols
       (file_id, position, parent_position, kind, name, qualified_name, start_line,
        end_line, is_exported)
     SELECT * FROM unnest($1::uuid[], $2::int[], $3::int[], $4::text[], $5::text[],
                          $6::text[], $7::int[], $8::int[], $9::boolean[])`,
    [
      batch.map((row) => row.fileId),
      batch.map((row) => row.position),
      batch.map((row) => row.symbol.parent),
      batch.map((row) => row.symbol.kind),
      batch.map((row) => row.symbol.name),
      batch.map((row) => row.symbol.qualifiedName),
      batch.map((row) => row.symbol.startLine),
      batch.map((row) => row.symbol.endLine),
      batch.map((row) => row.symbol.exported),
    ],
  );
}

/**
 * Packages, routes and relations, a batch at a time. The positions in `links`
 * were checked against these files when the scanner's answer arrived; the
 * foreign keys check them once more.
 */
async function insertLinks(
  client: PoolClient,
  runId: string,
  { packages, routes, relations }: Links,
  fileIds: readonly string[],
  checkpoint: () => void,
): Promise<void> {
  const packageIds = packages.map(() => randomUUID() as string);
  const routeIds = routes.map(() => randomUUID() as string);

  for (const batch of inBatches(packages.entries())) {
    checkpoint();
    await client.query(
      `INSERT INTO external_packages (analysis_id, id, name)
       SELECT $1, * FROM unnest($2::uuid[], $3::text[])`,
      [runId, batch.map(([index]) => packageIds[index]), batch.map(([, name]) => name)],
    );
  }

  for (const batch of inBatches(routes.entries())) {
    checkpoint();
    await client.query(
      `INSERT INTO routes
         (analysis_id, id, file_id, framework, method, path, is_complete, start_line, end_line)
       SELECT $1, * FROM unnest($2::uuid[], $3::uuid[], $4::text[], $5::text[], $6::text[],
                                $7::boolean[], $8::int[], $9::int[])`,
      [
        runId,
        batch.map(([index]) => routeIds[index]),
        batch.map(([, route]) => fileIds[route.file]),
        batch.map(([, route]) => route.framework),
        batch.map(([, route]) => route.method),
        batch.map(([, route]) => route.path),
        batch.map(([, route]) => route.complete),
        batch.map(([, route]) => route.startLine),
        batch.map(([, route]) => route.endLine),
      ],
    );
  }

  const idFor = ({ target }: RelationFact, kinds: readonly TargetKind[], ids: readonly string[]) =>
    kinds.includes(target.kind) ? ids[target.index] : null;

  for (const batch of inBatches(relations.entries())) {
    checkpoint();
    await client.query(
      `INSERT INTO relations
         (analysis_id, position, type, source_file_id, source_position, target_file_id,
          target_position, target_package_id, target_route_id, method, confidence,
          candidate_group, is_type_only, start_line, end_line, occurrences)
       SELECT $1, * FROM unnest($2::int[], $3::text[], $4::uuid[], $5::int[], $6::uuid[],
                                $7::int[], $8::uuid[], $9::uuid[], $10::text[], $11::text[],
                                $12::int[], $13::boolean[], $14::int[], $15::int[], $16::int[])`,
      [
        runId,
        batch.map(([position]) => position),
        batch.map(([, row]) => row.type),
        batch.map(([, row]) => fileIds[row.file]),
        batch.map(([, row]) => row.symbol),
        batch.map(([, row]) => idFor(row, ["file", "symbol"], fileIds)),
        batch.map(([, row]) => row.target.symbol),
        batch.map(([, row]) => idFor(row, ["package"], packageIds)),
        batch.map(([, row]) => idFor(row, ["route"], routeIds)),
        batch.map(([, row]) => row.method),
        batch.map(([, row]) => row.confidence),
        batch.map(([, row]) => row.group),
        batch.map(([, row]) => row.typeOnly),
        batch.map(([, row]) => row.startLine),
        batch.map(([, row]) => row.endLine),
        batch.map(([, row]) => row.count),
      ],
    );
  }
}

/** Puts the run `runId` in the place of the earlier result that it names. */
async function replaceEarlier(client: PoolClient, runId: string, summary: string): Promise<void> {
  const replaced = await client.query<{ id: string }>(
    `UPDATE analysis_runs AS earlier SET superseded_at = now(), updated_at = now()
     FROM analysis_runs AS run
     WHERE run.id = $1 AND earlier.id = run.replaces_run_id AND earlier.user_id = run.user_id
       AND earlier.repository_id = run.repository_id AND earlier.commit_sha = run.commit_sha
       AND earlier.status = 'COMPLETED' AND earlier.reused_run_id IS NULL
       AND earlier.superseded_at IS NULL
     RETURNING earlier.id`,
    [runId],
  );

  if (replaced.rowCount !== 1) {
    // There is nothing to replace any more. The run ends, instead of staying active.
    throw new AnalysisError("INTERRUPTED");
  }

  await client.query(
    `UPDATE analysis_runs AS other
     SET reused_run_id = run.id, engine_version = run.engine_version, summary = $3,
         updated_at = now()
     FROM analysis_runs AS run
     WHERE run.id = $1 AND other.reused_run_id = $2 AND other.user_id = run.user_id`,
    [runId, replaced.rows[0]?.id, summary],
  );
}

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
        replaces_run_id: string | null;
      }>(
        `UPDATE analysis_runs
         SET status = 'RUNNING', stage = 'FETCHING', claims = claims + 1, starts = starts + 1,
             retry_at = NULL, started_at = COALESCE(started_at, now()), updated_at = now()
         WHERE id = $1 AND status IN ('PENDING', 'QUEUED', 'RUNNING')
           AND cancel_requested_at IS NULL AND starts < $2
         RETURNING claims, starts, user_id, requested_name, replaces_run_id`,
        [runId, MAX_STARTS],
      );
      const row = result.rows[0];

      if (row) {
        const replaced =
          row.replaces_run_id === null
            ? undefined
            : await pool.query<{ commitSha: string; branch: string }>(
                `SELECT commit_sha AS "commitSha", branch_name AS branch
                 FROM analysis_runs WHERE id = $1 AND user_id = $2`,
                [row.replaces_run_id, row.user_id],
              );
        return {
          runId,
          claim: row.claims,
          starts: row.starts,
          userId: row.user_id,
          requestedName: row.requested_name,
          ...(replaced?.rows[0] && { replaces: replaced.rows[0] }),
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
     * either sees the active run or comes first. A repository that is being
     * deleted is never brought back: the run fails, and works once it is gone.
     * A run that replaces a result must lead to the same repository again.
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
                 last_commit_sha = CASE WHEN $6 THEN repositories.last_commit_sha
                                        ELSE EXCLUDED.last_commit_sha END,
                 updated_at = now()
             WHERE repositories.delete_requested_at IS NULL
           RETURNING id`,
          [
            run.userId,
            repository.gitHubId,
            repository.fullName,
            repository.defaultBranch,
            repository.commitSha,
            // The commit of an earlier result says nothing about the latest one.
            run.replaces !== undefined,
          ],
        );
        const repositoryId = upserted.rows[0]?.id;

        if (repositoryId === undefined) {
          throw new AnalysisError("REPOSITORY_DELETING");
        }

        const same = await client.query(
          `SELECT 1 FROM analysis_runs AS run
           LEFT JOIN analysis_runs AS replaced
             ON replaced.id = run.replaces_run_id AND replaced.user_id = run.user_id
           WHERE run.id = $1 AND (run.replaces_run_id IS NULL OR replaced.repository_id = $2)`,
          [run.runId, repositoryId],
        );

        if (same.rowCount !== 1) {
          // Its name belongs to another repository by now.
          throw new AnalysisError("REPOSITORY_MOVED");
        }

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
            run.replaces?.branch ?? repository.defaultBranch,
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
           AND earlier.status = 'COMPLETED' AND earlier.reused_run_id IS NULL
           AND earlier.superseded_at IS NULL`,
        [runId, claim],
      );
    },

    /**
     * Publishes the result: COMPLETED, every file, symbol, relation and flow in
     * one transaction, or nothing. The run is completed last, so the row stays
     * free for a cancellation while the rows are written, and that last
     * statement decides the race: if a cancel was committed first it matches
     * nothing and everything is rolled back; a cancel that comes later waits
     * for this commit and then finds a finished run. An abort of `signal`
     * (cancellation, shutdown, deadline) is noticed between two batches.
     *
     * "Analyze again": the earlier result gives way in the same transaction, and
     * runs that show it show the new one. Until then, and if this fails, it stays
     * as it is.
     */
    async publish(
      { runId, claim }: Claim,
      { files, summary, parse, links, facts }: ScanResult,
      signal?: AbortSignal,
    ): Promise<boolean> {
      const mine = `${MINE} AND cancel_requested_at IS NULL`;

      try {
        await transaction(async (client) => {
          // Not a lock, only an early answer: the last statement asks again.
          const run = await client.query<{ replaces_run_id: string | null }>(
            `SELECT replaces_run_id FROM analysis_runs WHERE ${mine}`,
            [runId, claim],
          );

          if (run.rowCount !== 1) {
            throw new NotPublishedError();
          }

          const checkpoint = () => signal?.throwIfAborted();
          const fileIds = await insertFiles(client, runId, files, links.outcomes);

          for (const batch of inBatches(symbolRows(files, fileIds))) {
            checkpoint();
            await insertSymbols(client, batch);
          }

          await insertLinks(client, runId, links, fileIds, checkpoint);
          await insertInsights(
            client,
            runId,
            facts,
            new Map(files.map(({ path }, index) => [path, fileIds[index] as string])),
            checkpoint,
          );
          checkpoint();
          const result = JSON.stringify({
            ...summary,
            parse,
            relations: summarizeLinks(links),
            flows: summarizeFlows(facts),
          });

          if (run.rows[0]?.replaces_run_id) {
            await replaceEarlier(client, runId, result);
          }

          const completed = await client.query(
            `UPDATE analysis_runs
             SET status = 'COMPLETED', stage = NULL, summary = $3, completed_at = now(),
                 updated_at = now()
             WHERE ${mine}`,
            [runId, claim, result],
          );

          if (completed.rowCount !== 1) {
            throw new NotPublishedError();
          }
        });
        return true;
      } catch (error) {
        if (error instanceof NotPublishedError) {
          return false;
        }

        throw error;
      }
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

    async recordGitHubRequests(
      run: Pick<ClaimedRun, "userId" | "runId">,
      requests: number,
    ): Promise<void> {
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

    /** What the user deleted or replaced: repositories first, the oldest first. */
    async nextDeletion(): Promise<Deletion | undefined> {
      const result = await pool.query<Deletion>(
        `(SELECT 'repository' AS kind, id FROM repositories
          WHERE delete_requested_at IS NOT NULL ORDER BY delete_requested_at, id LIMIT 1)
         UNION ALL
         (SELECT 'analysis', id FROM analysis_runs
          WHERE superseded_at IS NOT NULL ORDER BY superseded_at, id LIMIT 1)
         LIMIT 1`,
      );
      return result.rows[0];
    },

    /**
     * One bounded step of deleting a repository or a replaced result; false once
     * it is gone, "busy" while another worker is at it. Each step is a transaction of its own and
     * starts from what is left, so it does not matter where the last one was
     * interrupted. All of them ask for the mark, and usage records
     * are not touched.
     *
     * One worker at a time: a statement that finds its rows deleted by somebody
     * else reports none, and the next one would delete all the rest at once.
     */
    deleteStep({ kind, id }: Deletion): Promise<boolean | "busy"> {
      return transaction(async (client) => {
        const lock = await client.query<{ mine: boolean }>(
          "SELECT pg_try_advisory_xact_lock(hashtextextended('devmirror:deleting', 0)) AS mine",
        );

        if (!lock.rows[0]?.mine) {
          return "busy";
        }

        const runs =
          kind === "repository"
            ? `SELECT run.id FROM analysis_runs AS run
               JOIN repositories AS repository ON repository.id = run.repository_id
               WHERE repository.id = $1 AND repository.delete_requested_at IS NOT NULL`
            : "SELECT id FROM analysis_runs WHERE id = $1 AND superseded_at IS NOT NULL";
        const deleted = async (sql: string, values: unknown[]) =>
          ((await client.query(sql, values)).rowCount ?? 0) > 0;

        return (
          (await deleted(
            `DELETE FROM relations WHERE (analysis_id, position) IN (
               SELECT analysis_id, position FROM relations WHERE analysis_id IN (${runs}) LIMIT $2)`,
            [id, DELETE_ROWS],
          )) ||
          (await deleted(
            `DELETE FROM external_packages WHERE id IN (
               SELECT id FROM external_packages WHERE analysis_id IN (${runs}) LIMIT $2)`,
            [id, DELETE_ROWS],
          )) ||
          (await deleted(
            `DELETE FROM symbol_uses WHERE (analysis_id, position) IN (
               SELECT analysis_id, position FROM symbol_uses WHERE analysis_id IN (${runs}) LIMIT $2)`,
            [id, DELETE_ROWS],
          )) ||
          (await deleted(
            `DELETE FROM insight_items WHERE (analysis_id, kind, position) IN (
               SELECT analysis_id, kind, position FROM insight_items
               WHERE analysis_id IN (${runs}) LIMIT $2)`,
            [id, DELETE_ROWS],
          )) ||
          // Their symbols and routes go with them.
          (await deleted(
            `DELETE FROM analysis_files WHERE id IN (
               SELECT id FROM analysis_files WHERE analysis_id IN (${runs}) LIMIT $2)`,
            [id, DELETE_FILES],
          )) ||
          (await deleted(`DELETE FROM analysis_runs WHERE id IN (${runs} LIMIT $2)`, [
            id,
            DELETE_RUNS,
          ])) ||
          (kind === "repository" &&
            (await deleted(
              "DELETE FROM repositories WHERE id = $1 AND delete_requested_at IS NOT NULL",
              [id],
            )))
        );
      });
    },
  };

  return store;
}

export type AnalysisStore = ReturnType<typeof createAnalysisStore>;
