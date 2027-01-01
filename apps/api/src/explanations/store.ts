import type { ExplanationTexts } from "@devmirror/shared";
import type { Pool, PoolClient } from "pg";
import { DEFAULT_AI_REQUESTS_PER_DAY } from "../config/ai.js";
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
  /** What the saved groups were asked about (hashes): never ask for them again. */
  saved: string[];
  /** 1 to EXPLANATION_MAX_STARTS. Waits for a limit do not count. */
  starts: number;
  /** How often a group (by its hash) got no usable answer. */
  failures: Readonly<Record<string, number>>;
  /** Requests to the AI until others get their turn. At least 1. */
  requestsLeft: number;
}

/** Which texts are made at the moment. */
export type Writing = Pick<ExplanationSource, "instructionsVersion" | "model">;

/** One checked answer. */
export interface AnsweredGroup {
  /** SHA-256 of the items that it was asked about. */
  asked: string;
  texts: ExplanationTexts;
  /** What the project is about, if this group was asked for it and it can be shown. */
  about?: string | undefined;
}

/** `day_limit` and `refused` hold everybody; `retry` only this one, and it counts as a start. */
export type WaitReason = "day_limit" | "refused" | "retry";

/** Explained analyses of one user in one day of the provider. */
export const EXPLANATIONS_PER_USER_AND_DAY = 5;
export const EXPLANATION_MAX_STARTS = 3;
/**
 * A running explanation without a sign of life for so long belonged to a worker
 * that is gone. A worker gives one every few seconds, also while it waits.
 */
export const EXPLANATION_STALE_MINUTES = 5;
/** States of an analysis that found something to explain. */
export const WITH_TEXTS = "('ready', 'partial')";
/**
 * How to ask for the explanation of a source, for $1 = the user. The newest finished one
 * is shown until a newer one, with other instructions or another model, is finished.
 */
export const SHOWN_FIRST = `e.status = 'COMPLETED' DESC, e.status = 'PARTIAL' DESC,
  EXISTS (SELECT 1 FROM explanation_groups g WHERE g.explanation_id = e.id) DESC,
  e.created_at DESC, e.id`;

/** Finished analyses that get their place in the line at once. */
const ENQUEUE_AT_ONCE = 50;

// "$1 = the explanation, $2 = the claim": a worker that lost it, one that was told to
// stop, or one whose repository is being deleted, matches no row.
const MINE = `e.id = $1 AND e.claims = $2 AND e.status = 'RUNNING'
  AND e.cancel_requested_at IS NULL
  AND EXISTS (SELECT 1 FROM repositories r
              WHERE r.id = e.repository_id AND r.delete_requested_at IS NULL)`;

const HAS_TEXTS = "EXISTS (SELECT 1 FROM explanation_groups g WHERE g.explanation_id = e.id)";
/** Explanations of the same user that got their first texts today. */
const USED_TODAY = `(SELECT count(*) FROM usage_records u
  WHERE u.user_id = e.user_id AND u.operation_type = 'explanation'
    AND u.created_at >= ${DAY_START})`;

/** The latest finished analysis of the repository is another one: nobody needs these texts. */
const IS_REPLACED = `NOT EXISTS (
  SELECT 1 FROM (
    SELECT run.commit_sha, run.engine_version FROM analysis_runs run
    WHERE run.repository_id = e.repository_id AND run.user_id = e.user_id
      AND run.status = 'COMPLETED' AND run.superseded_at IS NULL
    ORDER BY run.completed_at DESC, run.id LIMIT 1
  ) latest
  WHERE latest.commit_sha = e.commit_sha AND latest.engine_version = e.engine_version)`;

/**
 * Whether anybody waits for texts of repository `r`: its analysis was finished since AI is
 * on (with these instructions and this model), or somebody opened it since then. All the
 * others would use up the requests of many days for nobody.
 */
const isWanted = (analyzedAt: string) => `EXISTS (
  SELECT 1 FROM ai_status s
  WHERE s.is_on AND (${analyzedAt} >= s.on_since OR r.texts_wanted_at >= s.on_since))`;

/**
 * The explanation whose turn it is, also one that a crashed worker left behind. The one
 * with the fewest whole turns first, so nobody waits longer than the requests of one day
 * for a project that gets no answers. Then one that is begun, then the newest analysis.
 * $1 = most starts, $2 = minutes without a sign of life, $3 = most of one user and day,
 * $4 = version of the instructions, $5 = model, $6 = requests of one turn.
 */
