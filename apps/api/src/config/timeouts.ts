// PostgreSQL: how long a new connection may take (DNS, TCP, TLS and
// authentication together) before pg gives up. When it fires, pg closes the
// socket and a DNS lookup still pending is cancelled, so no lookup outlives it.
export const POSTGRES_CONNECT_TIMEOUT_MS = 2_000;
// PostgreSQL DNS (CancellableDnsSocket only): the resolver's own query
// timeout, a backstop. Deliberately longer than the connection timeout, so a
// stalled lookup is always ended by pg's connection timeout (and cancelled),
// never by a race between two equal timers.
export const POSTGRES_DNS_TIMEOUT_MS = 3_000;
export const POSTGRES_READINESS_QUERY_TIMEOUT_MS = 2_000;
export const HTTP_READINESS_TIMEOUT_MS = 2_500;

// The worker's PostgreSQL statements. A statement that hangs (a lock, a dead
// connection) would otherwise keep its job "active" for ever, and with one job
// at a time every analysis would wait behind it. The server ends the statement
// first; the client's own limit covers a connection that no longer answers.
export const WORKER_QUERY_LIMITS = {
  lock_timeout: 10_000,
  statement_timeout: 15_000,
  // A worker frozen in the middle of a publish: its transaction ends before
  // the next worker's lock_timeout does, so the run is not failed for it.
  idle_in_transaction_session_timeout: 5_000,
  query_timeout: 20_000,
  // Every statement of the worker finds its rows by a key. After a large delete
  // PostgreSQL takes the tables for empty and would check each foreign key of
  // the next result by reading the whole table: minutes instead of seconds.
  options: "-c enable_seqscan=off",
};

// The API's PostgreSQL statements, all of them: a request must not hold a
// connection of the small pool for long, whatever it asks for.
export const API_QUERY_LIMITS = {
  lock_timeout: 3_000,
  statement_timeout: 5_000,
  idle_in_transaction_session_timeout: 5_000,
  query_timeout: 7_000,
};

// Shutdown budget. The total must stay below the Compose stop_grace_period
// for the api service (10s), after which Docker sends SIGKILL.
export const SHUTDOWN_GRACE_PERIOD_MS = 5_000;
export const POOL_CLOSE_TIMEOUT_MS = 3_000;
export const SHUTDOWN_HARD_DEADLINE_MS = 9_000;

// Redis client limits (used when the API connects to Redis): fail fast
// instead of waiting, so readiness and requests never hang on Redis.
export const REDIS_CONNECT_TIMEOUT_MS = 2_000;
export const REDIS_COMMAND_TIMEOUT_MS = 2_000;
// Readiness: a Redis PING that has not answered by then counts as unavailable.
export const REDIS_READINESS_TIMEOUT_MS = 2_000;
// Shutdown: wait this long for QUIT before forcing disconnect(). Stays below
// POOL_CLOSE_TIMEOUT_MS, the budget for closing all resources.
export const REDIS_QUIT_TIMEOUT_MS = 2_000;

// Worker shutdown (the worker service also has a 10s stop_grace_period):
// wait up to WORKER_CLOSE_GRACE_MS for the active job to finish, then close
// the database pool and Redis within POOL_CLOSE_TIMEOUT_MS. If that fails too
// (for example a query still running holds a pool client), the shutdown
// reports failure and the process ends at SHUTDOWN_HARD_DEADLINE_MS (9 s) with
// exit code 1, under the 10 s stop_grace_period.
export const WORKER_CLOSE_GRACE_MS = 5_000;

// GitHub REST API client (apps/api/src/github). The headers timeout covers
// connecting (DNS, TCP, TLS) and waiting for the response headers; the total
// timeout also covers reading the body. A rate-limited response is retried
// once, and only if GitHub asks for a wait of at most
// GITHUB_RATE_LIMIT_MAX_WAIT_MS; a longer wait fails at once with a
// rate-limit error.
export const GITHUB_HEADERS_TIMEOUT_MS = 10_000;
export const GITHUB_TOTAL_TIMEOUT_MS = 30_000;
export const GITHUB_RATE_LIMIT_MAX_WAIT_MS = 30_000;
// An archive: the whole download, both hops and the body (at most
// ARCHIVE_MAX_BYTES), must finish within this. The analysis scans and parses
// while it downloads, so this is also the limit for all three together
// (ADR 0005), inside the 5-minute job limit.
export const GITHUB_ARCHIVE_TOTAL_TIMEOUT_MS = 200_000;
