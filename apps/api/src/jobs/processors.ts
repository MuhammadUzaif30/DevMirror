import { UnrecoverableError } from "bullmq";
import { ANALYSIS_JOB_NAME, type AnalysisJob } from "../analysis/run.js";
import { EXPLAIN_JOB_NAME, type Explainer } from "../explanations/run.js";
import { describeRedisError } from "../redis/client.js";
import { PROBE_JOB_NAME, runProbeJob, type ProbeDatabase, type ProbeJob } from "./probe.js";

export interface NamedJob extends ProbeJob {
  name: string;
}

export interface AnalysisProcessorRunner {
  process(job: AnalysisJob, token?: string): Promise<void>;
}

/**
 * Processor for the analysis queue: repository analyses and the temporary
 * probe job. Any other job name fails at once without retries, because no
 * attempt could succeed.
 */
export function createAnalysisProcessor(
  database: ProbeDatabase,
  analyses?: AnalysisProcessorRunner,
) {
  return async (job: NamedJob & AnalysisJob, token?: string): Promise<void> => {
    if (job.name === ANALYSIS_JOB_NAME && analyses) {
      await analyses.process(job, token);
      return;
    }

    if (job.name === PROBE_JOB_NAME) {
      await runProbeJob(job, database);
      return;
    }

    throw new UnrecoverableError("Unknown job on the analysis queue.");
  };
}

/** Processor for the ai queue. What is in the job is not looked at: it only means "go on". */
export function createAiProcessor(explainer: Pick<Explainer, "process">) {
  return async (job: { name: string }): Promise<void> => {
    if (job.name !== EXPLAIN_JOB_NAME) {
      throw new UnrecoverableError("Unknown job on the ai queue.");
    }

    await explainer.process();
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

/**
 * The log line for a failed job. The error only by name: jobs handle repository
 * data, and error messages are not free of it.
 */
export function describeJobFailure(
  queue: string,
  job: { id?: string | undefined; attemptsMade: number } | undefined,
  error: Error,
): string {
  return (
    `DevMirror worker: job ${queue}/${job?.id ?? "unknown"} failed ` +
    `(attempt ${job?.attemptsMade ?? "?"}, ${error.name || describeRedisError(error)}).`
  );
}
