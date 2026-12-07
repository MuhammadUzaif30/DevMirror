import { UnrecoverableError } from "bullmq";
import { PROBE_JOB_NAME, runProbeJob, type ProbeDatabase, type ProbeJob } from "./probe.js";

export interface NamedJob extends ProbeJob {
  name: string;
}

/**
 * Processor for the analysis queue. Only the temporary probe job exists so
 * far; any other job name fails at once without retries, because no attempt
 * could succeed.
 */
export function createAnalysisProcessor(database: ProbeDatabase) {
  return async (job: NamedJob): Promise<void> => {
    if (job.name === PROBE_JOB_NAME) {
      await runProbeJob(job, database);
      return;
    }

    throw new UnrecoverableError("Analysis jobs are not implemented yet.");
  };
}

/**
 * Processor for the cleanup queue: a labelled stub. Cleanup jobs (Phase 1
 * retention rules) are not implemented yet, so every job fails at once
 * without retries instead of pretending to succeed.
 */
export async function cleanupProcessor(): Promise<void> {
  throw new UnrecoverableError("Cleanup jobs are not implemented yet (stub).");
}
