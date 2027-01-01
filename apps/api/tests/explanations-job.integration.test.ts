// The job that writes the texts on the real, migrated database, with the real count of
// the requests and the worker's rights. Only GitHub and the AI are fakes. Runs in the
// db-roles container (CI smoke step 02), like analysis-store.integration.test.ts.
import { createHash, randomInt, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ENGINE_VERSION } from "../src/analysis/config.js";
import { createAnalysisService } from "../src/analysis/service.js";
import { type AnalysisStore, createAnalysisStore } from "../src/analysis/store.js";
import { API_QUERY_LIMITS, WORKER_QUERY_LIMITS } from "../src/config/timeouts.js";
import { createCodeReader } from "../src/explanations/code-reader.js";
import { createExplanationDispatcher } from "../src/explanations/dispatcher.js";
import { createFactReader } from "../src/explanations/facts.js";
import { createAiLimits, withLimits } from "../src/explanations/limits.js";
import { planOf } from "../src/explanations/plan.js";
import { AiError, type AiProvider, type AiRequest } from "../src/explanations/provider.js";
import { cancelExplanations, readExplanations } from "../src/explanations/read.js";
import { reportsOfOwner } from "../src/explanations/reports-cli.js";
import { createReportStore, MAX_REPORTS, writtenTexts } from "../src/explanations/reports.js";
import { createExplainer, GROUP_TRIES, sleepFor } from "../src/explanations/run.js";
import { createExplanationStore, type ExplanationStore } from "../src/explanations/store.js";
import { createFlowService } from "../src/flows/service.js";
import type { FlowFacts } from "../src/scanner/facts.js";
import type { ScanSummary } from "../src/scanner/scan.js";
import { emptyParseSummary } from "../src/scanner/symbols.js";
import { createSourceCache } from "../src/source/cache.js";
import { createAdminPool, createRolePool } from "./db-privileges-helpers.js";
import { drawnPages, goodAnswer, idsOf } from "./explanation-samples.js";
import { filesOf } from "./flow-files.js";
import { medislot } from "./flow-samples/medislot.js";
import { thumbify } from "./flow-samples/thumbify.js";

const shouldRun = process.env.DEVMIRROR_RUN_DB_PRIVILEGES === "1";
const SHA = "a".repeat(40);
/** On a busy computer, too. */
const SOON = { timeout: 20_000 };
const instructions = { version: "v-test", forItems: "ITEMS", forProject: "PROJECT" };
const writing = { instructionsVersion: instructions.version, model: "fake-model" };
const codeOf = (path: string, lines: number) => `// ${path}\n${"let a = 1;\n".repeat(lines)}`;

