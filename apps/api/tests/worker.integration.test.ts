import { randomBytes } from "node:crypto";
import type { EventEmitter } from "node:events";
import { Queue, Worker, type Job, type WorkerOptions } from "bullmq";
import { Redis } from "ioredis";
import type { Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadRedisConfig, type RedisConfig } from "../src/config/redis.js";
import type { AnalysisStore } from "../src/analysis/store.js";
import { ANALYSIS_JOB_NAME, createAnalysisRunner } from "../src/analysis/run.js";
import { createDispatcher } from "../src/analysis/dispatcher.js";
import { createDatabasePool } from "../src/db/pool.js";
import { probeJobId } from "../src/jobs/probe.js";
import { cleanupProcessor, createAnalysisProcessor } from "../src/jobs/processors.js";
import { GitHubError } from "../src/github/errors.js";
import { DEFAULT_JOB_OPTIONS, QUEUE_NAMES } from "../src/jobs/queues.js";
import { SCAN_LIMITS } from "../src/scanner/limits.js";
import {
  toProducerConnectionOptions,
  toWorkerConnectionOptions,
} from "../src/redis/bullmq-connection.js";

// Runs real BullMQ 6.7.13 Queues and Workers against the Compose Redis, whose
// ACL file is written by the redis service's start script, logged in as the
// least-privilege `worker` user (never default, ops or api). Every BullMQ
// command and Lua script path below therefore runs under the real worker
// rules: a missing permission surfaces as a NOPERM "error" event or a failed
// command, and fails the test. Run inside the worker container (CI and
// README), after migrations, so worker_probe_results exists.
//
// Isolation: each test uses its own prefix devmirror:bull:test-<hex>, which
// the worker user may use, and obliterates only that prefix afterwards; the
// real devmirror:bull queues are never touched, and nothing runs FLUSH*.
// Probe rows use per-run IDs and are deleted afterwards.
//
// Timing: no fixed sleeps decide a result. Every wait is for an event or an
// observed state, bounded by WAIT_MS so a broken path fails instead of
// hanging.
const shouldRun = process.env.DEVMIRROR_RUN_WORKER_INTEGRATION === "1";

const WAIT_MS = 10_000;
const runId = randomBytes(4).toString("hex");

/** Resolves with the event's arguments once `predicate` accepts them; rejects after WAIT_MS. */
function waitForEvent<T extends unknown[]>(
  emitter: EventEmitter,
  event: string,
  predicate: (...args: T) => boolean = () => true,
  label = event,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const listener = (...args: unknown[]) => {
      if (predicate(...(args as T))) {
        clearTimeout(timer);
        emitter.off(event, listener);
        resolve(args as T);
      }
    };
    const timer = setTimeout(() => {
      emitter.off(event, listener);
      reject(new Error(`Timed out after ${WAIT_MS} ms waiting for ${label}.`));
    }, WAIT_MS);
    emitter.on(event, listener);
  });
}

