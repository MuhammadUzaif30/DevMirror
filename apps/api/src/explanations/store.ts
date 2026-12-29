import type { ExplanationTexts } from "@devmirror/shared";
import type { Pool, PoolClient } from "pg";
import { DAY_START, NEXT_DAY } from "./limits.js";

/** What texts are made from. The same source is never explained twice. */
export interface ExplanationSource {
  userId: string;
  repositoryId: string;
  commitSha: string;
  engineVersion: string;
  instructionsVersion: string;
  model: string;
}

/** The right to work on an explanation: valid until another worker claims it. */
export interface ExplanationClaim {
  id: string;
  claim: number;
}

export interface ClaimedExplanation extends ExplanationClaim, ExplanationSource {
  /** Groups that are saved already: never ask for them again. */
  savedGroups: number[];
}

export type WaitReason = "day_limit" | "retry";

/** Explained analyses of one user in one day of the provider. */
export const EXPLANATIONS_PER_USER_AND_DAY = 5;
export const EXPLANATION_MAX_STARTS = 3;
/**
 * A running explanation without a sign of life for so long belonged to a worker
 * that is gone. Longer than the longest request to the AI.
 */
export const EXPLANATION_STALE_MINUTES = 15;

// "$1 = the explanation, $2 = the claim": a worker that lost it, or one whose
// repository is being deleted, matches no row.
const MINE = `e.id = $1 AND e.claims = $2 AND e.status = 'RUNNING'
  AND EXISTS (SELECT 1 FROM repositories r
              WHERE r.id = e.repository_id AND r.delete_requested_at IS NULL)`;

const HAS_TEXTS = "EXISTS (SELECT 1 FROM explanation_groups g WHERE g.explanation_id = e.id)";
/** Explanations of the same user that got their first texts today. */
const USED_TODAY = `(SELECT count(*) FROM usage_records u
  WHERE u.user_id = e.user_id AND u.operation_type = 'explanation'
    AND u.created_at >= ${DAY_START})`;

