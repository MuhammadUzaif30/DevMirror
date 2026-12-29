import type { Pool } from "pg";
import {
  type AiAnswer,
  AiError,
  type AiErrorCode,
  type AiProvider,
  type AiRequest,
} from "./provider.js";

/**
 * The provider's day starts at midnight in California. It is worked out by the
 * database, with its clock and its rules for daylight saving time.
 */
export const dayStart = (time: string) =>
  `(date_trunc('day', ${time} AT TIME ZONE 'America/Los_Angeles')
    AT TIME ZONE 'America/Los_Angeles')`;
export const nextDay = (time: string) =>
  `((date_trunc('day', ${time} AT TIME ZONE 'America/Los_Angeles') + interval '1 day')
    AT TIME ZONE 'America/Los_Angeles')`;

// The same moment in the whole statement: midnight cannot fall into the middle of it.
const NOW = "statement_timestamp()";
export const DAY_START = dayStart(NOW);
export const NEXT_DAY = nextDay(NOW);

export type AiOutcome = "OK" | "CANCELLED" | AiErrorCode;

/** No request was sent: a limit of the whole app is reached. Asking makes sense again at `until`. */
export class AiLimitError extends Error {
  readonly limit: "DAY" | "MINUTE";
  readonly until: Date;

  constructor(limit: "DAY" | "MINUTE", until: Date) {
    super(`No request to the AI: the limit for one ${limit.toLowerCase()} is reached.`);
    this.name = "AiLimitError";
    this.limit = limit;
    this.until = until;
  }
}

export interface AiLimits {
  requestsPerDay: number;
  requestsPerMinute: number;
}

/** Counts requests in the database, for all workers and all users together. */
export function createAiLimits(pool: Pool, { requestsPerDay, requestsPerMinute }: AiLimits) {
  let nextReset: Date | undefined;
  // The provider said stop. Kept here as well, in case it cannot be written down.
  let stoppedUntil: Date | undefined;

  return {
    /** Counts one request and returns its ID, or throws an AiLimitError. One at a time. */
    async reserve(model: string): Promise<string> {
      if (stoppedUntil && stoppedUntil.getTime() > Date.now()) {
        throw new AiLimitError("DAY", stoppedUntil);
      }

      const client = await pool.connect();
      let broken: Error | undefined;

      try {
        await client.query("BEGIN");
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended('devmirror:ai-requests', 0))",
        );
        const {
          rows: [used],
        } = await client.query<{
          today: number;
          ended: boolean;
          minute: number;
          next_minute: Date | null;
          next_day: Date;
        }>(
          `SELECT count(*) FILTER (WHERE created_at >= ${DAY_START})::int AS today,
                  -- The provider said so itself, whatever we counted.
                  COALESCE(bool_or(outcome IN ('DAY_LIMIT', 'COSTS')
                                   AND created_at >= ${DAY_START}), false) AS ended,
                  count(*) FILTER (WHERE created_at > ${NOW} - interval '1 minute')::int
                    AS minute,
                  min(created_at) FILTER (WHERE created_at > ${NOW} - interval '1 minute')
                    + interval '1 minute' AS next_minute,
                  ${NEXT_DAY} AS next_day
           FROM ai_requests
           WHERE created_at >= least(${DAY_START}, ${NOW} - interval '1 minute')`,
        );

        nextReset = used?.next_day;

        if (!used || used.ended || used.today >= requestsPerDay) {
          throw new AiLimitError("DAY", used?.next_day ?? new Date(Date.now() + 86_400_000));
        }

        if (used.next_minute !== null && used.minute >= requestsPerMinute) {
          throw new AiLimitError("MINUTE", used.next_minute);
        }

        const inserted = await client.query<{ id: string }>(
          "INSERT INTO ai_requests (model) VALUES ($1) RETURNING id",
          [model],
        );
        await client.query("COMMIT");
        return (inserted.rows[0] as { id: string }).id;
      } catch (error) {
        await client.query("ROLLBACK").catch((rollbackError: Error) => (broken = rollbackError));
        throw error;
      } finally {
        client.release(broken);
      }
    },

    /** What became of it. The request counts, whatever is written here. */
    async finish(id: string, outcome: AiOutcome, answer?: AiAnswer): Promise<void> {
      if (outcome === "DAY_LIMIT" || outcome === "COSTS") {
        stoppedUntil = nextReset;
      }

      await pool.query(
        `UPDATE ai_requests SET outcome = $2, input_tokens = $3, output_tokens = $4
         WHERE id = $1 AND outcome IS NULL`,
        [id, outcome, answer?.inputTokens ?? null, answer?.outputTokens ?? null],
      );
    },
  };
}

export type AiRequestCounter = ReturnType<typeof createAiLimits>;

/**
 * The only way to use a provider: every request is counted before it is sent.
 * If the count fails, nothing is sent.
 */
export function withLimits(
  provider: AiProvider,
  limits: AiRequestCounter,
  onError: (message: string) => void = console.error,
): AiProvider {
  return {
    model: provider.model,

    async ask(request: AiRequest): Promise<AiAnswer> {
      request.signal.throwIfAborted();
      const id = await limits.reserve(provider.model);
      // An answer is not lost because its result could not be written down.
      const finish = (outcome: AiOutcome, answer?: AiAnswer) =>
        limits
          .finish(id, outcome, answer)
          .catch(() => limits.finish(id, outcome, answer))
          .catch(() => onError("DevMirror worker: the result of an AI request was not recorded."));

      try {
        const answer = await provider.ask(request);
        await finish("OK", answer);
        return answer;
      } catch (error) {
        await finish(
          error instanceof AiError
            ? error.code
            : request.signal.aborted
              ? "CANCELLED"
              : "NO_ANSWER",
        );
        throw error;
      }
    },
  };
}
