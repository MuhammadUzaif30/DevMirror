import type { ExplanationTexts } from "@devmirror/shared";
import { ANSWER_SCHEMA, checkAnswer } from "./answer.js";
import { CodeError, type CodeReader } from "./code-reader.js";
import type { AnalyzedProject, FactReader } from "./facts.js";
import type { Instructions } from "./instructions.js";
import { AiLimitError } from "./limits.js";
import { type PlannedGroup, planOf, type Written } from "./plan.js";
import { AiError, type AiProvider } from "./provider.js";
import { askedItems, questionOf } from "./question.js";
import { type AnsweredGroup, type ClaimedExplanation, type ExplanationStore } from "./store.js";

/** Name of the job on the queue `ai`. It carries nothing: the database knows whose turn it is. */
export const EXPLAIN_JOB_NAME = "explain";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Pauses after the first, second, … failure in a row, whatever was asked. */
export const PAUSES_MS = [1 * MINUTE, 2 * MINUTE, 4 * MINUTE, 8 * MINUTE, 15 * MINUTE] as const;
/** Bad or missing answers for one group in one start. The other groups come first. */
export const GROUP_TRIES = 3;
/**
 * And for all groups of one start. A project whose code spoils every answer has three
 * starts, so it never takes more requests from the others than those of one day.
 */
export const START_TRIES = 6;
/** So often GitHub may not answer before others get their turn. */
const CODE_TRIES = 6;
/** After that, groups without an answer are asked for again. Counts as one of three starts. */
export const LEFT_OVER_WAIT_MS = 6 * HOUR;
/** The key or the model is not accepted: everybody waits, instead of trying one by one. */
export const REFUSED_WAIT_MS = 6 * HOUR;
/** Something of our own did not work, for example the database. */
const OWN_FAILURE_WAIT_MS = 1 * MINUTE;
/** How often a running explanation gives a sign of life, and notices that it was stopped. */
export const BEAT_MS = 5_000;

type Stop = "lost" | "shutdown";

class StopError extends Error {
  readonly stop: Stop;

  constructor(stop: Stop) {
    super(stop);
    this.name = "StopError";
    this.stop = stop;
  }
}

/** Questions of two projects were refused, so it is not about the questions. */
class RefusedError extends Error {}

/** Waits, or rejects at once with the signal's reason. */
export function sleepFor(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason as Error);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal.addEventListener("abort", stop, { once: true });
  });
}

export interface ExplainerOptions {
  store: Pick<
    ExplanationStore,
    "claimNext" | "isMine" | "setGroups" | "saveGroup" | "release" | "finish"
  >;
  facts: FactReader;
  code: CodeReader;
  /** Counts every request itself (withLimits). */
  provider: AiProvider;
  instructions: Instructions;
  beatMs?: number;
  sleep?: typeof sleepFor;
  now?: () => number;
  log?: Pick<Console, "info" | "error">;
}

/**
 * Writes the texts of one analysis after the other. The database decides whose turn it
 * is, and keeps every answer as soon as it is checked: whatever happens, no answer is
 * asked for twice.
 */
