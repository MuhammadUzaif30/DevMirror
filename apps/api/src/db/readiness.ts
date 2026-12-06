import type { Pool, QueryConfig } from "pg";
import { POSTGRES_READINESS_QUERY_TIMEOUT_MS } from "../config/timeouts.js";

type QueryablePool = Pick<Pool, "query">;

// pg reads `query_timeout` from the per-query config at runtime
// (pg/lib/client.js), but @types/pg only declares it on the connection config.
interface TimedQueryConfig extends QueryConfig {
  query_timeout: number;
}

/**
 * Builds the readiness probe used by GET /api/v1/ready. `query_timeout` makes
 * the pg client give up on a query that does not answer in time; the client is
 * then removed from the pool instead of being reused.
 */
export function createPostgresProbe(
  pool: QueryablePool,
  queryTimeoutMs = POSTGRES_READINESS_QUERY_TIMEOUT_MS,
): () => Promise<void> {
  return async () => {
    const readinessQuery: TimedQueryConfig = { text: "SELECT 1", query_timeout: queryTimeoutMs };
    await pool.query(readinessQuery);
  };
}
