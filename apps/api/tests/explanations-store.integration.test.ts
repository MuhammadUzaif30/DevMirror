// The storage of the AI texts on the real, migrated database: the
// worker's side as devmirror_worker, the reading as devmirror_api. Runs in the
// db-roles container (CI smoke step 02), like analysis-store.integration.test.ts.
import { createHash, randomInt, randomUUID } from "node:crypto";
import type { ExplanationsResponse, ExplanationTexts } from "@devmirror/shared";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { API_QUERY_LIMITS, WORKER_QUERY_LIMITS } from "../src/config/timeouts.js";
import { cancelExplanations, readExplanations } from "../src/explanations/read.js";
import {
  type AnsweredGroup,
  type ClaimedExplanation,
  createExplanationStore,
  type ExplanationSource,
  type ExplanationStore,
} from "../src/explanations/store.js";
import { createAdminPool, createRolePool } from "./db-privileges-helpers.js";

const shouldRun = process.env.DEVMIRROR_RUN_DB_PRIVILEGES === "1";
const SHA = "a".repeat(40);
const ENGINE = "scan-t";
const V4 = { instructionsVersion: "v4", model: "fake-model" };
const V5 = { ...V4, instructionsVersion: "v5" };
const asked = (name: string) => createHash("sha256").update(name).digest("hex");
/** The answer of one group: the same name is the same group. */
const group = (name: string, about?: string): AnsweredGroup => ({
  asked: asked(name),
  texts: texts(name),
  about,
});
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

  beforeEach(async () => {
    await clean();
    // AI has been on for a long time.
    await store.setStatus(V4);
    await admin.query("UPDATE ai_status SET on_since = now() - interval '30 days'");
  });
  /** AI was turned on only now: everything that is there is from before. */
  const turnedOnNow = async (writing = V4) => {
    await store.setStatus(undefined);
    await store.setStatus(writing);
  };

  afterAll(async () => {
    await clean();
    await admin.query("DELETE FROM ai_status");
    await Promise.allSettled([admin.end(), api.end(), worker.end()]);
  });

  /** A user with one finished analysis, and what its texts would be made from. */
  async function project(userId?: string, { state = "ready" } = {}) {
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
       VALUES ($1, 'fake/repository', $2, 'COMPLETED', $4, $3, $5, now()) RETURNING id`,
      [user, repositoryId, SHA, ENGINE, JSON.stringify({ flows: { state } })],
    );
    const source: ExplanationSource = {
      userId: user,
      repositoryId,
      commitSha: SHA,
      engineVersion: ENGINE,
      ...V4,
    };
    return { source, analysisId: (run.rows[0] as { id: string }).id };
  }

  /** The same project, analyzed again: a newer finished run of the same commit. */
  const analyzedAgain = async ({ source }: { source: ExplanationSource }, commit = SHA) => {
    const run = await admin.query<{ id: string }>(
      `INSERT INTO analysis_runs (user_id, requested_name, repository_id, status, engine_version,
                                  commit_sha, summary, completed_at, reused_run_id)
       VALUES ($1, 'fake/repository', $2, 'COMPLETED', $4, $3, $5, now(),
               (SELECT id FROM analysis_runs WHERE repository_id = $2 AND commit_sha = $3
                  AND reused_run_id IS NULL)) RETURNING id`,
      [
        source.userId,
        source.repositoryId,
        commit,
        ENGINE,
        JSON.stringify({ flows: { state: "ready" } }),
      ],
    );
    return (run.rows[0] as { id: string }).id;
  };
  const enqueue = (writing = V4) => store.enqueueFinished(ENGINE, writing);
  /** As if everything that ended had ended two days ago, analyses first. */
  const yesterday = async () => {
    await admin.query("UPDATE analysis_runs SET completed_at = now() - interval '3 days'");
    await admin.query(
      `UPDATE explanations SET completed_at = now() - interval '2 days'
       WHERE completed_at IS NOT NULL`,
    );
  };

  const claim = async (writing = V4): Promise<ClaimedExplanation> => {
    const claimed = await store.claimNext(writing);

    if (!claimed) {
      throw new Error("Nothing to claim.");
    }

    return claimed;
  };
  /** Claims the next one and saves its first texts. */
  const started = async () => {
    const claimed = await store.claimNext(V4);

    if (claimed) {
      await store.setGroups(claimed, 2);
      await store.saveGroup(claimed, group("Loan"));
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
  const readAs = async (userId: string, analysisId: string) =>
    (await readExplanations(api, userId, analysisId, undefined, ENGINE))?.answer;
  const read = ({
    source,
    analysisId,
  }: Awaited<ReturnType<typeof project>>): Promise<ExplanationsResponse | undefined> =>
    readAs(source.userId, analysisId);
  const tomorrow = () => new Date(Date.now() + 3_600_000);
  /** As if that much time had passed since the last sign of life. */
  const age = (id: string, minutes: number) =>
    admin.query(
      "UPDATE explanations SET updated_at = now() - make_interval(mins => $2) WHERE id = $1",
      [id, minutes],
    );

  describe("the line", () => {
    it("explains the same source once, and new instructions or another model again", async () => {
      const mine = await project();
      expect(await enqueue()).toBe(1);
      expect(await enqueue()).toBe(0);
      const claimed = await claim();
      expect(claimed).toMatchObject({ ...mine.source, claim: 1, saved: [] });
      await store.setGroups(claimed, 1);
      await store.saveGroup(claimed, group("Loan"));
      await store.finish(claimed);
      // Another analysis of the same commit gets the same texts.
      await yesterday();
      const again = await analyzedAgain(mine);
      expect(await enqueue()).toBe(0);
      expect((await readAs(mine.source.userId, again))?.state).toBe("ready");
      expect(await enqueue(V5)).toBe(1);
      expect(await enqueue({ ...V4, model: "fake-model-2" })).toBe(1);
      expect((await claim(V5)).instructionsVersion).toBe("v5");
      // A worker with the old instructions does not take them.
      expect(await store.next(V4)).toBeUndefined();
      expect(await store.claimNext(V4)).toBeUndefined();
    });

    it("takes only projects with pages or routes, and their latest finished analysis", async () => {
      await project(undefined, { state: "unsupported" });
      await project(undefined, { state: "failed" });
      expect(await enqueue()).toBe(0);
      const mine = await project();
      const newer = "b".repeat(40);
      await analyzedAgain(mine, newer);
      expect(await store.enqueueFinished("scan-older", V4)).toBe(0);
      expect(await enqueue()).toBe(1);
      expect((await claim()).commitSha).toBe(newer);
    });

    it("never sees a private repository: the database has none", async () => {
      const mine = await project();
      await expect(
        admin.query("UPDATE repositories SET visibility = 'private' WHERE id = $1", [
          mine.source.repositoryId,
        ]),
      ).rejects.toMatchObject({ code: "23514" });
    });

    it("gives out the newest analysis first, each once", async () => {
      const second = await project();
      const first = await project();
      expect(await enqueue()).toBe(2);
      const peeked = await store.next(V4);
      expect(await store.next(V4)).toEqual(peeked);
      const claimed = await claim();
      expect(claimed).toMatchObject({ id: peeked?.id, repositoryId: first.source.repositoryId });
      const claims = await Promise.all([store.claimNext(V4), store.claimNext(V4)]);
      expect(claims.map((one) => one?.repositoryId).sort()).toEqual(
        [second.source.repositoryId, undefined].sort(),
      );
    });

    it("finishes what is begun before a newer one", async () => {
      const old = await project();
      await enqueue();
      const begun = await claim();
      await store.countRequest(begun);
      await store.release(begun);
      await project();
      await enqueue();
      expect((await claim()).repositoryId).toBe(old.source.repositoryId);
    });

    it("gives others their turn after the requests of one day, also after restarts", async () => {
      const small = createExplanationStore(worker, { requestsPerTurn: 3 });
      const other = await project();
      const greedy = await project();
      await enqueue();
      const next = async () => (await small.claimNext(V4)) as ClaimedExplanation;

      for (const left of [3, 2, 1]) {
        const claimed = await next();
        expect(claimed).toMatchObject({
          repositoryId: greedy.source.repositoryId,
          requestsLeft: left,
        });
        await small.countRequest(claimed);
        await small.release(claimed);
      }

      const second = await next();
      expect(second.repositoryId).toBe(other.source.repositoryId);
      // One that comes now, too.
      await project();
      await enqueue();
      expect((await next()).repositoryId).not.toBe(greedy.source.repositoryId);
      // Nobody else waits: it goes on with a new turn.
      const again = await next();
      expect(again).toMatchObject({ repositoryId: greedy.source.repositoryId, requestsLeft: 3 });
    });

    it("keeps how often a group failed, for the next worker", async () => {
      await project();
      await enqueue();
      const first = await claim();
      expect(first.failures).toEqual({});
      expect(await store.countFailure(first, asked("Loan"))).toBe(1);
      expect(await store.countFailure(first, asked("Loan"))).toBe(2);
      expect(await store.countFailure(first, asked("Book"))).toBe(1);
      expect(await store.countRequest(first)).toBe(true);
      expect(await store.countRequest(first)).toBe(true);
      expect(await store.countRequest(first, -1)).toBe(true);
      await store.release(first);
      const second = await claim();
      expect(second).toMatchObject({
        failures: { [asked("Loan")]: 2, [asked("Book")]: 1 },
        requestsLeft: 17,
      });
      expect(await store.countFailure(first, asked("Loan"))).toBeUndefined();
      expect(await store.countRequest(first)).toBe(false);
    });

    it("AI is turned on: old projects wait until somebody opens them", async () => {
      const [old, opened, begun] = [await project(), await project(), await project()];
      const stranger = await project();
      await enqueue();
      // One was being written when AI was turned off, the others only waited.
      const writing = await claim();
      const isBegun = (one: typeof old) => one.source.repositoryId === writing.repositoryId;
      expect(isBegun(stranger)).toBe(true);
      await store.countRequest(writing);
      await store.release(writing);
      await turnedOnNow();
      await store.tidy(V4);
      expect(await enqueue()).toBe(0);
      const fresh = await project();
      expect(await enqueue()).toBe(1);
      const line = async () => {
        const claims: string[] = [];
        for (let next = await store.claimNext(V4); next; next = await store.claimNext(V4)) {
          claims.push(next.repositoryId);
        }
        return claims;
      };
      expect(await line()).toEqual([stranger.source.repositoryId, fresh.source.repositoryId]);

      // Nobody but its owner can open it.
      expect(await readAs(stranger.source.userId, opened.analysisId)).toBeUndefined();
      expect(await enqueue()).toBe(0);
      expect((await read(opened))?.state).toBe("waiting");
      expect(await enqueue()).toBe(1);
      await store.tidy(V4);
      expect(await line()).toEqual([opened.source.repositoryId]);
      // A restart changes nothing: the wish stays, and so does what nobody opened.
      const beforeRestart = await project();
      await store.setStatus(V4);
      expect(await enqueue()).toBe(1);
      expect(await line()).toEqual([beforeRestart.source.repositoryId]);
      expect((await read(opened))?.state).toBe("running");
      const rows = await admin.query<{ id: string }>(
        "SELECT id FROM repositories WHERE texts_wanted_at IS NOT NULL AND id = ANY ($1::uuid[])",
        [[old, opened, begun, stranger, fresh].map(({ source }) => source.repositoryId)],
      );
      expect(rows.rows).toEqual([{ id: opened.source.repositoryId }]);
    });

    it("better instructions: old projects get new texts when they are opened again", async () => {
      const mine = await project();
      await enqueue();
      const claimed = await claim();
      await store.setGroups(claimed, 1);
      await store.saveGroup(claimed, group("Loan"));
      await store.finish(claimed);
      await store.setStatus(V5);
      expect(await enqueue(V5)).toBe(0);
      // The old texts stay until the new ones are there.
      expect(await read(mine)).toMatchObject({ state: "ready", purposes: [{ name: "Loan" }] });
      expect(await enqueue(V5)).toBe(1);
      expect((await claim(V5)).instructionsVersion).toBe("v5");
    });

    it("opening an old commit, or a project without anything to explain, wants nothing", async () => {
      const mine = await project();
      const newer = await analyzedAgain(mine, "b".repeat(40));
      const empty = await project(undefined, { state: "unsupported" });
      await turnedOnNow();
      expect((await read(mine))?.state).toBe("none");
      expect((await read(empty))?.state).toBe("none");
      expect(await enqueue()).toBe(0);
      expect((await readAs(mine.source.userId, newer))?.state).toBe("waiting");
      expect(await enqueue()).toBe(1);
      await store.setStatus(undefined);
      expect((await read(empty))?.state).toBe("off");
    });

    it("counts an explanation for its user when it gets its first texts, and only once", async () => {
      const mine = await project();
      await enqueue();
      const claimed = await claim();
      await store.setGroups(claimed, 2);
      await store.release(claimed, { reason: "day_limit", until: tomorrow() });
      expect(await usageOf(mine.source.userId)).toBe(0);
      await waitIsOver();
      const again = await claim();
      await store.saveGroup(again, group("Loan"));
      await store.saveGroup(again, group("Book"));
      expect(await usageOf(mine.source.userId)).toBe(1);
    });

    it("does not start a sixth while five are being written", async () => {
      const mine = await project();

      for (let count = 2; count <= 6; count += 1) {
        await project(mine.source.userId);
      }

      expect(await enqueue()).toBe(6);
      const claims = await Promise.all(Array.from({ length: 6 }, () => store.claimNext(V4)));
      expect(claims.filter((one) => one !== undefined)).toHaveLength(5);
    });

    it("leaves out a commit whose analysis was replaced", async () => {
      const next = await project();
      const old = await project();
      await enqueue();
      const newer = "b".repeat(40);
      await analyzedAgain(old, newer);
      expect((await store.next(V4))?.id).toBeDefined();
      expect((await claim()).repositoryId).toBe(next.source.repositoryId);
      expect(await store.claimNext(V4)).toBeUndefined();
      // Nothing waits for ever: the old one ended, and says that there are no texts.
      expect((await read(old))?.state).toBe("none");
      expect(await enqueue()).toBe(1);
      const claimed = await claim();
      expect(claimed.commitSha).toBe(newer);
      await store.setGroups(claimed, 2);
      await store.saveGroup(claimed, group("Loan"));

      // Also while it is being written. The first commit again: it goes on at once.
      await analyzedAgain(old);
      await store.tidy(V4);
      expect(await store.isMine(claimed)).toBe(false);
      expect(await enqueue()).toBe(1);
      expect((await read(old))?.state).toBe("waiting");
      expect((await claim()).commitSha).toBe(SHA);
    });

    it("ends what waits for instructions that nobody uses any more", async () => {
      const mine = await project();
      await enqueue();
      await store.release((await started()) as ClaimedExplanation);
      await enqueue(V5);
      await store.tidy(V5);
      const failed = await claim(V5);
      await store.finish(failed);
      expect(await read(mine)).toMatchObject({ state: "partial", purposes: [{ name: "Loan" }] });
      // Somebody goes back to the old ones: they continue where they were.
      expect(await enqueue()).toBe(1);
      expect((await claim()).saved).toEqual([asked("Loan")]);
      // A worker that is still writing with others is left alone.
      await store.tidy(V5);
      expect((await read(mine))?.state).toBe("running");
    });

    it("holds everybody while the AI refuses, and says that it is paused", async () => {
      const first = await project();
      const second = await project();
      await enqueue();
      await store.release(await claim(), { reason: "refused", until: tomorrow() });
      expect(await store.next(V4)).toBeUndefined();
      expect(await store.claimNext(V4)).toBeUndefined();
      for (const one of [first, second]) {
        expect(await read(one)).toMatchObject({
          state: "waiting",
          continuesAt: null,
          sentence: "The texts are not finished yet. The AI is asked again in a few hours.",
        });
      }
      await waitIsOver();
      expect((await claim()).starts).toBe(1);
    });

    it("tries a failed or partial one again after a new analysis, but not on the same day", async () => {
      for (const [saved, state] of [
        [false, "failed"],
        [true, "partial"],
      ] as const) {
        const mine = await project();
        await enqueue();
        const claimed = saved ? ((await started()) as ClaimedExplanation) : await claim();
        await store.finish(claimed);
        expect((await read(mine))?.state).toBe(state);
        await analyzedAgain(mine);
        expect(await enqueue()).toBe(0);
        await yesterday();
        // Nobody asked for it.
        expect(await enqueue()).toBe(0);
        await analyzedAgain(mine);
        expect(await enqueue()).toBe(1);
        expect((await read(mine))?.state).toBe("waiting");
        const again = await claim();
        expect(again).toMatchObject({ id: claimed.id, saved: saved ? [asked("Loan")] : [] });
        await store.setGroups(again, 1);
        await store.saveGroup(again, group("Loan"));
        await store.finish(again);
        await yesterday();
        await analyzedAgain(mine);
        // A complete one is never made again.
        expect(await enqueue()).toBe(0);
        await clean();
      }
    });

    it("lets a user explain five a day; the sixth waits, and others go on", async () => {
      // The oldest one is the sixth in the line.
      const sixth = await project();
      const mine = await project(sixth.source.userId);

      for (let count = 3; count <= 6; count += 1) {
        await project(mine.source.userId);
      }

      const other = await project();
      expect(await enqueue()).toBe(7);
      const users: string[] = [];

      for (let next = await started(); next; next = await started()) {
        users.push(next.userId);
      }

      expect(users).toEqual([other.source.userId, ...Array<string>(5).fill(mine.source.userId)]);
      // The round before a job: without other work, too, the sixth hears "tomorrow".
      await store.tidy(V4);
      const waiting = await admin.query<{ waits_for: string; later: boolean }>(
        `SELECT waits_for, continues_at > now() AS later FROM explanations WHERE status = 'WAITING'`,
      );
      expect(waiting.rows).toEqual([{ waits_for: "user_limit", later: true }]);

      // Deleting a repository gives nothing back, and neither does a wait that is over.
      await admin.query("DELETE FROM repositories WHERE id = $1", [mine.source.repositoryId]);
      await waitIsOver();
      expect(await store.claimNext(V4)).toBeUndefined();
      await admin.query(
        "UPDATE usage_records SET created_at = created_at - interval '2 days' WHERE user_id = $1",
        [mine.source.userId],
      );
      await waitIsOver();
      expect((await store.claimNext(V4))?.userId).toBe(mine.source.userId);
    });

    it("stops everybody when the day is used up, and goes on with the one it had begun", async () => {
      const second = await project();
      const first = await project();
      await enqueue();
      const claimed = await claim();
      await store.setGroups(claimed, 2);
      await store.saveGroup(claimed, group("Loan"));
      const until = tomorrow();
      await store.release(claimed, { reason: "day_limit", until });

      expect(await store.next(V4)).toBeUndefined();
      expect(await store.claimNext(V4)).toBeUndefined();
      expect(await read(first)).toMatchObject({
        state: "waiting_until_tomorrow",
        continuesAt: until.toISOString(),
        progress: { done: 1, total: 2 },
        // What is there already can be shown.
        pages: [{ pageId: "p1" }],
      });
      expect(await read(second)).toMatchObject({
        state: "waiting_until_tomorrow",
        continuesAt: until.toISOString(),
        progress: null,
        pages: [],
      });

      await waitIsOver();
      expect((await read(second))?.state).toBe("waiting");
      const again = await claim();
      expect(again).toMatchObject({ id: claimed.id, claim: 2, saved: [asked("Loan")] });
      expect((await claim()).repositoryId).toBe(second.source.repositoryId);
      expect(await usageOf(first.source.userId)).toBe(1);
    });
  });

  describe("one explanation", () => {
    it("saves every group once and ends complete", async () => {
      const mine = await project();
      // The worker puts it into the line within seconds.
      expect(await read(mine)).toMatchObject({ state: "waiting", progress: null, about: null });
      await enqueue();
      expect((await read(mine))?.state).toBe("waiting");
      const claimed = await claim();
      expect(await read(mine)).toMatchObject({ state: "running", progress: null });
      expect(await store.setGroups(claimed, 2)).toBe(true);
      expect(await store.saveGroup(claimed, group("First", "A library."))).toBe(true);
      expect(await read(mine)).toMatchObject({
        state: "running",
        progress: { done: 1, total: 2 },
        about: { text: "A library.", writtenBy: "ai" },
        sentence: "The texts for this project are being written: 1 of 2 parts are done.",
      });
      expect(await store.saveGroup(claimed, group("Second"))).toBe(true);
      // The first answer stays, and is not a third group.
      expect(await store.saveGroup(claimed, { ...group("Again"), asked: asked("First") })).toBe(
        true,
      );
      expect(await store.saveGroup(claimed, group("Too many"))).toBe(false);
      await store.finish(claimed);
      const answer = await read(mine);
      expect(answer).toMatchObject({
        analysisId: mine.analysisId,
        commitSha: SHA,
        state: "ready",
        continuesAt: null,
        about: { text: "A library." },
      });
      expect(answer?.purposes.map(({ name }) => name)).toEqual(["First", "Second"]);
      expect(await store.claimNext(V4)).toBeUndefined();
    });

    it("saves two answers that arrive at the same moment, each once", async () => {
      const mine = await project();
      await enqueue();
      const claimed = await claim();
      await store.setGroups(claimed, 2);
      const names = ["First", "First", "Second", "Second"];
      const saved = await Promise.all(names.map((name) => store.saveGroup(claimed, group(name))));
      expect(saved).toEqual([true, true, true, true]);
      expect((await read(mine))?.purposes.map(({ name }) => name).sort()).toEqual([
        "First",
        "Second",
      ]);
      expect(await usageOf(mine.source.userId)).toBe(1);
    });

    it("ends partial with some groups or a cut project, and failed without any", async () => {
      for (const [saved, isCut, state] of [
        [2, false, "ready"],
        [2, true, "partial"],
        [1, false, "partial"],
        [0, false, "failed"],
      ] as const) {
        const mine = await project();
        await enqueue();
        const claimed = await claim();
        await store.setGroups(claimed, 2);

        for (const name of ["Loan", "Book"].slice(0, saved)) {
          await store.saveGroup(claimed, group(name));
        }

        await store.finish(claimed, { isCut });
        expect((await read(mine))?.state).toBe(state);
      }
    });

    it("lets a worker that lost it change nothing", async () => {
      const mine = await project();
      await enqueue();
      const old = await claim();
      await store.setGroups(old, 2);
      await age(old.id, 4);
      expect(await store.claimNext(V4)).toBeUndefined();
      await age(old.id, 6);
      const next = await claim();
      expect(next).toMatchObject({ id: old.id, claim: 2 });
      expect(await store.isMine(old)).toBe(false);
      expect(await store.setGroups(old, 1)).toBe(false);
      expect(await store.saveGroup(old, group("Old"))).toBe(false);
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
        await enqueue();

        for (let start = 1; start <= 3; start += 1) {
          const claimed = await claim();
          await store.setGroups(claimed, 2);

          if (saved) {
            await store.saveGroup(claimed, group("Loan"));
          }

          await age(claimed.id, 6);
        }

        // No job is made for it, so every round looks for it.
        expect(await store.next(V4)).toBeUndefined();
        await store.tidy(V4);
        expect((await read(crashed))?.state).toBe(state);
      }

      const refused = await project();
      await enqueue();

      for (let start = 1; start <= 3; start += 1) {
        await store.release(await claim(), { reason: "retry", until: new Date(0) });
      }

      expect((await read(refused))?.state).toBe("failed");
    });

    it("does not count a clean shutdown or a limit as a bad start", async () => {
      await project();
      await enqueue();

      for (let start = 1; start <= 5; start += 1) {
        await store.release(await claim());
        await store.release(await claim(), { reason: "day_limit", until: new Date(0) });
      }

      expect((await claim()).claim).toBe(11);
    });
  });

  describe("stopping it", () => {
    const cancel = ({ source, analysisId }: Awaited<ReturnType<typeof project>>) =>
      cancelExplanations(api, source.userId, analysisId);

    it("ends the work at once, keeps what is there and comes back after a new analysis", async () => {
      const mine = await project();
      await enqueue();
      const claimed = (await started()) as ClaimedExplanation;
      expect(await cancel(mine)).toBe(true);
      // Again: it is on its way.
      expect(await cancel(mine)).toBe(true);
      expect(await read(mine)).toMatchObject({ state: "cancelled", pages: [{ pageId: "p1" }] });
      expect(await store.isMine(claimed)).toBe(false);
      expect(await store.saveGroup(claimed, group("Late"))).toBe(false);
      // A worker that gives it back does not put it into the line again.
      await store.release(claimed);
      expect(await store.claimNext(V4)).toBeUndefined();
      await store.tidy();
      expect(await read(mine)).toMatchObject({ state: "cancelled", purposes: [{ name: "Loan" }] });
      // Finished: there is nothing to stop.
      expect(await cancel(mine)).toBe(false);

      expect(await enqueue()).toBe(0);
      await analyzedAgain(mine);
      expect(await enqueue()).toBe(1);
      expect(await claim()).toMatchObject({ id: claimed.id, saved: [asked("Loan")] });
    });

    it("also works for one that waits, and only for its owner", async () => {
      const mine = await project();
      const stranger = await project();
      await enqueue();
      expect(await cancelExplanations(api, stranger.source.userId, mine.analysisId)).toBe(false);
      expect((await read(mine))?.state).toBe("waiting");
      expect(await cancel(mine)).toBe(true);
      expect((await claim()).repositoryId).toBe(stranger.source.repositoryId);
      expect(await store.claimNext(V4)).toBeUndefined();
      await store.tidy();
      expect((await read(mine))?.state).toBe("cancelled");
      expect((await read(stranger))?.state).toBe("running");
    });
  });

  describe("reading", () => {
    it("says that it is off, and keeps showing what is there", async () => {
      const half = await project();
      const finished = await project();
      const without = await project();
      await enqueue();
      await store.finish((await claim()) as ClaimedExplanation);
      const whole = await claim();
      await store.setGroups(whole, 1);
      await store.saveGroup(whole, group("Whole"));
      await store.finish(whole);
      await started();
      const waiting = await project();
      await enqueue();
      const states = async () =>
        Promise.all(
          [without, finished, half, waiting].map(async (one) => (await read(one))?.state),
        );
      expect(await states()).toEqual(["failed", "ready", "running", "waiting"]);
      await store.setStatus(undefined);
      expect(await states()).toEqual(["failed", "ready", "partial", "off"]);
      // A worker that never started has said nothing.
      await admin.query("DELETE FROM ai_status");
      expect(await states()).toEqual(["failed", "ready", "partial", "off"]);
    });

    it("costs one small question while nothing changes", async () => {
      const mine = await project();
      const seen: string[] = [];
      const look = async () => {
        const found = await readExplanations(
          api,
          mine.source.userId,
          mine.analysisId,
          (version) => seen.includes(version),
          ENGINE,
        );
        seen.push(found?.version ?? "?");
        return found?.answer?.state;
      };
      expect(await look()).toBe("waiting");
      expect(await look()).toBeUndefined();
      await enqueue();
      expect(await look()).toBe("waiting");
      const claimed = await claim();
      expect(await look()).toBe("running");
      await store.setGroups(claimed, 2);
      expect(await look()).toBe("running");
      await store.isMine(claimed);
      expect(await look()).toBeUndefined();
      await store.saveGroup(claimed, group("Loan"));
      expect(await look()).toBe("running");
      await store.finish(claimed);
      expect(await look()).toBe("partial");
      expect(await look()).toBeUndefined();
    });
  });

  describe("whose texts they are", () => {
    it("shows them to nobody else", async () => {
      const mine = await project();
      await enqueue();
      const claimed = await claim();
      await store.setGroups(claimed, 1);
      await store.saveGroup(claimed, group("Loan"));
      await store.finish(claimed);
      const stranger = await project();
      expect(await readExplanations(api, stranger.source.userId, mine.analysisId)).toBeUndefined();
      expect(await read(stranger)).toMatchObject({ state: "waiting", purposes: [], about: null });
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
      await enqueue();
      const old = await claim();
      await store.setGroups(old, 1);
      await store.saveGroup(old, group("Old"));
      await store.finish(old);
      await enqueue(V5);
      const shown = async () => {
        const answer = await read(mine);
        return [answer?.state, answer?.purposes[0]?.name];
      };
      expect(await shown()).toEqual(["ready", "Old"]);
      const next = await claim(V5);
      await store.setGroups(next, 1);
      await store.saveGroup(next, group("New"));
      expect(await shown()).toEqual(["ready", "Old"]);
      await store.finish(next);
      expect(await shown()).toEqual(["ready", "New"]);
    });

    it("never moves them to somebody else", async () => {
      await project();
      const stranger = await project();
      await enqueue();
      await expect(
        worker.query("UPDATE explanations SET user_id = $1, repository_id = $2", [
          stranger.source.userId,
          stranger.source.repositoryId,
        ]),
      ).rejects.toMatchObject({ code: "42501" });
    });

    it("gives them to a new analysis of the same commit, but not of another one", async () => {
      const mine = await project();
      await enqueue();
      const claimed = await claim();
      await store.setGroups(claimed, 1);
      await store.saveGroup(claimed, group("Loan"));
      await store.finish(claimed);
      const again = async (commit: string) =>
        (await readAs(mine.source.userId, await analyzedAgain(mine, commit)))?.state;
      expect(await again(SHA)).toBe("ready");
      expect(await again("b".repeat(40))).toBe("waiting");
    });

    it("stops at once when the repository is deleted, and goes with it", async () => {
      const mine = await project();
      await enqueue();
      const claimed = await claim();
      await store.setGroups(claimed, 2);
      await store.saveGroup(claimed, group("Loan"));
      const later = await project();
      await enqueue();
      await api.query("UPDATE repositories SET delete_requested_at = now() WHERE id = ANY($1)", [
        [mine.source.repositoryId, later.source.repositoryId],
      ]);
      expect(await store.isMine(claimed)).toBe(false);
      expect(await store.saveGroup(claimed, group("Late"))).toBe(false);
      expect(await store.claimNext(V4)).toBeUndefined();
      expect(await enqueue(V5)).toBe(0);
      expect(await read(mine)).toBeUndefined();
      expect(await cancelExplanations(api, mine.source.userId, mine.analysisId)).toBe(false);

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
