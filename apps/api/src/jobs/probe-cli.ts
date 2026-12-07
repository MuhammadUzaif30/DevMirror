// TEMPORARY SCAFFOLDING (see probe.ts). Enqueues one probe job on the
// analysis queue and waits until the worker has recorded it in PostgreSQL.
//
// Run inside the worker container (it has the worker Redis user and the
// database settings), without npm:
//   node_modules/.bin/tsx apps/api/src/jobs/probe-cli.ts [--probe-id ID] [--fail-attempts N]
// Exit codes: 0 recorded, 1 not recorded within the timeout or an error,
// 2 invalid arguments.
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Queue } from "bullmq";
import { loadRedisConfig } from "../config/redis.js";
import { createDatabasePool } from "../db/pool.js";
import { toProducerConnectionOptions } from "../redis/bullmq-connection.js";
import { describeRedisError } from "../redis/client.js";
import { parseProbePayload, PROBE_JOB_NAME, probeJobId, type ProbePayload } from "./probe.js";
import { BULLMQ_PREFIX, DEFAULT_JOB_OPTIONS, QUEUE_NAMES } from "./queues.js";

export const PROBE_WAIT_TIMEOUT_MS = 30_000;
const POLL_INTERVAL_MS = 250;

export const PROBE_USAGE =
  "Usage: probe-cli [--probe-id <lowercase letters, digits, hyphens>] [--fail-attempts <0-2>]";

/** Parses the command line; throws with the usage text on any mistake. */
export function parseProbeArgs(
  args: readonly string[],
  randomId = () => "cli-" + randomBytes(6).toString("hex"),
): ProbePayload {
  const values: Record<string, string> = {};

  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index];
    const value = args[index + 1];

    if ((flag !== "--probe-id" && flag !== "--fail-attempts") || value === undefined) {
      throw new Error(PROBE_USAGE);
    }

    if (flag in values) {
      throw new Error(PROBE_USAGE);
    }

    values[flag] = value;
  }

  const failAttempts = values["--fail-attempts"];

  if (failAttempts !== undefined && !/^\d$/.test(failAttempts)) {
    throw new Error(PROBE_USAGE);
  }

  try {
    return parseProbePayload({
      probeId: values["--probe-id"] ?? randomId(),
      failAttempts: failAttempts === undefined ? 0 : Number(failAttempts),
    });
  } catch {
    throw new Error(PROBE_USAGE);
  }
}

async function main(): Promise<number> {
  let payload: ProbePayload;

  try {
    payload = parseProbeArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : PROBE_USAGE);
    return 2;
  }

  const pool = createDatabasePool();
  const queue = new Queue(QUEUE_NAMES.analysis, {
    connection: toProducerConnectionOptions(loadRedisConfig()),
    prefix: BULLMQ_PREFIX,
  });
  queue.on("error", () => undefined);

  try {
    const job = await queue.add(PROBE_JOB_NAME, payload, {
      ...DEFAULT_JOB_OPTIONS,
      jobId: probeJobId(payload.probeId),
    });
    console.info(`Probe ${payload.probeId} enqueued as job ${job.id ?? "?"}.`);

    const startedAt = performance.now();

    while (performance.now() - startedAt < PROBE_WAIT_TIMEOUT_MS) {
      const result = await pool.query<{ attempts_made: number }>(
        "SELECT attempts_made FROM worker_probe_results WHERE probe_id = $1",
        [payload.probeId],
      );
      const row = result.rows[0];

      if (row) {
        console.info(`Probe ${payload.probeId} recorded after attempt ${row.attempts_made}.`);
        return 0;
      }

      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }

    console.error(
      `Probe ${payload.probeId} was not recorded within ${PROBE_WAIT_TIMEOUT_MS} ms. Is the worker running and the database migrated?`,
    );
    return 1;
  } catch (error) {
    console.error("Probe failed: " + describeRedisError(error) + ".");
    return 1;
  } finally {
    await Promise.allSettled([queue.close(), pool.end()]);
  }
}

// Run only as a command, never when imported (by tests).
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await main();
}
