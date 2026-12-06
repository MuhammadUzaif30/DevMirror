export const POSTGRES_READINESS_QUERY_TIMEOUT_MS = 2_000;
export const HTTP_READINESS_TIMEOUT_MS = 2_500;

// Shutdown budget. The total must stay below the Compose stop_grace_period
// for the api service (10s), after which Docker sends SIGKILL.
export const SHUTDOWN_GRACE_PERIOD_MS = 5_000;
export const POOL_CLOSE_TIMEOUT_MS = 3_000;
export const SHUTDOWN_HARD_DEADLINE_MS = 9_000;