export function createExplainer({
  store,
  facts,
  code,
  provider,
  instructions,
  beatMs = BEAT_MS,
  sleep = sleepFor,
  now = Date.now,
  log = console,
}: ExplainerOptions) {
  const active = new Set<AbortController>();
  let stopping = false;
  /** Of the provider, not of one explanation: it is busy for everybody. */
  let failuresInARow = 0;
  /** Projects with a refused question since the last answer. */
  const refused = new Set<string>();

  async function pause(id: string, code: string, signal: AbortSignal): Promise<void> {
    const ms = PAUSES_MS[Math.min(failuresInARow, PAUSES_MS.length - 1)] as number;
    failuresInARow += 1;
    log.info(`DevMirror worker: explanation ${id}: ${code}, next try in ${ms / 1_000} s.`);
    await sleep(ms, signal);
  }

  /** The code of a group. GitHub gets some time to answer again. */
  async function codeFor(
    mine: ClaimedExplanation,
    project: AnalyzedProject,
    group: PlannedGroup,
    signal: AbortSignal,
  ) {
    for (let tries = 1; ; tries += 1) {
      try {
        return await code(project, group.files, signal);
      } catch (error) {
        if (!(error instanceof CodeError) || error.code === "GONE" || tries >= CODE_TRIES) {
          throw error;
        }

        log.info(
          `DevMirror worker: explanation ${mine.id}: GitHub does not answer, ` +
            `next try in ${Math.ceil(error.waitMs / 1_000)} s.`,
        );
        await sleep(error.waitMs, signal);
      }
    }
  }

  /**
   * Asks about one group, as often as the AI is busy. Otherwise what is wrong:
   * WITHOUT_ANSWER if asking again soon cannot help, or the code of a bad answer.
   */
  async function answerFor(
    mine: ClaimedExplanation,
    project: AnalyzedProject,
    group: PlannedGroup,
    isLastTry: boolean,
    signal: AbortSignal,
  ): Promise<
    AnsweredGroup | "WITHOUT_ANSWER" | "REFUSED" | "NO_ANSWER" | "BAD_ANSWER" | "MISSING_ITEMS"
  > {
    for (;;) {
      // Read again for every try: the repository may not be public any more.
      const files = await codeFor(mine, project, group, signal);
      const items = askedItems(group, files);
      const input = questionOf(group, files);

      // Without the code, the AI could only guess.
      if (input === undefined || (group.files.length > 0 && files.size === 0)) {
        return "WITHOUT_ANSWER";
      }

      if (!(await store.isMine(mine))) {
        throw new StopError("lost");
      }

      try {
        const { json } = await provider.ask({
          instructions: group.asksForProject ? instructions.forProject : instructions.forItems,
          input,
          schema: ANSWER_SCHEMA,
          signal,
        });
        refused.clear();
        const { shown, missing, problems } = checkAnswer(items, json);

        // One that lacks more than half was cut off, or is about something else. In the
        // end, a few texts are better than none.
        if (missing.length > items.length / 2 && !(isLastTry && missing.length < items.length)) {
          return "MISSING_ITEMS";
        }

        failuresInARow = 0;
        const written: Written = { purposes: [], pages: [], routes: [], actions: [], steps: [] };

        for (const item of group.items) {
          const parts = shown.get(item.id);

          if (parts) {
            item.put(parts, written);
          }
        }

        const { about, ...texts } = written;
        log.info(
          `DevMirror worker: explanation ${mine.id}: ${items.length} asked, ` +
            `${missing.length} missing, ${[...problems.values()].reduce((a, b) => a + b, 0)} dropped.`,
        );
        return { asked: group.asked, texts: texts satisfies ExplanationTexts, about };
      } catch (error) {
        signal.throwIfAborted();

        if (error instanceof AiLimitError && error.limit === "MINUTE") {
          await sleep(Math.max(error.until.getTime() - now(), 1_000), signal);
          continue;
        }

        if (!(error instanceof AiError)) {
          throw error;
        }

        switch (error.code) {
          case "DAY_LIMIT":
          case "COSTS":
            // The count knows it by now, and says until when.
            continue;
          case "BUSY":
            await pause(mine.id, error.code, signal);
            continue;
          case "TOO_LARGE":
            return "WITHOUT_ANSWER";
          case "REFUSED":
            refused.add(mine.id);

            if (refused.size > 1) {
              refused.clear();
              throw new RefusedError();
            }

            return error.code;
          case "NO_ANSWER":
          case "BAD_ANSWER":
            return error.code;
        }
      }
    }
  }

  async function explain(mine: ClaimedExplanation, signal: AbortSignal): Promise<string> {
    const project = await facts(mine);

    if (!project) {
      await store.finish(mine, { errorCode: "ANALYSIS_GONE" });
      return "its analysis is gone";
    }

    const plan = planOf(project);
    const open = plan.groups.filter(({ asked }) => !mine.saved.includes(asked));

    if (!(await store.setGroups(mine, mine.saved.length + open.length))) {
      throw new StopError("lost");
    }

    // A later start begins with groups that had no turn if the first ones are all bad.
    const first = ((mine.starts - 1) * START_TRIES) % Math.max(open.length, 1);
    const line = [...open.slice(first), ...open.slice(0, first)].map((group) => ({
      group,
      tries: 0,
    }));
    let badAnswers = 0;
    let refusals = 0;
    let left = 0;

    for (let next = line.shift(); next; next = line.shift()) {
      const isLastTry = next.tries >= GROUP_TRIES - 1;
      const result = await answerFor(mine, project, next.group, isLastTry, signal);

      if (typeof result === "object") {
        if (!(await store.saveGroup(mine, result))) {
          throw new StopError("lost");
        }

        refusals = 0;
      } else if (result === "WITHOUT_ANSWER") {
        left += 1;
      } else if (result === "REFUSED") {
        left += 1;
        refusals += 1;

        // It may be about this project, so the next one gets its turn.
        if (refusals > 1) {
          left += line.length;
          break;
        }
      } else {
        next.tries += 1;
        badAnswers += 1;

        if (isLastTry) {
          left += 1;
        } else {
          line.push(next);
        }

        if (badAnswers >= START_TRIES) {
          left += line.length;
          break;
        }

        if (line.length > 0) {
          await pause(mine.id, result, signal);
        }
      }
    }

    if (left > 0) {
      await store.release(mine, { reason: "retry", until: new Date(now() + LEFT_OVER_WAIT_MS) });
      return `${left} of ${open.length} parts got no usable answer`;
    }

    await store.finish(mine, { isCut: plan.isCut });
    return `finished (${open.length} new parts${plan.isCut ? ", the project is larger" : ""})`;
  }

  /** What becomes of an explanation that could not go on. Undefined: an error of our own. */
  async function settle(mine: ClaimedExplanation, error: unknown): Promise<string | undefined> {
    if (error instanceof StopError) {
      if (error.stop === "lost") {
        return "stopped: cancelled, deleted, or taken by another worker";
      }

      await store.release(mine);
      return "back in the line (shutdown)";
    }

    if (error instanceof AiLimitError) {
      await store.release(mine, { reason: "day_limit", until: error.until });
      return `the requests of today are used up, on at ${error.until.toISOString()}`;
    }

    if (error instanceof RefusedError) {
      const until = new Date(now() + REFUSED_WAIT_MS);
      await store.release(mine, { reason: "refused", until });
      log.error("DevMirror worker: the AI refuses every request. Check the key and the model.");
      return `on at ${until.toISOString()}`;
    }

    if (error instanceof CodeError) {
      if (error.code === "GONE") {
        await store.finish(mine, { errorCode: "CODE_GONE" });
        return "its code is not public any more";
      }

      await store.release(mine, { reason: "retry", until: new Date(now() + LEFT_OVER_WAIT_MS) });
      return "GitHub did not answer, later again";
    }

    return undefined;
  }

  return {
    /** Processes one job: the explanation whose turn it is, if there is one. */
    async process(): Promise<void> {
      if (stopping) {
        return;
      }

      const mine = await store.claimNext({
        instructionsVersion: instructions.version,
        model: provider.model,
      });

      if (!mine) {
        return;
      }

      const controller = new AbortController();
      active.add(controller);

      // Stopped between the claim and here.
      if (stopping) {
        controller.abort(new StopError("shutdown"));
      }

      let beat: ReturnType<typeof setTimeout> | undefined;
      const live = () => {
        beat = setTimeout(() => {
          void store
            .isMine(mine)
            .then((isMine) => (isMine ? undefined : controller.abort(new StopError("lost"))))
            // The database is away for a moment: saving asks again.
            .catch(() => undefined)
            .finally(() => {
              if (active.has(controller) && !controller.signal.aborted) {
                live();
              }
            });
        }, beatMs);
      };
      live();

      try {
        let outcome: string;

        try {
          controller.signal.throwIfAborted();
          outcome = await explain(mine, controller.signal);
        } catch (error) {
          const settled = await settle(mine, error);

          if (settled === undefined) {
            await store.release(mine, {
              reason: "retry",
              until: new Date(now() + OWN_FAILURE_WAIT_MS),
            });
            throw error;
          }

          outcome = settled;
        }

        log.info(`DevMirror worker: explanation ${mine.id}: ${outcome}.`);
      } finally {
        active.delete(controller);
        clearTimeout(beat);
      }
    },

    /** The worker stops: what is being written goes back to its place in the line. */
    stop(): void {
      stopping = true;

      for (const controller of active) {
        controller.abort(new StopError("shutdown"));
      }
    },
  };
}

export type Explainer = ReturnType<typeof createExplainer>;
