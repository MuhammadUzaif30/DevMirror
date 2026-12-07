// TEMPORARY SCAFFOLDING (Phase 1a, Docker acceptance criterion 5: the worker
// consumes a BullMQ job and persists its result). Remove this file, the
// worker_probe_results table and the probe command once real analysis tables
// exist (tracked in PROJECT_CONTEXT.md 1a.3c).
import { UnrecoverableError } from "bullmq";

/** Name of the probe job on the analysis queue. */
export const PROBE_JOB_NAME = "probe";

const PROBE_ID_PATTERN = /^[a-z0-9-]{1,64}$/;
/** At most this many deliberate failures before success (attempts are 3). */
export const MAX_PROBE_FAIL_ATTEMPTS = 2;

export interface ProbePayload {
  probeId: string;
  /** The first `failAttempts` attempts throw, to exercise retries. */
  failAttempts: number;
}

/** The job ID for a probe: adding the same probe twice gives one job. */
export function probeJobId(probeId: string): string {
  return "probe-" + probeId;
}

/**
 * Validates a probe payload. Job data comes from Redis, so it is treated as
 * untrusted input. Invalid data can never succeed, so it is unrecoverable.
 */
export function parseProbePayload(data: unknown): ProbePayload {
  if (typeof data !== "object" || data === null) {
    throw new UnrecoverableError("Probe job data must be an object.");
  }

  const { probeId, failAttempts = 0 } = data as Record<string, unknown>;

  if (typeof probeId !== "string" || !PROBE_ID_PATTERN.test(probeId)) {
    throw new UnrecoverableError(
      "Probe job probeId must be 1 to 64 lowercase letters, digits or hyphens.",
    );
  }

  if (
    typeof failAttempts !== "number" ||
    !Number.isInteger(failAttempts) ||
    failAttempts < 0 ||
    failAttempts > MAX_PROBE_FAIL_ATTEMPTS
  ) {
    throw new UnrecoverableError(
      `Probe job failAttempts must be an integer from 0 to ${MAX_PROBE_FAIL_ATTEMPTS}.`,
    );
  }

  return { probeId, failAttempts };
}

/** The parts of a BullMQ job the probe reads; easy to fake in tests. */
export interface ProbeJob {
  id?: string | undefined;
  data: unknown;
  /** Attempts that already failed (0 during the first attempt). */
  attemptsMade: number;
}

/** The part of a pg Pool the probe uses. */
export interface ProbeDatabase {
  query(text: string, values: unknown[]): Promise<unknown>;
}

/**
 * Runs one probe attempt: fails deliberately while attemptsMade is below
 * failAttempts, then records the result once. Re-running a probe that is
 * already recorded changes nothing (ON CONFLICT DO NOTHING), so retries and
 * stalled-job recovery are safe.
 */
export async function runProbeJob(job: ProbeJob, database: ProbeDatabase): Promise<void> {
  const payload = parseProbePayload(job.data);

  if (job.attemptsMade < payload.failAttempts) {
    throw new Error(`Probe attempt ${job.attemptsMade + 1} failed on purpose.`);
  }

  await database.query(
    "INSERT INTO worker_probe_results (probe_id, job_id, attempts_made) VALUES ($1, $2, $3) ON CONFLICT (probe_id) DO NOTHING",
    [payload.probeId, job.id ?? probeJobId(payload.probeId), job.attemptsMade + 1],
  );
}
