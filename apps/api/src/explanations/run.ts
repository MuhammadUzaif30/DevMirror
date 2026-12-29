import type { ExplanationTexts } from "@devmirror/shared";
import { ANSWER_SCHEMA, checkAnswer } from "./answer.js";
import { CodeError, type CodeReader } from "./code-reader.js";
import type { AnalyzedProject, FactReader } from "./facts.js";
import type { Instructions } from "./instructions.js";
import { AiLimitError } from "./limits.js";
import { halvesOf, type Plan, type PlannedGroup, planOf, type Written } from "./plan.js";
import { AiError, type AiProvider } from "./provider.js";
import { askedItems, questionOf } from "./question.js";
import { type AnsweredGroup, type ClaimedExplanation, type ExplanationStore } from "./store.js";

/** Name of the job on the queue `ai`. It carries nothing: the database knows whose turn it is. */
export const EXPLAIN_JOB_NAME = "explain";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Pauses after the first, second, … failure in a row, whatever was asked. */
export const PAUSES_MS = [1 * MINUTE, 2 * MINUTE, 4 * MINUTE, 8 * MINUTE, 15 * MINUTE] as const;
/**
 * So often a question may stay without a usable answer: the AI was busy, or its answer was
 * bad. Then it is asked in two halves. A half without an answer is left out in the end. The
 * database counts, so a restart or a new day starts nothing over again.
 */
export const GROUP_TRIES = 3;
/** So often in a row the AI may be busy for one group before the next one gets its turn. */
export const BUSY_IN_A_ROW = 2;
/** So often GitHub may not answer before others get their turn. */
const CODE_TRIES = 6;
/** Then it goes on with a project that was refused, or whose code GitHub did not give. */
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

/** It used the requests of one day, so others get their turn first. */
class TurnOverError extends Error {}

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
    | "claimNext"
    | "isMine"
    | "countRequest"
    | "countFailure"
    | "setGroups"
    | "saveGroup"
    | "release"
    | "finish"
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

/** What was not usable. Each one counts as a failure of its group. */
type Failure = "BUSY" | "NO_ANSWER" | "BAD_ANSWER" | "MISSING_ITEMS";

interface Part {
  group: PlannedGroup;
  isHalf: boolean;
  busyInARow: number;
}

/**
 * What is still to ask, after everything that happened before. `left`: parts that are given
 * up. What failed already comes last, so it never stands in the way of the rest.
 */
function openParts({ groups }: Plan, { saved, failures }: ClaimedExplanation) {
  const failed = ({ asked }: PlannedGroup) => failures[asked] ?? 0;
  const parts: Part[] = [];
  let left = 0;

  for (const group of groups) {
    if (saved.includes(group.asked)) {
      continue;
    }

    if (failed(group) < GROUP_TRIES) {
      parts.push({ group, isHalf: false, busyInARow: 0 });
      continue;
    }

    const halves = halvesOf(group);
    left += halves ? 0 : 1;

    for (const half of halves ?? []) {
      if (saved.includes(half.asked)) {
        continue;
      }

      if (failed(half) < GROUP_TRIES) {
        parts.push({ group: half, isHalf: true, busyInARow: 0 });
      } else {
        left += 1;
      }
    }
  }

  const isLate = ({ group, isHalf }: Part) => isHalf || failed(group) >= BUSY_IN_A_ROW;
  return { left, parts: parts.sort((a, b) => Number(isLate(a)) - Number(isLate(b))) };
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
   * Asks once about one group. Without an answer, what is wrong: WITHOUT_ANSWER if asking
   * again cannot help, REFUSED, or a failure.
   */
  async function answerFor(
    mine: ClaimedExplanation,
    project: AnalyzedProject,
    group: PlannedGroup,
    isLastTry: boolean,
    signal: AbortSignal,
  ): Promise<AnsweredGroup | "WITHOUT_ANSWER" | "REFUSED" | Failure> {
    for (;;) {
      if (mine.requestsLeft < 1) {
        throw new TurnOverError();
      }

      // Read again for every try: the repository may not be public any more.
      const files = await codeFor(mine, project, group, signal);
      const items = askedItems(group, files);
      const input = questionOf(group, files);

      // Without the code, the AI could only guess.
      if (input === undefined || (group.files.length > 0 && files.size === 0)) {
        return "WITHOUT_ANSWER";
      }

      if (!(await store.countRequest(mine))) {
        throw new StopError("lost");
      }

      mine.requestsLeft -= 1;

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
        if (error instanceof AiLimitError) {
          // Nothing was sent.
          mine.requestsLeft += 1;
          await store.countRequest(mine, -1);
        }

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
          case "TOO_LARGE":
            return "WITHOUT_ANSWER";
          case "REFUSED":
            refused.add(mine.id);

            if (refused.size > 1) {
              refused.clear();
              throw new RefusedError();
            }

            return error.code;
          case "BUSY":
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
    const { parts, left: givenUp } = openParts(plan, mine);
    const asked = parts.length;
    let left = givenUp;
    let total = mine.saved.length + asked + left;
    const setTotal = async () => {
      if (!(await store.setGroups(mine, Math.max(total, 1)))) {
        throw new StopError("lost");
      }
    };
    await setTotal();
    let refusals = 0;
    let isRefused = false;

    for (let part = parts.shift(); part; part = parts.shift()) {
      const { group, isHalf } = part;
      const isLastTry =
        (isHalf || group.items.length < 2) && (mine.failures[group.asked] ?? 0) + 1 >= GROUP_TRIES;
      const result = await answerFor(mine, project, group, isLastTry, signal);

      if (typeof result === "object") {
        if (!(await store.saveGroup(mine, result))) {
          throw new StopError("lost");
        }

        refusals = 0;
        continue;
      }

      if (result === "WITHOUT_ANSWER") {
        left += 1;
        continue;
      }

      if (result === "REFUSED") {
        isRefused = true;
        refusals += 1;

        // It may be about this project, so the next one gets its turn.
        if (refusals > 1) {
          break;
        }

        continue;
      }

      const failures = await store.countFailure(mine, group.asked);

      if (failures === undefined) {
        throw new StopError("lost");
      }

      mine.failures = { ...mine.failures, [group.asked]: failures };
      part.busyInARow = result === "BUSY" ? part.busyInARow + 1 : 0;

      if (failures >= GROUP_TRIES) {
        const halves = isHalf ? undefined : halvesOf(group);

        if (halves) {
          parts.push(...halves.map((half) => ({ group: half, isHalf: true, busyInARow: 0 })));
          total += 1;
          await setTotal();
        } else {
          left += 1;
        }
      } else if (result === "BUSY" && part.busyInARow < BUSY_IN_A_ROW) {
        parts.unshift(part);
      } else {
        parts.push({ ...part, busyInARow: 0 });
      }

      if (parts.length > 0) {
        await pause(mine.id, result, signal);
      }
    }

    if (isRefused) {
      await store.release(mine, { reason: "retry", until: new Date(now() + LEFT_OVER_WAIT_MS) });
      return "the AI refused a question";
    }

    // With parts that are missing it ends as partial.
    await store.finish(mine, { isCut: plan.isCut, ...(left > 0 && { errorCode: "NO_ANSWER" }) });
    return (
      `finished (${asked} parts to ask, ${left} without an answer` +
      `${plan.isCut ? ", the project is larger" : ""})`
    );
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

    if (error instanceof TurnOverError) {
      await store.release(mine);
      return "had the requests of one day, others first";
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
