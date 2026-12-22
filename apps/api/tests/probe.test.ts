import { UnrecoverableError } from "bullmq";
import { describe, expect, it, vi } from "vitest";
import { parseProbeArgs, PROBE_USAGE } from "../src/jobs/probe-cli.js";
import {
  parseProbePayload,
  probeJobId,
  runProbeJob,
  type ProbeDatabase,
} from "../src/jobs/probe.js";
import { cleanupProcessor, createAnalysisProcessor } from "../src/jobs/processors.js";

function fakeDatabase() {
  const query = vi.fn<ProbeDatabase["query"]>(() => Promise.resolve({ rowCount: 1 }));
  return { query };
}

const INSERT =
  "INSERT INTO worker_probe_results (probe_id, job_id, attempts_made) VALUES ($1, $2, $3) ON CONFLICT (probe_id) DO NOTHING";

/** The probe never moves its job. */
const noMoves = {
  moveToDelayed: () => Promise.reject(new Error("not expected")),
  moveToWait: () => Promise.reject(new Error("not expected")),
};

describe("runProbeJob", () => {
  it("records the probe once, with the attempt number", async () => {
    const database = fakeDatabase();

    await runProbeJob(
      { id: "probe-abc", data: { probeId: "abc", failAttempts: 0 }, attemptsMade: 0 },
      database,
    );

    expect(database.query).toHaveBeenCalledExactlyOnceWith(INSERT, ["abc", "probe-abc", 1]);
  });

  it("is idempotent: a re-run sends the same ON CONFLICT DO NOTHING insert", async () => {
    const database = fakeDatabase();
    const job = { id: "probe-abc", data: { probeId: "abc" }, attemptsMade: 0 };

    await runProbeJob(job, database);
    await runProbeJob(job, database);

    expect(database.query.mock.calls).toEqual([
      [INSERT, ["abc", "probe-abc", 1]],
      [INSERT, ["abc", "probe-abc", 1]],
    ]);
  });

  it("fails (retryably) while attemptsMade is below failAttempts, then records", async () => {
    const database = fakeDatabase();
    const data = { probeId: "retry", failAttempts: 2 };

    for (const attemptsMade of [0, 1]) {
      const attempt = runProbeJob({ id: "probe-retry", data, attemptsMade }, database);
      await expect(attempt).rejects.toThrow(`Probe attempt ${attemptsMade + 1} failed on purpose.`);
      await expect(attempt).rejects.not.toBeInstanceOf(UnrecoverableError);
    }
    expect(database.query).not.toHaveBeenCalled();

    await runProbeJob({ id: "probe-retry", data, attemptsMade: 2 }, database);
    expect(database.query).toHaveBeenCalledExactlyOnceWith(INSERT, ["retry", "probe-retry", 3]);
  });

  it.each([
    ["not an object", "probe"],
    ["null", null],
    ["missing probeId", {}],
    ["uppercase probeId", { probeId: "ABC" }],
    ["probeId with a quote", { probeId: "a'b" }],
    ["probeId too long", { probeId: "a".repeat(65) }],
    ["negative failAttempts", { probeId: "a", failAttempts: -1 }],
    ["failAttempts above 2", { probeId: "a", failAttempts: 3 }],
    ["fractional failAttempts", { probeId: "a", failAttempts: 0.5 }],
    ["string failAttempts", { probeId: "a", failAttempts: "1" }],
  ])(
    "refuses invalid data (%s) without retries and without touching the database",
    async (_name, data) => {
      const database = fakeDatabase();

      await expect(runProbeJob({ data, attemptsMade: 0 }, database)).rejects.toBeInstanceOf(
        UnrecoverableError,
      );
      expect(database.query).not.toHaveBeenCalled();
    },
  );

  it("derives the job ID from the probe ID", () => {
    expect(probeJobId("abc-1")).toBe("probe-abc-1");
    expect(parseProbePayload({ probeId: "abc-1" })).toEqual({ probeId: "abc-1", failAttempts: 0 });
  });
});

describe("processors", () => {
  it("runs the probe on the analysis queue", async () => {
    const database = fakeDatabase();
    const process = createAnalysisProcessor(database);

    await process({
      name: "probe",
      id: "probe-x",
      data: { probeId: "x" },
      attemptsMade: 0,
      ...noMoves,
    });

    expect(database.query).toHaveBeenCalledOnce();
  });

  it("fails any other analysis job at once, without retries", async () => {
    const database = fakeDatabase();
    const process = createAnalysisProcessor(database);
    const result = process({ name: "analyze", data: {}, attemptsMade: 0, ...noMoves });

    await expect(result).rejects.toBeInstanceOf(UnrecoverableError);
    await expect(result).rejects.toThrow("Unknown job on the analysis queue.");
    expect(database.query).not.toHaveBeenCalled();
  });

  it("the cleanup stub fails every job at once, without retries", async () => {
    const result = cleanupProcessor();

    await expect(result).rejects.toBeInstanceOf(UnrecoverableError);
    await expect(result).rejects.toThrow("Cleanup jobs are not implemented yet (stub).");
  });
});

describe("parseProbeArgs", () => {
  it("defaults to a random probe ID and no deliberate failures", () => {
    expect(parseProbeArgs([], () => "cli-0123456789ab")).toEqual({
      probeId: "cli-0123456789ab",
      failAttempts: 0,
    });
  });

  it("accepts both options", () => {
    expect(parseProbeArgs(["--probe-id", "ci-retry", "--fail-attempts", "2"])).toEqual({
      probeId: "ci-retry",
      failAttempts: 2,
    });
  });

  it.each([
    [["--probe-id"]],
    [["--unknown", "x"]],
    [["--probe-id", "Bad Id"]],
    [["--fail-attempts", "3"]],
    [["--fail-attempts", "1.5"]],
    [["--fail-attempts", "-1"]],
    [["--probe-id", "a", "--probe-id", "b"]],
  ])("refuses %j with the usage text", (args) => {
    expect(() => parseProbeArgs(args)).toThrow(PROBE_USAGE);
  });
});