/** The worker's side of explanations and their groups. */
export function createExplanationStore(pool: Pool) {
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

  /** Ends it: complete, partial, or failed if not a single group was saved. */
  async function finish({ id, claim }: ExplanationClaim, errorCode = "NO_TEXTS"): Promise<void> {
    await pool.query(
      `UPDATE explanations e
       SET status = CASE WHEN saved.count = 0 THEN 'FAILED'
                         WHEN saved.count = e.groups THEN 'COMPLETED' ELSE 'PARTIAL' END,
           error_code = CASE WHEN saved.count = 0 THEN $3 END,
           completed_at = now(), updated_at = now()
       FROM (SELECT count(*) AS count FROM explanation_groups WHERE explanation_id = $1) AS saved
       WHERE e.id = $1 AND e.claims = $2 AND e.status = 'RUNNING'`,
      [id, claim, errorCode],
    );
  }

  return {
    /**
     * Puts an explanation at the end of the line. False if there is one for the
     * same source already, or no such repository of this user. One that failed, or
     * lacks some texts, gets a new chance the next day and keeps what it has.
     */
    request(source: ExplanationSource): Promise<boolean> {
      return changed(
        `INSERT INTO explanations
           (user_id, repository_id, commit_sha, engine_version, instructions_version, model)
         SELECT owner_user_id, id, $3, $4, $5, $6 FROM repositories
         WHERE id = $2 AND owner_user_id = $1 AND delete_requested_at IS NULL
         ON CONFLICT (repository_id, commit_sha, engine_version, instructions_version, model)
         DO UPDATE SET status = 'WAITING', error_code = NULL, completed_at = NULL, starts = 0,
                       created_at = now(), updated_at = now()
           WHERE explanations.status IN ('FAILED', 'PARTIAL')
             AND explanations.completed_at < ${DAY_START}`,
        [
          source.userId,
          source.repositoryId,
          source.commitSha,
          source.engineVersion,
          source.instructionsVersion,
          source.model,
        ],
      );
    },

    /**
     * Takes the oldest explanation whose time has come, also one that a crashed
     * worker left behind. Whoever has had enough today waits until tomorrow, and the
     * next one in the line gets the turn.
     */
    claimNext(): Promise<ClaimedExplanation | undefined> {
      return transaction(async (client) => {
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended('devmirror:explanations', 0))",
        );
        await client.query(
          `UPDATE explanations e
           SET status = CASE WHEN saved.any THEN 'PARTIAL' ELSE 'FAILED' END,
               error_code = CASE WHEN saved.any THEN NULL ELSE 'INTERRUPTED' END,
               completed_at = now(), updated_at = now()
           FROM (SELECT o.id, EXISTS (SELECT 1 FROM explanation_groups g
                                      WHERE g.explanation_id = o.id) AS any
                 FROM explanations o WHERE o.status = 'RUNNING') AS saved
           WHERE saved.id = e.id AND e.status = 'RUNNING' AND e.starts >= $1
             AND e.updated_at < now() - make_interval(mins => $2)`,
          [EXPLANATION_MAX_STARTS, EXPLANATION_STALE_MINUTES],
        );
        // All at once, so that a long line of one user costs one statement.
        await client.query(
          `UPDATE explanations e SET waits_for = 'user_limit', continues_at = ${NEXT_DAY},
                                     updated_at = now()
           WHERE e.status = 'WAITING' AND NOT ${HAS_TEXTS}
             AND (e.continues_at IS NULL OR e.continues_at <= now())
             AND ${USED_TODAY} >= $1`,
          [EXPLANATIONS_PER_USER_AND_DAY],
        );
        const claimed = await client.query<{
          id: string;
          claims: number;
          user_id: string;
          repository_id: string;
          commit_sha: string;
          engine_version: string;
          instructions_version: string;
          model: string;
        }>(
          `UPDATE explanations
           SET status = 'RUNNING', claims = claims + 1, starts = starts + 1, waits_for = NULL,
               continues_at = NULL, updated_at = now()
           WHERE id = (
             SELECT e.id FROM explanations e
             JOIN repositories r ON r.id = e.repository_id AND r.delete_requested_at IS NULL
             WHERE e.starts < $1
               -- An analysis that was replaced by a newer commit needs no texts.
               AND EXISTS (SELECT 1 FROM analysis_runs run
                           WHERE run.repository_id = e.repository_id AND run.status = 'COMPLETED'
                             AND run.commit_sha = e.commit_sha
                             AND run.engine_version = e.engine_version)
               -- What others are writing for the same user may count in a moment.
               AND (${HAS_TEXTS} OR $3 > ${USED_TODAY} +
                    (SELECT count(*) FROM explanations o
                     WHERE o.user_id = e.user_id AND o.id <> e.id AND o.status = 'RUNNING'
                       AND NOT EXISTS (SELECT 1 FROM explanation_groups g
                                       WHERE g.explanation_id = o.id)))
               -- The day of the whole app is used up: nobody gets a turn, and the order stays.
               AND NOT EXISTS (SELECT 1 FROM explanations d
                               WHERE d.status = 'WAITING' AND d.waits_for = 'day_limit'
                                 AND d.continues_at > now())
               AND ((e.status = 'WAITING' AND (e.continues_at IS NULL OR e.continues_at <= now()))
                 OR (e.status = 'RUNNING' AND e.updated_at < now() - make_interval(mins => $2)))
             ORDER BY e.created_at, e.id LIMIT 1
             FOR UPDATE OF e
           )
           RETURNING id, claims, user_id, repository_id, commit_sha, engine_version,
                     instructions_version, model`,
          [EXPLANATION_MAX_STARTS, EXPLANATION_STALE_MINUTES, EXPLANATIONS_PER_USER_AND_DAY],
        );
        const row = claimed.rows[0];

        if (!row) {
          return undefined;
        }

        const saved = await client.query<{ position: number }>(
          "SELECT position FROM explanation_groups WHERE explanation_id = $1 ORDER BY position",
          [row.id],
        );
        return {
          id: row.id,
          claim: row.claims,
          userId: row.user_id,
          repositoryId: row.repository_id,
          commitSha: row.commit_sha,
          engineVersion: row.engine_version,
          instructionsVersion: row.instructions_version,
          model: row.model,
          savedGroups: saved.rows.map(({ position }) => position),
        };
      });
    },

    /** How many groups there are. Also a sign of life. False: stop, it is no longer yours. */
    setGroups({ id, claim }: ExplanationClaim, groups: number): Promise<boolean> {
      return changed(`UPDATE explanations e SET groups = $3, updated_at = now() WHERE ${MINE}`, [
        id,
        claim,
        groups,
      ]);
    },

    /** Call it before every request to the AI. False: stop, nobody wants the answer. */
    isMine({ id, claim }: ExplanationClaim): Promise<boolean> {
      return changed(`UPDATE explanations e SET updated_at = now() WHERE ${MINE}`, [id, claim]);
    },

    /**
     * Saves a checked group. The first one stays if it is saved twice. The first
     * group of an explanation counts for the user: one that gets nothing is free.
     */
    saveGroup(
      { id, claim }: ExplanationClaim,
      position: number,
      texts: ExplanationTexts,
    ): Promise<boolean> {
      return transaction(async (client) => {
        const mine = await client.query(
          `UPDATE explanations e SET updated_at = now()
           WHERE ${MINE} AND e.groups > $3`,
          [id, claim, position],
        );

        if (mine.rowCount !== 1) {
          return false;
        }

        await client.query(
          `INSERT INTO usage_records (user_id, operation_type, repository_id, units_consumed)
           SELECT e.user_id, 'explanation', e.repository_id, 1 FROM explanations e
           WHERE e.id = $1 AND NOT ${HAS_TEXTS}`,
          [id],
        );
        await client.query(
          `INSERT INTO explanation_groups (explanation_id, position, texts) VALUES ($1, $2, $3)
           ON CONFLICT DO NOTHING`,
          [id, position, JSON.stringify(texts)],
        );
        return true;
      });
    },

    /**
     * Gives it back, at its old place in the line. A wait for a limit or a clean
     * shutdown (no reason) is not a failed start; "retry" is one, and after the
     * last one it ends with what is saved.
     */
    async release(
      mine: ExplanationClaim,
      wait?: { reason: WaitReason; until: Date },
    ): Promise<void> {
      const isRetry = wait?.reason === "retry";
      const released = await changed(
        `UPDATE explanations
         SET status = 'WAITING', waits_for = $3, continues_at = $4, updated_at = now(),
             starts = starts - CASE WHEN $5 THEN 0 ELSE 1 END
         WHERE id = $1 AND claims = $2 AND status = 'RUNNING' AND (NOT $5 OR starts < $6)`,
        [
          mine.id,
          mine.claim,
          wait?.reason ?? null,
          wait?.until ?? null,
          isRetry,
          EXPLANATION_MAX_STARTS,
        ],
      );

      if (!released && isRetry) {
        await finish(mine, "NO_ANSWER");
      }
    },

    finish,
  };
}

export type ExplanationStore = ReturnType<typeof createExplanationStore>;
