// The storage of the AI texts on the real, migrated database: the
// worker's side as devmirror_worker, the reading as devmirror_api. Runs in the
// db-roles container (CI smoke step 02), like analysis-store.integration.test.ts.
import { randomInt, randomUUID } from "node:crypto";
import type { ExplanationTexts } from "@devmirror/shared";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { API_QUERY_LIMITS, WORKER_QUERY_LIMITS } from "../src/config/timeouts.js";
import { readExplanations } from "../src/explanations/read.js";
import {
  type ClaimedExplanation,
  createExplanationStore,
  type ExplanationSource,
  type ExplanationStore,
} from "../src/explanations/store.js";
import { createAdminPool, createRolePool } from "./db-privileges-helpers.js";

const shouldRun = process.env.DEVMIRROR_RUN_DB_PRIVILEGES === "1";
const SHA = "a".repeat(40);
const texts = (name: string): ExplanationTexts => ({
  purposes: [
    { role: "model", path: "models/Loan.js", name, text: "One loan of a book.", writtenBy: "ai" },
  ],
  pages: [{ pageId: "p1", name: "My books", writtenBy: "ai" }],
  routes: [],
  actions: [],
  steps: [],
});

describe.skipIf(!shouldRun)("the AI texts in the database", { timeout: 30_000 }, () => {
  let admin: Pool;
  let api: Pool;
  let worker: Pool;
  let store: ExplanationStore;
  const users: string[] = [];

  beforeAll(() => {
    admin = createAdminPool();
    api = createRolePool("api", API_QUERY_LIMITS);
    worker = createRolePool("worker", WORKER_QUERY_LIMITS);
    store = createExplanationStore(worker);
  });

  const clean = () => admin.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [users]);

  beforeEach(clean);

  afterAll(async () => {
    await clean();
    await Promise.allSettled([admin.end(), api.end(), worker.end()]);
  });

  /** A user with one finished analysis, and what its texts would be made from. */
  async function project(userId?: string) {
    const user = userId ?? randomUUID();

    if (userId === undefined) {
      users.push(user);
      await admin.query("INSERT INTO users (id, display_name) VALUES ($1, 'Fake')", [user]);
    }

    const repository = await admin.query<{ id: string }>(
      `INSERT INTO repositories
         (owner_user_id, github_repo_id, full_name, visibility, default_branch, last_commit_sha)
       VALUES ($1, $2, 'fake/repository', 'public', 'main', $3) RETURNING id`,
      [user, randomInt(1, 2 ** 40), SHA],
    );
    const repositoryId = (repository.rows[0] as { id: string }).id;
    const run = await admin.query<{ id: string }>(
      `INSERT INTO analysis_runs (user_id, requested_name, repository_id, status, engine_version,
                                  commit_sha, summary, completed_at)
       VALUES ($1, 'fake/repository', $2, 'COMPLETED', 'scan-t', $3, '{}', now()) RETURNING id`,
      [user, repositoryId, SHA],
    );
    const source: ExplanationSource = {
      userId: user,
      repositoryId,
      commitSha: SHA,
      engineVersion: "scan-t",
      instructionsVersion: "v4",
      model: "fake-model",
    };
    return { source, analysisId: (run.rows[0] as { id: string }).id };
  }

  const claim = async (): Promise<ClaimedExplanation> => {
    const claimed = await store.claimNext();

    if (!claimed) {
      throw new Error("Nothing to claim.");
    }

    return claimed;
  };
  /** Claims the next one and saves its first texts. */
  const started = async () => {
    const claimed = await store.claimNext();

    if (claimed) {
      await store.setGroups(claimed, 2);
      await store.saveGroup(claimed, 0, texts("Loan"));
    }

    return claimed;
  };
  const usageOf = async (userId: string) =>
    (
      await admin.query<{ units_consumed: number }>(
        `SELECT units_consumed FROM usage_records
         WHERE operation_type = 'explanation' AND user_id = $1`,
        [userId],
      )
    ).rows.length;
  /** The day ends: whoever waits for it can go on. */
  const waitIsOver = () =>
    admin.query(
      "UPDATE explanations SET continues_at = now() - interval '1 second' WHERE waits_for IS NOT NULL",
    );
  const read = ({ source, analysisId }: Awaited<ReturnType<typeof project>>) =>
    readExplanations(api, source.userId, analysisId);
  const tomorrow = () => new Date(Date.now() + 3_600_000);
  /** As if that much time had passed since the last sign of life. */
  const age = (id: string, minutes: number) =>
    admin.query(
      "UPDATE explanations SET updated_at = now() - make_interval(mins => $2) WHERE id = $1",
      [id, minutes],
    );

  describe("the line", () => {
    it("explains the same source once, and only for the owner of the repository", async () => {
      const { source } = await project();
      const stranger = await project();
      expect(await store.request(source)).toBe(true);
      expect(await store.request(source)).toBe(false);
      expect(await store.request({ ...source, userId: stranger.source.userId })).toBe(false);
      // New instructions or another model make new texts.
      expect(await store.request({ ...source, instructionsVersion: "v5" })).toBe(true);
      expect(await store.request({ ...source, model: "fake-model-2" })).toBe(true);
    });

    it("gives out the oldest first, each once", async () => {
      const first = await project();
      const second = await project();
      await store.request(first.source);
      await store.request(second.source);
      const claims = await Promise.all([store.claimNext(), store.claimNext(), store.claimNext()]);
      expect(claims.map((one) => one?.repositoryId).sort()).toEqual(
        [first.source.repositoryId, second.source.repositoryId, undefined].sort(),
      );
    });

    it("counts an explanation for its user when it gets its first texts, and only once", async () => {
      const mine = await project();
      await store.request(mine.source);
      const claimed = await claim();
      await store.setGroups(claimed, 2);
      await store.release(claimed, { reason: "day_limit", until: tomorrow() });
      expect(await usageOf(mine.source.userId)).toBe(0);
      await waitIsOver();
      const again = await claim();
      await store.saveGroup(again, 0, texts("Loan"));
      await store.saveGroup(again, 1, texts("Book"));
      expect(await usageOf(mine.source.userId)).toBe(1);
    });

    it("does not start a sixth while five are being written", async () => {
      const mine = await project();
      await store.request(mine.source);

      for (let count = 2; count <= 6; count += 1) {
        await store.request((await project(mine.source.userId)).source);
      }

      const claims = await Promise.all(Array.from({ length: 6 }, () => store.claimNext()));
      expect(claims.filter((one) => one !== undefined)).toHaveLength(5);
    });

    it("leaves out a commit whose analysis was replaced", async () => {
      const old = await project();
      const next = await project();
      await store.request(old.source);
      await store.request(next.source);
      await admin.query("UPDATE analysis_runs SET commit_sha = $2 WHERE id = $1", [
        old.analysisId,
        "b".repeat(40),
      ]);
      expect((await claim()).repositoryId).toBe(next.source.repositoryId);
      expect(await store.claimNext()).toBeUndefined();
    });

    it("gives a failed or partial one a new chance, but not on the same day", async () => {
      for (const [saved, state] of [
        [false, "failed"],
        [true, "partial"],
      ] as const) {
        const mine = await project();
        await store.request(mine.source);
        const claimed = saved ? ((await started()) as ClaimedExplanation) : await claim();
        await store.finish(claimed);
        expect((await read(mine))?.state).toBe(state);
        expect(await store.request(mine.source)).toBe(false);
        await admin.query(
          "UPDATE explanations SET completed_at = now() - interval '2 days' WHERE id = $1",
          [claimed.id],
        );
        expect(await store.request(mine.source)).toBe(true);
        expect((await read(mine))?.state).toBe("waiting");
        const again = await claim();
        expect(again).toMatchObject({ id: claimed.id, savedGroups: saved ? [0] : [] });
        await store.setGroups(again, 1);
        await store.saveGroup(again, 0, texts("Loan"));
        await store.finish(again);
        await admin.query(
          "UPDATE explanations SET completed_at = now() - interval '2 days' WHERE id = $1",
          [claimed.id],
        );
        // A complete one is never made again.
        expect(await store.request(mine.source)).toBe(false);
      }
    });

    it("lets a user explain five a day; the sixth waits, and others go on", async () => {
      const mine = await project();
      await store.request(mine.source);

      for (let count = 2; count <= 6; count += 1) {
        await store.request((await project(mine.source.userId)).source);
      }

      const other = await project();
      await store.request(other.source);
      const users: string[] = [];

      for (let next = await started(); next; next = await started()) {
        users.push(next.userId);
      }

      expect(users).toEqual([...Array<string>(5).fill(mine.source.userId), other.source.userId]);
      const waiting = await admin.query<{ waits_for: string; later: boolean }>(
        `SELECT waits_for, continues_at > now() AS later FROM explanations WHERE status = 'WAITING'`,
      );
      expect(waiting.rows).toEqual([{ waits_for: "user_limit", later: true }]);

      // Deleting a repository gives nothing back, and neither does a wait that is over.
      await admin.query("DELETE FROM repositories WHERE id = $1", [mine.source.repositoryId]);
      await waitIsOver();
      expect(await store.claimNext()).toBeUndefined();
      await admin.query(
        "UPDATE usage_records SET created_at = created_at - interval '2 days' WHERE user_id = $1",
        [mine.source.userId],
      );
      await waitIsOver();
      expect((await store.claimNext())?.userId).toBe(mine.source.userId);
    });

    it("stops everybody when the day is used up, and goes on in the same order", async () => {
      const first = await project();
      const second = await project();
      await store.request(first.source);
      await store.request(second.source);
      const claimed = await claim();
      await store.setGroups(claimed, 2);
      await store.saveGroup(claimed, 0, texts("Loan"));
      const until = tomorrow();
      await store.release(claimed, { reason: "day_limit", until });

      expect(await store.claimNext()).toBeUndefined();
      expect(await read(first)).toMatchObject({
        state: "waiting_until_tomorrow",
        continuesAt: until.toISOString(),
        // What is there already can be shown.
        pages: [{ pageId: "p1" }],
      });
      expect(await read(second)).toMatchObject({
        state: "waiting_until_tomorrow",
        continuesAt: until.toISOString(),
        pages: [],
      });

      await waitIsOver();
      expect((await read(second))?.state).toBe("waiting");
      const again = await claim();
      expect(again).toMatchObject({ id: claimed.id, claim: 2, savedGroups: [0] });
      expect((await claim()).repositoryId).toBe(second.source.repositoryId);
      expect(await usageOf(first.source.userId)).toBe(1);
    });
  });

  describe("one explanation", () => {
    it("saves every group once and ends complete", async () => {
      const mine = await project();
      expect((await read(mine))?.state).toBe("none");
      await store.request(mine.source);
      expect((await read(mine))?.state).toBe("waiting");
      const claimed = await claim();
      expect(await store.setGroups(claimed, 2)).toBe(true);
      expect(await store.saveGroup(claimed, 1, texts("Second"))).toBe(true);
      expect(await store.saveGroup(claimed, 0, texts("First"))).toBe(true);
      expect(await store.saveGroup(claimed, 0, texts("Again"))).toBe(true);
      expect(await store.saveGroup(claimed, 2, texts("Too many"))).toBe(false);
      expect((await read(mine))?.state).toBe("running");
      await store.finish(claimed);
      const answer = await read(mine);
      expect(answer).toMatchObject({
        analysisId: mine.analysisId,
        commitSha: SHA,
        state: "ready",
        continuesAt: null,
      });
      expect(answer?.purposes.map(({ name }) => name)).toEqual(["First", "Second"]);
      expect(await store.claimNext()).toBeUndefined();
    });

    it("ends partial with some groups, and failed without any", async () => {
      for (const [saved, state] of [
        [1, "partial"],
        [0, "failed"],
      ] as const) {
        const mine = await project();
        await store.request(mine.source);
        const claimed = await claim();
        await store.setGroups(claimed, 2);

        if (saved === 1) {
          await store.saveGroup(claimed, 0, texts("Loan"));
        }

        await store.finish(claimed);
        expect((await read(mine))?.state).toBe(state);
      }
    });

    it("lets a worker that lost it change nothing", async () => {
      const mine = await project();
      await store.request(mine.source);
      const old = await claim();
      await store.setGroups(old, 2);
      expect(await store.claimNext()).toBeUndefined();
      await age(old.id, 16);
      const next = await claim();
      expect(next).toMatchObject({ id: old.id, claim: 2 });
      expect(await store.isMine(old)).toBe(false);
      expect(await store.setGroups(old, 1)).toBe(false);
      expect(await store.saveGroup(old, 0, texts("Old"))).toBe(false);
      await store.release(old);
      await store.finish(old);
      expect(await store.isMine(next)).toBe(true);
      expect((await read(mine))?.purposes).toEqual([]);
    });

    it("gives up after three starts that ended badly, and keeps what is saved", async () => {
      for (const [saved, state] of [
        [true, "partial"],
        [false, "failed"],
      ] as const) {
        const crashed = await project();
        await store.request(crashed.source);

        for (let start = 1; start <= 3; start += 1) {
          const claimed = await claim();
          await store.setGroups(claimed, 2);

          if (saved) {
            await store.saveGroup(claimed, 0, texts("Loan"));
          }

          await age(claimed.id, 16);
        }

        expect(await store.claimNext()).toBeUndefined();
        expect((await read(crashed))?.state).toBe(state);
      }

      const refused = await project();
      await store.request(refused.source);

      for (let start = 1; start <= 3; start += 1) {
        await store.release(await claim(), { reason: "retry", until: new Date(0) });
      }

      expect((await read(refused))?.state).toBe("failed");
    });

    it("does not count a clean shutdown or a limit as a bad start", async () => {
      const mine = await project();
      await store.request(mine.source);

      for (let start = 1; start <= 5; start += 1) {
        await store.release(await claim());
        await store.release(await claim(), { reason: "day_limit", until: new Date(0) });
      }

      expect((await claim()).claim).toBe(11);
    });
  });

  describe("whose texts they are", () => {
    it("shows them to nobody else", async () => {
      const mine = await project();
      const stranger = await project();
      await store.request(mine.source);
      const claimed = await claim();
      await store.setGroups(claimed, 1);
      await store.saveGroup(claimed, 0, texts("Loan"));
      await store.finish(claimed);
      expect(await readExplanations(api, stranger.source.userId, mine.analysisId)).toBeUndefined();
      expect((await read(stranger))?.state).toBe("none");
      // The database refuses a wrong owner, too.
      await expect(
        worker.query(
          `INSERT INTO explanations (user_id, repository_id, commit_sha, engine_version,
                                     instructions_version, model)
           VALUES ($1, $2, $3, 'x', 'x', 'fake-model')`,
          [stranger.source.userId, mine.source.repositoryId, SHA],
        ),
      ).rejects.toMatchObject({ code: "23503" });
    });

    it("shows the finished ones until newer ones are finished", async () => {
      const mine = await project();
      await store.request(mine.source);
      const old = await claim();
      await store.setGroups(old, 1);
      await store.saveGroup(old, 0, texts("Old"));
      await store.finish(old);
      await store.request({ ...mine.source, instructionsVersion: "v5" });
      const shown = async () => {
        const answer = await read(mine);
        return [answer?.state, answer?.purposes[0]?.name];
      };
      expect(await shown()).toEqual(["ready", "Old"]);
      const next = await claim();
      await store.setGroups(next, 1);
      await store.saveGroup(next, 0, texts("New"));
      expect(await shown()).toEqual(["ready", "Old"]);
      await store.finish(next);
      expect(await shown()).toEqual(["ready", "New"]);
    });

    it("never moves them to somebody else", async () => {
      const mine = await project();
      const stranger = await project();
      await store.request(mine.source);
      await expect(
        worker.query("UPDATE explanations SET user_id = $1, repository_id = $2", [
          stranger.source.userId,
          stranger.source.repositoryId,
        ]),
      ).rejects.toMatchObject({ code: "42501" });
    });

    it("gives them to a new analysis of the same commit, but not of another one", async () => {
      const mine = await project();
      await store.request(mine.source);
      const claimed = await claim();
      await store.setGroups(claimed, 1);
      await store.saveGroup(claimed, 0, texts("Loan"));
      await store.finish(claimed);
      const again = async (commit: string, reused: string | null) => {
        const run = await admin.query<{ id: string }>(
          `INSERT INTO analysis_runs (user_id, requested_name, repository_id, status,
             engine_version, commit_sha, summary, completed_at, reused_run_id)
           VALUES ($1, 'fake/repository', $2, 'COMPLETED', 'scan-t', $3, '{}', now(), $4)
           RETURNING id`,
          [mine.source.userId, mine.source.repositoryId, commit, reused],
        );
        return readExplanations(api, mine.source.userId, (run.rows[0] as { id: string }).id);
      };
      expect((await again(SHA, mine.analysisId))?.state).toBe("ready");
      expect((await again("b".repeat(40), null))?.state).toBe("none");
    });

    it("stops at once when the repository is deleted, and goes with it", async () => {
      const mine = await project();
      const later = await project();
      await store.request(mine.source);
      const claimed = await claim();
      await store.setGroups(claimed, 2);
      await store.saveGroup(claimed, 0, texts("Loan"));
      await store.request(later.source);
      await api.query("UPDATE repositories SET delete_requested_at = now() WHERE id = ANY($1)", [
        [mine.source.repositoryId, later.source.repositoryId],
      ]);
      expect(await store.isMine(claimed)).toBe(false);
      expect(await store.saveGroup(claimed, 1, texts("Late"))).toBe(false);
      expect(await store.claimNext()).toBeUndefined();
      expect(await store.request({ ...mine.source, model: "fake-model-2" })).toBe(false);
      expect(await read(mine)).toBeUndefined();

      await worker.query("DELETE FROM repositories WHERE id = $1", [mine.source.repositoryId]);
      const left = await admin.query(
        `SELECT 1 FROM explanations WHERE repository_id = $1
         UNION ALL SELECT 1 FROM explanation_groups WHERE explanation_id = $2`,
        [mine.source.repositoryId, claimed.id],
      );
      expect(left.rows).toEqual([]);
    });
  });
});