describe.skipIf(!shouldRun)("writing the texts", { timeout: 60_000 }, () => {
  let admin: Pool;
  let api: Pool;
  let worker: Pool;
  let analyses: AnalysisStore;
  let store: ExplanationStore;
  const users: string[] = [];

  beforeAll(() => {
    admin = createAdminPool();
    api = createRolePool("api", API_QUERY_LIMITS);
    worker = createRolePool("worker", WORKER_QUERY_LIMITS);
    analyses = createAnalysisStore(worker);
    store = createExplanationStore(worker);
  });
  beforeEach(async () => {
    // AI has been on for a long time.
    await store.setStatus(writing);
    await admin.query("UPDATE ai_status SET on_since = now() - interval '30 days'");
  });

  const clean = async () => {
    await admin.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [users]);
    await admin.query("DELETE FROM ai_requests WHERE model = 'fake-model'");
  };
  beforeEach(clean);

  afterAll(async () => {
    await clean();
    await admin.query("DELETE FROM ai_status");
    await Promise.allSettled([admin.end(), api.end(), worker.end()]);
  }, 60_000);

  /** A finished analysis, stored by the worker's own code. */
  async function analyzed(facts: FlowFacts = medislot()) {
    const userId = randomUUID();
    users.push(userId);
    await api.query("INSERT INTO users (id, display_name) VALUES ($1, 'Fake')", [userId]);
    const created = await api.query<{ id: string }>(
      `INSERT INTO analysis_runs (user_id, requested_name) VALUES ($1, 'fake/repository')
       RETURNING id`,
      [userId],
    );
    const run = (await analyses.claim(created.rows[0]!.id))!;
    const gitHubId = randomInt(1, 2 ** 40);
    const repositoryId = (await analyses.confirmRepository(
      run,
      { gitHubId, fullName: "Fake/Repository", defaultBranch: "main", commitSha: SHA },
      ENGINE_VERSION,
    ))!;
    const files = filesOf(facts).map((file) => {
      const text = codeOf(file.path, file.lines);
      return {
        ...file,
        size: text.length,
        sha256: createHash("sha256").update(text).digest("hex"),
      };
    });
    const published = await analyses.publish(run, {
      files,
      summary: { files: files.length } as ScanSummary,
      parse: emptyParseSummary(),
      links: { packages: [], routes: [], relations: [], outcomes: files.map(() => null) },
      facts,
    });
    expect(published).toBe(true);
    return { userId, runId: run.runId, repositoryId, gitHubId, files };
  }
  type Analyzed = Awaited<ReturnType<typeof analyzed>>;

  /** A whole worker for the texts: its own dispatcher, count and cache. */
  function start(
    projects: Analyzed[],
    {
      answer = goodAnswer,
      perDay = 100,
      perTurn = perDay,
      beatMs = 20,
    }: Partial<{
      answer: (request: AiRequest, project: Analyzed) => unknown;
      perDay: number;
      perTurn: number;
      beatMs: number;
    }> = {},
  ) {
    const requests: AiRequest[] = [];
    const provider: AiProvider = {
      model: writing.model,
      async ask(request) {
        requests.push(request);
        return { json: await answer(request, current!), inputTokens: 1, outputTokens: 1 };
      },
    };
    // Every project here has the same name, so GitHub's ID says which one it is.
    let current: Analyzed | undefined;
    const facts = createFactReader(worker);
    const gitHub = {
      getRepository: async () => ({
        repository: {
          id: current!.gitHubId,
          fullName: "Fake/Repository",
          private: false,
          visibility: "public",
          defaultBranch: "main",
        },
        rateLimit: {},
      }),
      getFile: async (_owner: string, _name: string, _sha: string, path: string) =>
        Buffer.from(codeOf(path, current!.files.find((file) => file.path === path)!.lines)),
    };
    const log = { info: vi.fn(), error: vi.fn() };
    const store = createExplanationStore(worker, { requestsPerTurn: perTurn });
    const explainer = createExplainer({
      store,
      facts: async (source) => {
        current = projects.find(({ repositoryId }) => repositoryId === source.repositoryId);
        return facts(source);
      },
      code: createCodeReader({
        gitHub: gitHub as never,
        cache: createSourceCache(),
        record: (project, count) => analyses.recordGitHubRequests(project, count),
      }),
      provider: withLimits(
        provider,
        createAiLimits(worker, { requestsPerDay: perDay, requestsPerMinute: 1_000 }),
      ),
      instructions,
      beatMs,
      sleep: (_ms, signal) => sleepFor(1, signal),
      log,
    });
    const jobs: string[] = [];
    const dispatcher = createExplanationDispatcher({
      store,
      on: {
        queue: {
          add: async (_name, _data, { jobId }) => {
            jobs.push(jobId);
          },
        },
        writing,
      },
      log,
    });
    /** Looks for work and does it, until there is none. */
    const work = async () => {
      for (;;) {
        const before = jobs.length;
        await dispatcher.runOnce();
        expect(log.error).not.toHaveBeenCalled();
        if (jobs.length === before) return;
        await explainer.process();
      }
    };
    return { requests, jobs, explainer, dispatcher, work };
  }

  const read = async ({ userId, runId }: Analyzed) =>
    (await readExplanations(api, userId, runId))?.answer;
  const factsOf = ({ userId, repositoryId }: Analyzed) =>
    createFactReader(worker)({
      userId,
      repositoryId,
      commitSha: SHA,
      engineVersion: ENGINE_VERSION,
    });
  const groupsOf = async (project: Analyzed) => planOf((await factsOf(project))!).groups.length;
  /** The provider's day ends. */
  const nextDay = async () => {
    await admin.query("UPDATE ai_requests SET created_at = created_at - interval '2 days'");
    await admin.query(
      `UPDATE explanations SET continues_at = now() - interval '1 second'
       WHERE continues_at IS NOT NULL`,
    );
  };
  const asked = (requests: AiRequest[]) => requests.map((request) => idsOf(request).join());

  it("reads the same facts as the page, and only for their owner", async () => {
    const mine = await analyzed();
    const other = await analyzed(thumbify());
    const facts = createFactReader(worker);
    const source = {
      userId: mine.userId,
      repositoryId: mine.repositoryId,
      commitSha: SHA,
      engineVersion: ENGINE_VERSION,
    };
    const found = (await facts(source))!;
    const flows = createFlowService(api);
    expect(found.overview).toEqual(await flows.overview(mine.userId, mine.runId));
    expect(found.flows.length).toBe(medislot().flows.length);
    for (const flow of found.flows) {
      expect(flow).toEqual(await flows.flow(mine.userId, mine.runId, flow.id));
    }
    expect(found.files.size).toBe(mine.files.length);
    expect(await facts({ ...source, userId: other.userId })).toBeUndefined();
    expect(await facts({ ...source, repositoryId: other.repositoryId })).toBeUndefined();
    expect(await facts({ ...source, commitSha: "b".repeat(40) })).toBeUndefined();
  });

  it("starts by itself after an analysis, and the page and the list get the texts", async () => {
    const mine = await analyzed();
    const service = createAnalysisService(api);
    const before = (await service.list(mine.userId))[0]!;
    expect(before.project).toEqual({
      about: null,
      sentence: "A MERN project with React, Express and Mongoose: 2 websites and 1 server.",
      pages: drawnPages((await createFlowService(api).overview(mine.userId, mine.runId))!),
      routes: medislot().totals.routes,
      models: medislot().totals.models,
    });
    const t = start([mine]);
    await t.work();
    const count = await groupsOf(mine);
    expect(t.requests).toHaveLength(count);
    const texts = await read(mine);
    expect(texts).toMatchObject({ state: "ready", progress: { done: count, total: count } });
    expect(texts!.pages.length).toBeGreaterThan(10);
    const about = { text: "People find a doctor here and choose a time.", writtenBy: "ai" };
    expect(texts!.about).toEqual(about);
    expect((await service.list(mine.userId))[0]!.project).toEqual({ ...before.project, about });
    expect((await service.get(mine.userId, mine.runId))!.project!.about).toEqual(about);

    // The same commit again: nothing is asked.
    await t.work();
    expect(t.requests).toHaveLength(count);
    const usage = await admin.query<{ type: string; count: number }>(
      `SELECT operation_type AS type, count(*)::int FROM usage_records
       WHERE user_id = $1 AND operation_type IN ('explanation', 'github_request')
       GROUP BY 1 ORDER BY 1`,
      [mine.userId],
    );
    expect(usage.rows).toEqual([
      { type: "explanation", count: 1 },
      { type: "github_request", count },
    ]);
  });

  describe("this is wrong", () => {
    const reports = () => createReportStore(api);
    const written = async () => {
      const mine = await analyzed();
      await start([mine]).work();
      const texts = (await read(mine))!;
      return { mine, texts, all: writtenTexts(texts, texts.about?.text ?? null) };
    };
    const rows = async ({ userId }: Analyzed) =>
      (await admin.query("SELECT * FROM text_reports WHERE user_id = $1", [userId])).rows as {
        note: string | null;
        instructions_version: string;
        model: string;
        commit_sha: string;
      }[];
    const added = async (project: Analyzed, texts: Awaited<ReturnType<typeof written>>["all"]) => {
      const report = await reports().add(project.userId, project.runId, texts);
      if (typeof report !== "object") throw new Error(`Not added: ${report}`);
      return report;
    };

    it("stays with the account until Undo, in the page and in the list", async () => {
      const { all, mine } = await written();
      const service = createAnalysisService(api);
      const listed = async () => (await service.list(mine.userId))[0]!.project!.about;
      const version = async () => (await readExplanations(api, mine.userId, mine.runId))!.version;
      const about = all.find(({ kind }) => kind === "about")!;
      const step = all.find(({ kind }) => kind === "step")!;
      const first = await version();

      const { id } = await added(mine, [about]);
      const second = await version();
      expect(second).not.toBe(first);
      expect((await read(mine))!.reports).toEqual([{ id, texts: [about], note: null }]);
      // The text itself is still there, for the page to bring it back.
      expect((await read(mine))!.about).not.toBeNull();
      expect(await listed()).toBeNull();
      expect((await rows(mine))[0]).toMatchObject({
        instructions_version: "v-test",
        model: "fake-model",
        commit_sha: SHA,
      });

      expect(await reports().note(mine.userId, mine.runId, id, "'; DROP TABLE users; --")).toBe(
        true,
      );
      expect(await version()).not.toBe(second);
      expect((await read(mine))!.reports[0]?.note).toBe("'; DROP TABLE users; --");
      // Two tabs, or two clicks: one report, and its note stays.
      const twice = await Promise.all([1, 2, 3].map(() => added(mine, [about])));
      expect(new Set(twice.map((one) => one.id))).toEqual(new Set([id]));
      expect(twice[0]!.note).toBe("'; DROP TABLE users; --");
      // Another line is no other text.
      const moved = { ...step, line: 9_999 } as typeof step;
      expect((await added(mine, [moved])).texts).toEqual([step]);

      expect(await reports().remove(mine.userId, mine.runId, id)).toBe(true);
      expect(await reports().remove(mine.userId, mine.runId, id)).toBe(false);
      expect((await read(mine))!.reports.map((one) => one.texts)).toEqual([[step]]);
      expect(await listed()).not.toBeNull();
    });

    it("keeps only what the AI wrote here, and not more than it can hold", async () => {
      const { all, mine } = await written();
      const [text] = all;
      for (const other of [
        [{ kind: "about", text: "My own words.", writtenBy: "ai" } as const],
        [text!, { ...text!, text: "My own words." } as typeof text & object],
      ]) {
        expect(await reports().add(mine.userId, mine.runId, other)).toBe("unknown_text");
      }
      expect(await rows(mine)).toEqual([]);
      await admin.query(
        `INSERT INTO text_reports (user_id, repository_id, commit_sha, instructions_version, model,
                                   texts, fingerprint)
         SELECT $1, $2, $3, 'v1', 'fake-model', '[{}]', lpad(to_hex(n), 64, '0')
         FROM generate_series(1, $4) n`,
        [mine.userId, mine.repositoryId, SHA, MAX_REPORTS],
      );
      expect(await reports().add(mine.userId, mine.runId, [text!])).toBe("full");
    });

    it("is shown again as soon as another text has taken its place", async () => {
      const { all, mine } = await written();
      const about = all.find(({ kind }) => kind === "about")!;
      await added(mine, [about]);
      await admin.query("UPDATE explanations SET about = 'Something else.' WHERE user_id = $1", [
        mine.userId,
      ]);
      expect((await read(mine))!.reports).toEqual([]);
      const service = createAnalysisService(api);
      expect((await service.list(mine.userId))[0]!.project!.about?.text).toBe("Something else.");
      // The report itself stays for the list in the terminal.
      expect(await rows(mine)).toHaveLength(1);
    });

    it("nobody else sees, changes, removes or causes it", async () => {
      const { all, mine } = await written();
      const other = await written();
      const about = all.find(({ kind }) => kind === "about")!;
      const { id } = await added(mine, [about]);
      const store = reports();

      // The same project and the same words, but another account.
      expect((await read(other.mine))!.reports).toEqual([]);
      for (const [user, run] of [
        [other.mine.userId, mine.runId],
        [other.mine.userId, other.mine.runId],
        [mine.userId, other.mine.runId],
      ] as const) {
        expect(await store.note(user, run, id, "theirs")).toBe(false);
        expect(await store.remove(user, run, id)).toBe(false);
      }
      expect(await store.add(other.mine.userId, mine.runId, [about])).toBeUndefined();
      expect(await rows(other.mine)).toEqual([]);
      expect(await rows(mine)).toMatchObject([{ note: null }]);
      // Also not in SQL: a report belongs to the owner of the repository.
      await expect(
        api.query(
          `INSERT INTO text_reports (user_id, repository_id, commit_sha, instructions_version,
                                     model, texts, fingerprint)
           VALUES ($1, $2, $3, 'v1', 'fake-model', '[{}]', repeat('a', 64))`,
          [other.mine.userId, mine.repositoryId, SHA],
        ),
      ).rejects.toMatchObject({ code: "23503" });
    });

    it("can still be taken back on a page that shows an older analysis", async () => {
      const { all, mine } = await written();
      const other = await written();
      const { id } = await added(mine, [all[0]!]);
      await admin.query("UPDATE analysis_runs SET superseded_at = now() WHERE id = $1", [
        mine.runId,
      ]);
      // Only what counts now can be reported.
      expect(await reports().add(mine.userId, mine.runId, [all[1]!])).toBeUndefined();
      expect(await reports().note(other.mine.userId, mine.runId, id, "not mine")).toBe(false);
      expect(await reports().remove(other.mine.userId, mine.runId, id)).toBe(false);
      expect(await reports().note(mine.userId, mine.runId, id, "No.")).toBe(true);
      expect(await reports().remove(mine.userId, mine.runId, id)).toBe(true);
    });

    it("goes with the repository: at once for everybody, and then from the database", async () => {
      const { all, mine } = await written();
      const other = await written();
      const { id } = await added(mine, [all[0]!]);
      await added(other.mine, [other.all[0]!]);
      const service = createAnalysisService(api);
      expect(await service.deleteRepository(mine.userId, mine.repositoryId)).toBe("deleting");
      expect(await read(mine)).toBeUndefined();
      expect(await reports().add(mine.userId, mine.runId, [all[1]!])).toBeUndefined();
      expect(await reports().note(mine.userId, mine.runId, id, "late")).toBe(false);
      expect(await reports().remove(mine.userId, mine.runId, id)).toBe(false);

      for (let left = await analyses.nextDeletion(); left; left = await analyses.nextDeletion()) {
        while (await analyses.deleteStep(left));
      }
      expect(await rows(mine)).toEqual([]);
      expect(await rows(other.mine)).toHaveLength(1);
    });

    it("the owner's command reads only what the owner has reported", async () => {
      const { all, mine } = await written();
      const other = await written();
      const gitHubId = String(randomInt(1, 2 ** 40));
      await admin.query(
        `INSERT INTO auth_identities (user_id, provider, provider_user_id)
         VALUES ($1, 'github', $2)`,
        [mine.userId, gitHubId],
      );
      await added(other.mine, [other.all[0]!]);
      const { id } = await added(mine, [all[0]!]);
      await reports().note(mine.userId, mine.runId, id, "No.");
      const listed = () => reportsOfOwner(admin, { githubId: gitHubId });

      // Without a place on the allowlist nobody is the owner.
      expect(await listed()).toEqual([]);
      await admin.query(
        `INSERT INTO access_allowlist (identifier_type, identifier, added_by)
         VALUES ('github_id', $1, 'test')`,
        [gitHubId],
      );
      try {
        expect(await listed()).toMatchObject([
          {
            project: "Fake/Repository",
            texts: [all[0]],
            note: "No.",
            instructions: "v-test",
            model: "fake-model",
          },
        ]);
        expect(await reportsOfOwner(admin, {})).toEqual([]);
        await createAnalysisService(api).deleteRepository(mine.userId, mine.repositoryId);
        expect(await listed()).toEqual([]);
      } finally {
        await admin.query("DELETE FROM access_allowlist WHERE identifier = $1", [gitHubId]);
      }
    });
  });

  it("stops in the middle of a project at the limit of the day, and goes on in order", async () => {
    const second = await analyzed(thumbify());
    const first = await analyzed();
    const [firstCount, secondCount] = [await groupsOf(first), await groupsOf(second)];
    expect(firstCount).toBeGreaterThan(2);
    const t = start([first, second], { perDay: 2, perTurn: 100 });
    await t.work();
    expect(t.requests).toHaveLength(2);
    expect(await read(first)).toMatchObject({
      state: "waiting_until_tomorrow",
      progress: { done: 2, total: firstCount },
    });
    expect((await read(first))!.pages.length).toBeGreaterThan(0);
    expect((await read(second))!.state).toBe("waiting_until_tomorrow");
    // Nobody tries before the day is over, also after a restart.
    const restarted = start([first, second], { perDay: 2 });
    await restarted.work();
    expect(restarted.jobs).toEqual([]);

    let days = 1;

    for (; (await read(second))!.state !== "ready"; days += 1) {
      expect(days).toBeLessThan(10);
      await nextDay();
      await t.work();
    }

    expect(days).toBe(Math.ceil((firstCount + secondCount) / 2));
    expect(await read(first)).toMatchObject({ state: "ready" });
    // Every part once, the newer project first.
    expect(t.requests).toHaveLength(firstCount + secondCount);
    const saved = await admin.query<{ repository_id: string }>(
      `SELECT e.repository_id FROM explanation_groups g JOIN explanations e ON e.id = g.explanation_id
       WHERE e.user_id = ANY ($1::uuid[]) ORDER BY g.created_at`,
      [[first.userId, second.userId]],
    );
    expect(saved.rows.map((row) => row.repository_id)).toEqual([
      ...Array<string>(firstCount).fill(first.repositoryId),
      ...Array<string>(secondCount).fill(second.repositoryId),
    ]);
  });

  it("a project that the AI always refuses ends, and the one behind it gets its texts", async () => {
    const good = await analyzed(thumbify());
    const refused = await analyzed();
    const t = start([refused, good], {
      answer: (request, project) => {
        if (project.runId === refused.runId) throw new AiError("REFUSED", 400);
        return goodAnswer(request);
      },
    });
    await t.work();
    expect((await read(good))!.state).toBe("ready");
    expect(await read(refused)).toMatchObject({
      state: "waiting",
      sentence: expect.stringContaining("in a few hours"),
    });

    for (let round = 2; round <= 3; round += 1) {
      await nextDay();
      await t.work();
    }

    expect((await read(refused))!.state).toBe("failed");
    expect(t.requests).toHaveLength(3 * 2 + (await groupsOf(good)));
  });

  it("a project that gets no answer blocks another one for one day at most", async () => {
    const DAY = 5;
    const good = await analyzed(thumbify());
    const busy = await analyzed();
    const asks: string[] = [];
    // A new worker every day: nothing but the database knows what happened before.
    const day = async (...others: Analyzed[]) => {
      const t = start([busy, good, ...others], {
        perDay: DAY,
        answer: (request, project) => {
          asks.push(project.runId);
          expect(asks.length).toBeLessThan(200);
          if (project.runId === busy.runId) throw new AiError("BUSY", 503);
          return goodAnswer(request);
        },
      });
      await t.work();
      expect(t.requests.length).toBeLessThanOrEqual(DAY);
      await nextDay();
    };
    await day();
    expect(asks).toEqual(Array<string>(DAY).fill(busy.runId));
    await day();
    expect(asks[DAY]).toBe(good.runId);
    expect((await read(good))!.state).toBe("ready");

    // One that comes later does not wait for it either.
    const later = await analyzed(thumbify());
    const before = asks.length;
    await day(later);
    expect(asks[before]).toBe(later.runId);
    expect((await read(later))!.state).toBe("ready");

    for (let days = 0; (await read(busy))!.state !== "failed"; days += 1) {
      expect(days).toBeLessThan(20);
      await day();
    }

    const counted = await admin.query<{ requests: number }>(
      "SELECT requests FROM explanations WHERE user_id = $1",
      [busy.userId],
    );
    expect(counted.rows[0]!.requests).toBeLessThanOrEqual(
      3 * GROUP_TRIES * planOf((await factsOf(busy))!).groups.length,
    );
  });

  it("others get their turn on the same day, if there are requests left", async () => {
    const good = await analyzed(thumbify());
    const busy = await analyzed();
    const asks: string[] = [];
    const t = start([busy, good], {
      perTurn: 5,
      answer: (request, project) => {
        asks.push(project.runId);
        if (project.runId === busy.runId) throw new AiError("BUSY", 503);
        return goodAnswer(request);
      },
    });
    await t.work();
    expect(asks.indexOf(good.runId)).toBe(5);
    expect((await read(good))!.state).toBe("ready");
    expect((await read(busy))!.state).toBe("failed");
  });

  it("a part that is always busy ends the project as partial, with all other texts", async () => {
    const mine = await analyzed();
    const [bad] = planOf((await factsOf(mine))!).groups;
    const ids = new Set(bad!.items.map(({ id }) => id));
    const t = start([mine], {
      answer: (request) => {
        if (idsOf(request).some((id) => ids.has(id))) throw new AiError("BUSY", 503);
        return goodAnswer(request);
      },
    });
    await t.work();
    const count = await groupsOf(mine);
    expect(await read(mine)).toMatchObject({
      state: "partial",
      progress: { done: count - 1, total: count + 1 },
      about: null,
    });
    expect((await read(mine))!.routes).toHaveLength(medislot().routes.length);
    expect(t.requests).toHaveLength(count - 1 + 3 * GROUP_TRIES);
  });

  it("lists as many pages as the Overview draws, not as many as there are addresses", async () => {
    const facts = medislot();
    const page = facts.pages[0]!;
    // Two more addresses of one page, as in apex-gym, and one with the same name in another file.
    facts.pages.push({ ...page, key: "again-1", path: "/again" });
    facts.pages.push({ ...page, key: "again-2", path: "/once-more" });
    facts.pages.push({ ...page, key: "other", place: [facts.pages[1]!.place![0], 1, 2] });
    // The other website has the same component.
    const other = facts.pages.find(({ app }) => app !== page.app)!.app;
    facts.pages.push({ ...page, key: "other-site", app: other });
    facts.totals.pages += 4;

    for (const each of [facts, thumbify()]) {
      const mine = await analyzed(each);
      const overview = (await createFlowService(api).overview(mine.userId, mine.runId))!;
      const [run] = await createAnalysisService(api).list(mine.userId);
      expect(overview.shared.length).toBeGreaterThan(0);
      expect(run!.project!.pages).toBe(drawnPages(overview));
      expect(run!.project!.pages).toBeLessThanOrEqual(overview.pages.length);
    }
  });

  it("two workers write two projects at the same time, each part once", async () => {
    const both = [await analyzed(), await analyzed(thumbify())];
    let waiting = 0;
    let together = 0;
    const answer = async (request: AiRequest) => {
      waiting += 1;
      together = Math.max(together, waiting);
      await new Promise((resolve) => setTimeout(resolve, 30));
      waiting -= 1;
      return goodAnswer(request);
    };
    const workers = [start(both, { answer }), start(both, { answer })];
    await Promise.all(workers.map(({ work }) => work()));
    expect(together).toBe(2);
    const count = (await groupsOf(both[0]!)) + (await groupsOf(both[1]!));
    const all = workers.flatMap(({ requests }) => asked(requests));
    expect(all).toHaveLength(count);
    expect((await read(both[0]!))!.state).toBe("ready");
    expect((await read(both[1]!))!.state).toBe("ready");
    // Texts of one project never end in the other one.
    expect((await read(both[0]!))!.routes.map(({ path }) => path).sort()).toEqual(
      medislot()
        .routes.map(({ method, path }) => `${method} ${path}`)
        .sort(),
    );
  });

  it("another worker goes on after a crash, and a late answer changes nothing", async () => {
    const mine = await analyzed();
    const count = await groupsOf(mine);
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    // Gives no sign of life: as if its process hung.
    const crashed = start([mine], {
      beatMs: 3_600_000,
      answer: async (request) => {
        if (crashed.requests.length > 1) await held;
        return goodAnswer(request);
      },
    });
    await crashed.dispatcher.runOnce();
    const late = crashed.explainer.process();
    await vi.waitFor(() => expect(crashed.requests).toHaveLength(2), SOON);

    const next = start([mine]);
    await next.dispatcher.runOnce();
    expect(next.jobs).toEqual([]);
    await admin.query("UPDATE explanations SET updated_at = now() - interval '6 minutes'");
    await next.work();
    expect(next.requests).toHaveLength(count - 1);
    expect((await read(mine))!.state).toBe("ready");
    const before = await read(mine);
    release();
    await late;
    expect(crashed.requests).toHaveLength(2);
    expect(await read(mine)).toEqual(before);
  });

  it("a clean restart costs nothing but the request that was on its way", async () => {
    const mine = await analyzed();
    const count = await groupsOf(mine);
    const first = start([mine], {
      answer: (request) =>
        first.requests.length === 1
          ? goodAnswer(request)
          : new Promise((_resolve, reject) => {
              request.signal.addEventListener("abort", () =>
                reject(request.signal.reason as Error),
              );
            }),
    });
    await first.dispatcher.runOnce();
    const running = first.explainer.process();
    await vi.waitFor(() => expect(first.requests).toHaveLength(2), SOON);
    first.explainer.stop();
    await running;
    expect(await read(mine)).toMatchObject({ state: "waiting", progress: { done: 1 } });
    const next = start([mine]);
    await next.work();
    expect(next.requests).toHaveLength(count - 1);
    expect(new Set(asked([first.requests[0]!, ...next.requests])).size).toBe(count);
    expect((await read(mine))!.state).toBe("ready");
  });

  it.each([
    [
      "cancelled",
      ({ userId, runId }: Analyzed) => cancelExplanations(api, userId, runId),
      "cancelled",
    ],
    [
      "deleted",
      ({ userId, repositoryId }: Analyzed) =>
        createAnalysisService(api).deleteRepository(userId, repositoryId),
      undefined,
    ],
  ])("stops within a moment when it is %s", async (_name, stop, state) => {
    const mine = await analyzed();
    const t = start([mine], {
      answer: (request) =>
        t.requests.length === 1
          ? goodAnswer(request)
          : new Promise((_resolve, reject) => {
              request.signal.addEventListener("abort", () =>
                reject(request.signal.reason as Error),
              );
            }),
    });
    await t.dispatcher.runOnce();
    const running = t.explainer.process();
    await vi.waitFor(() => expect(t.requests).toHaveLength(2), SOON);
    await stop(mine);
    const began = performance.now();
    await running;
    expect(performance.now() - began).toBeLessThan(2_000);
    await t.work();
    expect(t.requests).toHaveLength(2);
    expect((await read(mine))?.state).toBe(state);

    if (state === undefined) {
      const left = (await analyses.nextDeletion())!;
      while (await analyses.deleteStep(left)) {
        // One step after the other, as the worker does it.
      }
      const rows = await admin.query("SELECT 1 FROM explanations WHERE user_id = $1", [
        mine.userId,
      ]);
      expect(rows.rows).toEqual([]);
    }
  });

  it("does nothing and says so when AI is off", async () => {
    const mine = await analyzed();
    await createExplanationDispatcher({ store, on: undefined }).runOnce();
    expect((await read(mine))!.state).toBe("off");
    const rows = await admin.query("SELECT 1 FROM explanations WHERE user_id = $1", [mine.userId]);
    expect(rows.rows).toEqual([]);
  });
});
