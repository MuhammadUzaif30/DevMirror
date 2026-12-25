import { GITHUB_ARCHIVE_TOTAL_TIMEOUT_MS } from "../config/timeouts.js";

/**
 * Identifies what a scan records and how. Raise it whenever the same archive
 * would give a different result; stored results are reused only within one
 * version.
 */
export const ENGINE_VERSION = "scan-3-pre";

/** One attempt, from claim to publish (PROJECT_CONTEXT.md Section 13). */
export const JOB_TIMEOUT_MS = 300_000;
/** The archive's download, scan and parsing, which run together. */
export const DOWNLOAD_TIMEOUT_MS = GITHUB_ARCHIVE_TOTAL_TIMEOUT_MS;
/** Symbols per INSERT; between two of them a publish can be stopped. */
export const SYMBOL_BATCH_SIZE = 5_000;
export const MAX_STARTS = 3;
export const MAX_CLEAN_REQUEUES = 10;
export const MAX_RATE_LIMIT_WAIT_MS = 600_000;
/** A shorter wait would only spend requests on being refused again. */
export const MIN_RATE_LIMIT_WAIT_MS = 5_000;
/** How often a running job looks for a cancellation. */
export const CANCEL_POLL_MS = 1_000;
/** How often the worker looks for new runs. */
export const DISPATCH_INTERVAL_MS = 2_000;
/** An active run without news for this long is checked against the queue. */
export const VANISHED_AFTER_MS = 600_000;
export const VANISHED_CHECK_INTERVAL_MS = 60_000;
export const RETENTION_INTERVAL_MS = 3_600_000;
export const FAILED_RUN_RETENTION_DAYS = 30;