const NEXT = `
  SELECT e.id, e.claims FROM explanations e
  JOIN repositories r ON r.id = e.repository_id AND r.delete_requested_at IS NULL
    -- Nothing of a private repository is ever sent anywhere.
    AND r.visibility = 'public'
  WHERE e.starts < $1 AND e.instructions_version = $4 AND e.model = $5
    AND e.cancel_requested_at IS NULL
    AND NOT ${IS_REPLACED}
    -- What others are writing for the same user may count in a moment.
    AND (${HAS_TEXTS} OR $3 > ${USED_TODAY} +
         (SELECT count(*) FROM explanations o
          WHERE o.user_id = e.user_id AND o.id <> e.id AND o.status = 'RUNNING'
            AND o.updated_at >= now() - make_interval(mins => $2)
            AND NOT EXISTS (SELECT 1 FROM explanation_groups g WHERE g.explanation_id = o.id)))
    -- The day of the whole app is used up, or the AI refuses everything: nobody gets a
    -- turn, and the order stays.
    AND NOT EXISTS (SELECT 1 FROM explanations d
                    WHERE d.status = 'WAITING' AND d.waits_for IN ('day_limit', 'refused')
                      AND d.continues_at > now())
    AND ((e.status = 'WAITING' AND (e.continues_at IS NULL OR e.continues_at <= now()))
      OR (e.status = 'RUNNING' AND e.updated_at < now() - make_interval(mins => $2)))
  ORDER BY e.requests / $6, (e.requests > 0 OR ${HAS_TEXTS}) DESC, e.analyzed_at DESC, e.id
  LIMIT 1`;
const nextValues = ({ instructionsVersion, model }: Writing, requestsPerTurn: number) => [
  EXPLANATION_MAX_STARTS,
  EXPLANATION_STALE_MINUTES,
  EXPLANATIONS_PER_USER_AND_DAY,
  instructionsVersion,
  model,
  requestsPerTurn,
];

/**
 * The worker's side of explanations and their groups. `requestsPerTurn`: so many requests
 * may one project use before others get their turn; the app has as many in one day.
 */