/** Polls a condition (each check is a real Redis or database read); rejects after WAIT_MS. */
async function waitUntil(label: string, condition: () => Promise<boolean>): Promise<void> {
  const startedAt = performance.now();

  while (!(await condition())) {
    if (performance.now() - startedAt > WAIT_MS) {
      throw new Error(`Timed out after ${WAIT_MS} ms waiting for ${label}.`);
    }

    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** A promise the test opens explicitly. */
function gate() {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}

// Each case is bounded by WAIT_MS per wait; the test timeout leaves room for setup.
describe.skipIf(!shouldRun)(
  "BullMQ worker integration (worker ACL user)",
  { timeout: 30_000 },
  () => {
    let config: RedisConfig;
    let pool: Pool;
    let redis: Redis;
    let prefix: string;
    let errors: Error[];
    let workers: Worker[];
    let queues: Queue[];

    const probeId = (name: string) => `it-${runId}-${name}`;

    function track<T extends Worker | Queue>(emitter: T, sink: Error[] = errors): T {
      (emitter as unknown as EventEmitter).on("error", (error: Error) => sink.push(error));
      return emitter;
    }

    function newQueue(name: string = QUEUE_NAMES.analysis): Queue {
      const queue = track(
        new Queue(name, { connection: toProducerConnectionOptions(config), prefix }),
      );
      queues.push(queue);
      return queue;
    }

    function newWorker(
      processor: (job: Job) => Promise<void>,
      options: Partial<Omit<WorkerOptions, "connection" | "prefix">> = {},
      name: string = QUEUE_NAMES.analysis,
      sink: Error[] = errors,
    ): Worker {
      const worker = track(
        new Worker(name, processor, {
          connection: toWorkerConnectionOptions(config),
          prefix,
          concurrency: 1,
          ...options,
        }),
        sink,
      );
      workers.push(worker);
      return worker;
    }

    async function probeRow(id: string): Promise<{ attempts_made: number } | undefined> {
      const result = await pool.query<{ attempts_made: number }>(
        "SELECT attempts_made FROM worker_probe_results WHERE probe_id = $1",
        [id],
      );
      return result.rows[0];
    }

    const lockKey = (jobId: string) => `${prefix}:${QUEUE_NAMES.analysis}:${jobId}:lock`;

    beforeAll(async () => {
      config = loadRedisConfig();
      // Never as default, ops or api: the whole point is the worker rules.
      expect(config.username).toBe("worker");
      // The native msgpackr addon stays off, as on the worker service.
      expect(process.env.MSGPACKR_NATIVE_ACCELERATION_DISABLED).toBe("true");

      redis = new Redis({ ...toProducerConnectionOptions(config), lazyConnect: true });
      redis.on("error", () => undefined);
      await redis.connect();
      // Proof that the rules in force are the worker's: its own prefix works,
      // anything else is refused.
      await expect(redis.call("ACL", "WHOAMI")).rejects.toThrow(/^NOPERM /);
      await expect(redis.set("devmirror:ci:worker-integration", "x")).rejects.toThrow(/^NOPERM /);
      expect(await redis.set(`devmirror:bull:test-${runId}:acl-probe`, "ok")).toBe("OK");
      expect(await redis.del(`devmirror:bull:test-${runId}:acl-probe`)).toBe(1);

      pool = createDatabasePool();
      const table = await pool.query<{ name: string | null }>(
        "SELECT to_regclass('public.worker_probe_results')::text AS name",
      );
      expect(table.rows[0]?.name, "run the migrations first").toBe("worker_probe_results");
    });

    beforeEach(() => {
      prefix = `devmirror:bull:test-${runId}-${randomBytes(3).toString("hex")}`;
      errors = [];
      workers = [];
      queues = [];
    });

    afterEach(async () => {
      await Promise.allSettled(workers.map((worker) => worker.close(true)));

      for (const name of Object.values(QUEUE_NAMES)) {
        const cleaner = new Queue(name, {
          connection: toProducerConnectionOptions(config),
          prefix,
        });
        cleaner.on("error", (error: Error) => errors.push(error));
        await cleaner.obliterate({ force: true });
        await cleaner.close();
      }

      await Promise.allSettled(queues.map((queue) => queue.close()));
      // Any "error" event from a worker or queue (for example NOPERM) fails the test.
      expect(errors.map((error) => error.message)).toEqual([]);
    });

    afterAll(async () => {
      // devmirror_worker may not delete: the caller removes the it-* rows
      // through the superuser (smoke step 03, README).
      await pool?.end();
      redis?.disconnect();
    });

    it("(a) adding the same probe twice gives one job, persisted once", async () => {
      const queue = newQueue();
      const id = probeId("dup");
      const first = await queue.add("probe", { probeId: id }, { jobId: probeJobId(id) });
      const second = await queue.add("probe", { probeId: id }, { jobId: probeJobId(id) });

      expect(second.id).toBe(first.id);
      expect(await queue.getJobCounts("wait")).toEqual({ wait: 1 });

      const worker = newWorker(createAnalysisProcessor(pool));
      const [job] = await waitForEvent<[Job]>(worker, "completed", (done) => done.id === first.id);

      expect(job.attemptsMade).toBe(1);
      expect(await probeRow(id)).toEqual({ attempts_made: 1 });
      expect(await queue.getJobCounts("completed", "wait", "active")).toEqual({
        completed: 1,
        wait: 0,
        active: 0,
      });
    });

    it("(b) a failed attempt is retried after its backoff (delayed state, >= 250 ms)", async () => {
      const queue = newQueue();
      const id = probeId("retry");
      const process = createAnalysisProcessor(pool);
      let firstThrowAt: number | undefined;
      let secondStartAt: number | undefined;

      // Timing measured inside the processor with performance.now(), from the
      // first attempt's throw to the second attempt's start; BullMQ timestamps
      // are not used.
      const worker = newWorker(async (job) => {
        if (job.attemptsMade === 1) {
          secondStartAt = performance.now();
        }

        try {
          await process(job);
        } catch (error) {
          if (job.attemptsMade === 0) {
            firstThrowAt = performance.now();
          }
          throw error;
        }
      });
      const failed = waitForEvent<[Job]>(worker, "failed");
      const completed = waitForEvent<[Job]>(worker, "completed");

      await queue.add(
        "probe",
        { probeId: id, failAttempts: 1 },
        { jobId: probeJobId(id), attempts: 3, backoff: { type: "fixed", delay: 300 } },
      );

      const [failedJob] = await failed;
      expect(failedJob.attemptsMade).toBe(1);
      expect(["delayed", "wait", "active", "completed"]).toContain(await failedJob.getState());

      const [job] = await completed;
      expect(job.attemptsMade).toBe(2);
      expect(await probeRow(id)).toEqual({ attempts_made: 2 });
      expect(firstThrowAt).toBeDefined();
      expect(secondStartAt).toBeDefined();
      expect(secondStartAt! - firstThrowAt!).toBeGreaterThanOrEqual(250);
    });

    it("(b2) between attempts the job waits in the delayed state", async () => {
      const queue = newQueue();
      const id = probeId("delayed");
      const worker = newWorker(createAnalysisProcessor(pool));
      const failed = waitForEvent<[Job]>(worker, "failed");

      await queue.add(
        "probe",
        { probeId: id, failAttempts: 1 },
        // Long enough that the state is observed before the retry starts.
        { jobId: probeJobId(id), attempts: 2, backoff: { type: "fixed", delay: 3_000 } },
      );

      const [job] = await failed;
      expect(await job.getState()).toBe("delayed");
      await waitForEvent<[Job]>(worker, "completed");
      expect(await probeRow(id)).toEqual({ attempts_made: 2 });
    });

    it("(c) an unrecoverable failure is never retried and writes nothing", async () => {
      const analysis = newQueue();
      const cleanup = newQueue(QUEUE_NAMES.cleanup);
      const analysisWorker = newWorker(createAnalysisProcessor(pool));
      const cleanupWorker = newWorker(cleanupProcessor, {}, QUEUE_NAMES.cleanup);
      const analysisFailed = waitForEvent<[Job, Error]>(analysisWorker, "failed");
      const cleanupFailed = waitForEvent<[Job, Error]>(cleanupWorker, "failed");

      await analysis.add("analyze", { probeId: probeId("unknown") }, { attempts: 3 });
      await cleanup.add("cleanup", {}, { attempts: 3 });

      for (const [failed, queue, message] of [
        [analysisFailed, analysis, "Unknown job on the analysis queue."],
        [cleanupFailed, cleanup, "Cleanup jobs are not implemented yet (stub)."],
      ] as const) {
        const [job, error] = await failed;
        expect(error.name).toBe("UnrecoverableError");
        expect(error.message).toBe(message);
        expect(job.attemptsMade).toBe(1);
        expect(await job.getState()).toBe("failed");
        expect(await queue.getJobCounts("failed", "delayed", "wait")).toEqual({
          failed: 1,
          delayed: 0,
          wait: 0,
        });
      }

      expect(await probeRow(probeId("unknown"))).toBeUndefined();
    });

    it("(d) the lock of a job that outlives lockDuration is extended", async () => {
      const queue = newQueue();
      const id = probeId("lock");
      const jobId = probeJobId(id);
      const process = createAnalysisProcessor(pool);
      const release = gate();
      const started = gate();
      const stalled: string[] = [];

      // lockDuration 1 s: BullMQ renews the lock every 0.5 s while the job runs.
      const worker = newWorker(
        async (job) => {
          started.open();
          await release.opened;
          await process(job);
        },
        { lockDuration: 1_000, stalledInterval: 300 },
      );
      worker.on("stalled", (stalledId: string) => stalled.push(stalledId));
      const completed = waitForEvent<[Job]>(worker, "completed");

      await queue.add("probe", { probeId: id }, { jobId });
      await started.opened;

      // A renewal shows as the lock's remaining time going back up. Wait until
      // three renewals were observed and the job has run for at least 1.5 times
      // lockDuration, so the lock would certainly have expired without them.
      const startedAt = performance.now();
      let previous = await redis.pttl(lockKey(jobId));
      expect(previous).toBeGreaterThan(0);
      let renewals = 0;
      await waitUntil("three lock renewals", async () => {
        const current = await redis.pttl(lockKey(jobId));
        expect(current, "the lock must never expire while the job runs").toBeGreaterThan(0);
        if (current > previous + 100) {
          renewals += 1;
        }
        previous = current;
        return renewals >= 3 && performance.now() - startedAt >= 1_500;
      });

      release.open();
      const [job] = await completed;
      expect(job.attemptsMade).toBe(1);
      expect(stalled).toEqual([]);
      expect(await probeRow(id)).toEqual({ attempts_made: 1 });
    });

    it("(e) a job left active by a killed worker is recovered as stalled by another", async () => {
      const queue = newQueue();
      const id = probeId("stalled");
      const jobId = probeJobId(id);
      const process = createAnalysisProcessor(pool);
      const aErrors: Error[] = [];
      const aStarted = gate();

      // Worker A takes the job and never finishes it. Its processor waits on a
      // promise that nothing references afterwards: a pending promise holds no
      // timer, socket or other handle, so it cannot keep vitest alive, and A's
      // own timers and connections end with close(true).
      const workerA = newWorker(
        async () => {
          aStarted.open();
          await new Promise<never>(() => undefined);
        },
        // stalledInterval also sets how long BullMQ's shared stalled-check
        // key blocks the next check (by any worker); keep it short so B's
        // checks are not skipped.
        { lockDuration: 30_000, stalledInterval: 200 },
        QUEUE_NAMES.analysis,
        aErrors,
      );
      await queue.add("probe", { probeId: id }, { jobId });
      await aStarted.opened;

      // "Kill" A: force-close it while the job is active. The job stays active
      // with A's lock, as after a crash.
      await workerA.close(true);
      expect(await queue.getJobCounts("active")).toEqual({ active: 1 });

      // Lock expiry without waiting for it: delete the lock, as Redis would
      // after lockDuration without renewals.
      expect(await redis.del(lockKey(jobId))).toBe(1);

      // Worker B, with its own gate for its run of the same job.
      const bGate = gate();
      const bActive = gate();
      const workerB = newWorker(
        async (job) => {
          if (job.id === jobId) {
            bActive.open();
            await bGate.opened;
          }
          await process(job);
        },
        { stalledInterval: 200, maxStalledCount: 1 },
      );
      const stalled = waitForEvent<[string]>(
        workerB,
        "stalled",
        (stalledId) => stalledId === jobId,
      );
      const completed = waitForEvent<[Job]>(workerB, "completed", (job) => job.id === jobId);

      await stalled;
      await bActive.opened;
      bGate.open();
      await completed;

      expect(await probeRow(id)).toBeDefined();
      expect(aErrors.map((error) => error.message)).toEqual([]);
    });

    it("(f) close() during an active job waits for the job to finish", async () => {
      const queue = newQueue();
      const id = probeId("close");
      const process = createAnalysisProcessor(pool);
      const release = gate();
      const started = gate();
      const events: string[] = [];

      const worker = newWorker(async (job) => {
        started.open();
        await release.opened;
        await process(job);
      });
      worker.on("completed", () => events.push("completed"));

      await queue.add("probe", { probeId: id }, { jobId: probeJobId(id) });
      await started.opened;

      const closing = worker.close().then(() => events.push("closed"));
      // close() must not return while the job is still running.
      expect(
        await Promise.race([
          closing.then(() => "closed"),
          new Promise((resolve) => setTimeout(resolve, 300, "still closing")),
        ]),
      ).toBe("still closing");

      release.open();
      await closing;

      expect(events).toEqual(["completed", "closed"]);
      expect(await probeRow(id)).toEqual({ attempts_made: 1 });
    });

    describe("repository analyses", () => {
      const RUN_ID = "00000000-0000-4000-8000-0000000000aa";

      /** The real runner with a store and a GitHub client in memory. */
      function newRunner(behave: (start: number, signal: AbortSignal) => Promise<void>) {
        const calls: string[] = [];
        let starts = 0;
        const run = () => ({
          runId: RUN_ID,
          claim: starts,
          starts,
          userId: "u",
          requestedName: "a/b",
        });
        const store = {
          claim: async () => ((starts += 1), calls.push("claim"), run()),
          check: async () => "ok",
          setStage: async () => true,
          confirmRepository: async () => "r",
          reuse: async () => (calls.push("completed"), true),
          fail: async (_run: unknown, code: string) => (calls.push(code), true),
          waitForRateLimit: async () => (calls.push("rate limited"), true),
          retryLater: async () => (calls.push("retry"), true),
          requeueForShutdown: async () => (calls.push("requeued"), true),
        } as unknown as AnalysisStore;
        const runner = createAnalysisRunner({
          store,
          gitHub: {
            authenticate: async () => undefined,
            getRepository: async (_owner: string, _name: string, signal?: AbortSignal) => {
              await behave(starts, signal as AbortSignal);
              return {
                repository: {
                  id: 1,
                  fullName: "a/b",
                  private: false,
                  visibility: "public",
                  defaultBranch: "main",
                },
              };
            },
            getBranchHead: async () => ({ sha: "a".repeat(40) }),
          } as never,
          scan: () => Promise.reject(new Error("not expected")),
          limits: SCAN_LIMITS,
          log: { info: () => undefined, error: () => undefined },
        });
        return { runner, calls };
      }

      const add = (queue: Queue) =>
        queue.add(ANALYSIS_JOB_NAME, { runId: RUN_ID }, { ...DEFAULT_JOB_OPTIONS, jobId: RUN_ID });

      it("(h) shutdown returns a running analysis to the queue at once; the next worker finishes it", async () => {
        const queue = newQueue();
        const started = gate();
        const { runner, calls } = newRunner(async (start, signal) => {
          if (start === 1) {
            started.open();
            await new Promise((_resolve, reject) =>
              signal.addEventListener("abort", () => reject(signal.reason as Error)),
            );
          }
        });
        const stopping = newWorker(createAnalysisProcessor(pool, runner));
        await add(queue);
        await started.opened;

        const before = performance.now();
        const closing = stopping.close();
        runner.stop();
        await closing;
        // Inside the worker's 5 s close window, with room to spare.
        expect(performance.now() - before).toBeLessThan(2_000);
        expect(calls).toEqual(["claim", "requeued"]);
        expect(await queue.getJobState(RUN_ID)).toBe("waiting");

        const next = newRunner(async () => undefined);
        const worker = newWorker(createAnalysisProcessor(pool, next.runner));
        const [job] = await waitForEvent<[Job]>(worker, "completed");
        expect(job.id).toBe(RUN_ID);
        expect(next.calls).toEqual(["claim", "completed"]);
      });

      it("(i) a rate-limit wait is a delayed job, not a failed attempt", async () => {
        const queue = newQueue();
        const { runner, calls } = newRunner((start) =>
          start === 1
            ? Promise.reject(new GitHubError("RATE_LIMITED", "x", { retryAfterMs: 60_000 }))
            : Promise.resolve(),
        );
        const worker = newWorker(createAnalysisProcessor(pool, runner));
        const failed: string[] = [];
        worker.on("failed", (_job, error) => failed.push(error.name));
        await add(queue);
        await waitUntil(
          "the delayed state",
          async () => (await queue.getJobState(RUN_ID)) === "delayed",
        );
        const job = (await queue.getJob(RUN_ID)) as Job;
        expect(job.delay).toBeGreaterThan(50_000);
        expect(calls).toEqual(["claim", "rate limited"]);

        const completed = waitForEvent<[Job]>(worker, "completed");
        await job.promote();
        await completed;
        expect(calls).toEqual(["claim", "rate limited", "claim", "completed"]);
        expect(failed).toEqual([]);
      });

      it("(j) the dispatcher adds a run once, however often it finds it", async () => {
        const queue = newQueue();
        const interrupted: string[] = [];
        const dispatcher = createDispatcher({
          store: {
            pending: async () => [RUN_ID],
            markQueued: async () => true,
            cancelWaiting: async () => [],
            quiet: async () => [RUN_ID, "00000000-0000-4000-8000-0000000000bb"],
            interrupt: async (runId) => (interrupted.push(runId), true),
            deleteOldRuns: async () => 0,
          },
          queue,
          log: { info: () => undefined, error: () => undefined },
        });
        await dispatcher.runOnce();
        await dispatcher.runOnce();
        expect(await queue.getJobCounts("wait")).toEqual({ wait: 1 });
        // The job that is in the queue is left alone; the one that is gone is not.
        expect(interrupted).toEqual(["00000000-0000-4000-8000-0000000000bb"]);
      });
    });

    it("(g) completed-job retention trims old jobs (removeOnComplete count 1)", async () => {
      const queue = newQueue();
      const ids = ["keep-1", "keep-2", "keep-3"].map(probeId);
      const worker = newWorker(createAnalysisProcessor(pool));
      let completedCount = 0;
      const allCompleted = waitForEvent<[Job]>(
        worker,
        "completed",
        () => (completedCount += 1) === ids.length,
        "three completed jobs",
      );

      for (const id of ids) {
        await queue.add(
          "probe",
          { probeId: id },
          { jobId: probeJobId(id), removeOnComplete: { count: 1 } },
        );
      }

      await allCompleted;

      expect(await queue.getJobCounts("completed")).toEqual({ completed: 1 });
      expect(await queue.getJob(probeJobId(ids[0]!))).toBeUndefined();
      expect(await queue.getJob(probeJobId(ids[1]!))).toBeUndefined();
      expect((await queue.getJob(probeJobId(ids[2]!)))?.id).toBe(probeJobId(ids[2]!));
      for (const id of ids) {
        expect(await probeRow(id)).toEqual({ attempts_made: 1 });
      }
    });
  },
);