export function createExplanationStore(
  pool: Pool,
  { requestsPerTurn = DEFAULT_AI_REQUESTS_PER_DAY }: { requestsPerTurn?: number } = {},
) {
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

  /**
   * Ends or marks what no worker will touch any more, so that no state is left for ever.
   * Every round does it, whether there is work or not. `writing`: undefined if AI is off.
   */
  async function tidy(client: Pool | PoolClient, writing?: Writing): Promise<void> {
    const end = (code: string, where: string, values: unknown[] = [], more = "") =>
      client.query(
        `UPDATE explanations e
         SET status = CASE WHEN ${HAS_TEXTS} THEN 'PARTIAL' ELSE 'FAILED' END,
             error_code = CASE WHEN ${HAS_TEXTS} THEN NULL ELSE '${code}' END,
             waits_for = NULL, continues_at = NULL, completed_at = now(), updated_at = now()
             ${more}
         WHERE e.status IN ('WAITING', 'RUNNING') AND ${where}`,
        values,
      );

    await end("CANCELLED", "e.cancel_requested_at IS NOT NULL");
    // Its last worker is gone, and there is no start left.
    await end(
      "INTERRUPTED",
      `e.status = 'RUNNING' AND e.starts >= $1
         AND e.updated_at < now() - make_interval(mins => $2)`,
      [EXPLANATION_MAX_STARTS, EXPLANATION_STALE_MINUTES],
    );
    await end("REPLACED", IS_REPLACED, [], ", replaced_at = now()");

    if (!writing) {
      return;
    }

    // From a time before AI was turned on, never begun, and nobody opened it.
    await end(
      "REPLACED",
      `e.status = 'WAITING' AND e.requests = 0 AND NOT ${HAS_TEXTS}
         AND NOT EXISTS (SELECT 1 FROM repositories r
                         WHERE r.id = e.repository_id AND ${isWanted("e.analyzed_at")})`,
      [],
      ", replaced_at = now()",
    );
    // Waits for a worker with instructions or a model that are not used any more.
    await end(
      "REPLACED",
      `(e.instructions_version, e.model) <> ($1, $2)
         AND (e.status = 'WAITING' OR e.updated_at < now() - make_interval(mins => $3))`,
      [writing.instructionsVersion, writing.model, EXPLANATION_STALE_MINUTES],
      ", replaced_at = now()",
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
  }

  /**
   * Ends it: complete, partial, or failed if not a single group was saved. `isCut`: the
   * project is too large, and only its most important parts were asked for.
   */
  async function finish(
    { id, claim }: ExplanationClaim,
    { errorCode = "NO_TEXTS", isCut = false }: { errorCode?: string; isCut?: boolean } = {},
  ): Promise<void> {
    await pool.query(
      `UPDATE explanations e
       SET status = CASE WHEN saved.count = 0 THEN 'FAILED'
                         WHEN saved.count = e.groups AND NOT $4 THEN 'COMPLETED'
                         ELSE 'PARTIAL' END,
           error_code = CASE WHEN saved.count = 0 THEN $3 END,
           completed_at = now(), updated_at = now()
       FROM (SELECT count(*) AS count FROM explanation_groups WHERE explanation_id = $1) AS saved
       WHERE e.id = $1 AND e.claims = $2 AND e.status = 'RUNNING'`,
      [id, claim, errorCode, isCut],
    );
  }

  return {
    /**
     * Gives the latest finished analysis of every public repository its place in the
     * line, if somebody waits for it (isWanted). One that ended without all its texts only
     * comes back after the user analyzed the repository again: on the next day, or at once
     * if the user had stopped it.
     */
    async enqueueFinished(engineVersion: string, writing: Writing): Promise<number> {
      const added = await pool.query(
        `INSERT INTO explanations
           (user_id, repository_id, commit_sha, engine_version, instructions_version, model,
            analyzed_at)
         SELECT run.user_id, run.repository_id, run.commit_sha, run.engine_version, $2, $3,
                run.completed_at
         FROM repositories r
         CROSS JOIN LATERAL (
           SELECT * FROM analysis_runs latest
           WHERE latest.repository_id = r.id AND latest.user_id = r.owner_user_id
             AND latest.status = 'COMPLETED' AND latest.superseded_at IS NULL
           ORDER BY latest.completed_at DESC, latest.id LIMIT 1
         ) run
         WHERE r.delete_requested_at IS NULL AND r.visibility = 'public'
           AND run.engine_version = $1
           -- Without pages and routes there is nothing to explain.
           AND run.summary -> 'flows' ->> 'state' IN ${WITH_TEXTS}
           AND ${isWanted("run.completed_at")}
           AND NOT EXISTS (
             SELECT 1 FROM explanations e
             WHERE e.repository_id = r.id AND e.commit_sha = run.commit_sha
               AND e.engine_version = run.engine_version
               AND e.instructions_version = $2 AND e.model = $3
               -- One that was replaced goes on as soon as it is wanted again.
               AND e.replaced_at IS NULL
               AND (e.status NOT IN ('FAILED', 'PARTIAL')
                    OR e.completed_at >= run.completed_at
                    OR (e.cancel_requested_at IS NULL AND e.completed_at >= ${DAY_START})))
         ORDER BY run.completed_at DESC, run.id LIMIT ${ENQUEUE_AT_ONCE}
         ON CONFLICT (repository_id, commit_sha, engine_version, instructions_version, model)
         -- It keeps what it has.
         DO UPDATE SET status = 'WAITING', error_code = NULL, completed_at = NULL, starts = 0,
                       requests = 0, failures = '{}', cancel_requested_at = NULL,
                       replaced_at = NULL, analyzed_at = EXCLUDED.analyzed_at,
                       created_at = now(), updated_at = now()
           WHERE explanations.status IN ('FAILED', 'PARTIAL')`,
        [engineVersion, writing.instructionsVersion, writing.model],
      );
      return added.rowCount ?? 0;
    },

    tidy: (writing?: Writing) => tidy(pool, writing),

    /**
     * Tells the API whether texts are written at all (undefined: AI is off), and notes
     * since when it is so: a restart changes nothing, other instructions do.
     */
    async setStatus(writing: Writing | undefined): Promise<void> {
      await pool.query(
        `INSERT INTO ai_status AS s (is_on, writing) VALUES ($1, $2)
         ON CONFLICT (only_one) DO UPDATE
         SET is_on = $1, writing = COALESCE($2, s.writing), updated_at = now(),
             on_since = CASE WHEN $1 AND (NOT s.is_on OR s.writing IS DISTINCT FROM $2)
                             THEN now() ELSE s.on_since END`,
        [writing !== undefined, writing ? `${writing.instructionsVersion} ${writing.model}` : null],
      );
    },

    /** Whose turn it is, without taking it: only to know that there is work. */
    async next(writing: Writing): Promise<ExplanationClaim | undefined> {
      const found = await pool.query<{ id: string; claims: number }>(
        NEXT,
        nextValues(writing, requestsPerTurn),
      );
      const row = found.rows[0];
      return row && { id: row.id, claim: row.claims };
    },

    /**
     * Takes the one whose turn it is. Whoever has had enough today waits until
     * tomorrow, and the next one in the line gets the turn.
     */
    claimNext(writing: Writing): Promise<ClaimedExplanation | undefined> {
      return transaction(async (client) => {
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended('devmirror:explanations', 0))",
        );
        await tidy(client, writing);
        const claimed = await client.query<{
          id: string;
          claims: number;
          user_id: string;
          repository_id: string;
          commit_sha: string;
          engine_version: string;
          instructions_version: string;
          model: string;
          starts: number;
          requests: number;
          failures: Record<string, number>;
        }>(
          `UPDATE explanations
           SET status = 'RUNNING', claims = claims + 1, starts = starts + 1, waits_for = NULL,
               continues_at = NULL, updated_at = now()
           WHERE id = (SELECT id FROM (${NEXT} FOR UPDATE OF e) AS turn)
           RETURNING id, claims, user_id, repository_id, commit_sha, engine_version,
                     instructions_version, model, starts, requests, failures`,
          nextValues(writing, requestsPerTurn),
        );
        const row = claimed.rows[0];

        if (!row) {
          return undefined;
        }

        const saved = await client.query<{ asked: string }>(
          "SELECT asked FROM explanation_groups WHERE explanation_id = $1 ORDER BY position",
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
          starts: row.starts,
          failures: row.failures,
          requestsLeft: requestsPerTurn - (row.requests % requestsPerTurn),
          saved: saved.rows.map(({ asked }) => asked),
        };
      });
    },

    /**
     * How many groups there are, with the saved ones. Also a sign of life. False: stop,
     * it is no longer yours.
     */
    setGroups({ id, claim }: ExplanationClaim, groups: number): Promise<boolean> {
      return changed(`UPDATE explanations e SET groups = $3, updated_at = now() WHERE ${MINE}`, [
        id,
        claim,
        groups,
      ]);
    },

    /** A sign of life. False: stop, it is no longer yours. */
    isMine({ id, claim }: ExplanationClaim): Promise<boolean> {
      return changed(`UPDATE explanations e SET updated_at = now() WHERE ${MINE}`, [id, claim]);
    },

    /**
     * Call it before every request to the AI, so that it counts whatever happens to the
     * worker. -1: it was not sent after all. False: stop, nobody wants the answer.
     */
    countRequest({ id, claim }: ExplanationClaim, count: 1 | -1 = 1): Promise<boolean> {
      return changed(
        `UPDATE explanations e SET requests = e.requests + $3, updated_at = now() WHERE ${MINE}`,
        [id, claim, count],
      );
    },

    /** A group got no usable answer. Returns how often by now, or undefined: stop. */
    async countFailure(
      { id, claim }: ExplanationClaim,
      asked: string,
    ): Promise<number | undefined> {
      const counted = await pool.query<{ count: number }>(
        `UPDATE explanations e
         SET failures = e.failures ||
               jsonb_build_object($3::text, COALESCE((e.failures ->> $3)::int, 0) + 1),
             updated_at = now()
         WHERE ${MINE} RETURNING (e.failures ->> $3)::int AS count`,
        [id, claim, asked],
      );
      return counted.rows[0]?.count;
    },

    /**
     * Saves a checked group. The first answer stays if it is saved twice. The first
     * group of an explanation counts for the user: one that gets nothing is free.
     */
    saveGroup(
      { id, claim }: ExplanationClaim,
      { asked, texts, about }: AnsweredGroup,
    ): Promise<boolean> {
      return transaction(async (client) => {
        // Locks the row: groups get their numbers one after the other.
        const mine = await client.query<{ groups: number | null }>(
          `UPDATE explanations e SET updated_at = now() WHERE ${MINE} RETURNING e.groups`,
          [id, claim],
        );
        const row = mine.rows[0];

        if (!row) {
          return false;
        }

        // A statement of its own, after the lock: the first one could still see the
        // groups as they were before it waited.
        const groups = await client.query<{ asked: string }>(
          "SELECT asked FROM explanation_groups WHERE explanation_id = $1",
          [id],
        );

        if (groups.rows.some((group) => group.asked === asked)) {
          return true;
        }

        if (groups.rows.length >= (row.groups ?? 0)) {
          return false;
        }

        await client.query(
          `INSERT INTO usage_records (user_id, operation_type, repository_id, units_consumed)
           SELECT e.user_id, 'explanation', e.repository_id, 1 FROM explanations e
           WHERE e.id = $1 AND NOT ${HAS_TEXTS}`,
          [id],
        );
        await client.query(
          `INSERT INTO explanation_groups (explanation_id, position, asked, texts)
           VALUES ($1, $2, $3, $4)`,
          [id, groups.rows.length, asked, JSON.stringify(texts)],
        );

        if (about !== undefined) {
          await client.query("UPDATE explanations SET about = $2 WHERE id = $1", [id, about]);
        }

        return true;
      });
    },

    /**
     * Gives it back. A wait for everybody, a clean shutdown or the end of its turn (no
     * reason) is not a failed start; "retry" is one, and after the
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
         WHERE id = $1 AND claims = $2 AND status = 'RUNNING' AND cancel_requested_at IS NULL
           AND (NOT $5 OR starts < $6)`,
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
        await finish(mine, { errorCode: "NO_ANSWER" });
      }
    },

    finish,
  };
}

export type ExplanationStore = ReturnType<typeof createExplanationStore>;
