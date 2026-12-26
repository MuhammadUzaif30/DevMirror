export interface PollerOptions {
  tick: () => Promise<void>;
  intervalMs: number;
  /** What does not happen while the database or Redis is unavailable. */
  problem: string;
  log: Pick<Console, "error">;
}

/** Repeats `tick`, one round at a time, whatever happens in it. */
export function createPoller({ tick, intervalMs, problem: what, log }: PollerOptions) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;
  let stopped = false;
  let lastProblem: string | undefined;

  /** One round; never rejects. A repeated problem is logged once. */
  async function runOnce(): Promise<void> {
    try {
      await tick();
      lastProblem = undefined;
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      // 42P01, 42703: the tables or columns do not exist yet, before a migration.
      const problem =
        code === "42P01" || code === "42703"
          ? "the analysis tables do not exist yet; run the migrations"
          : `PostgreSQL or Redis is unavailable (${typeof code === "string" && /^[A-Z0-9_]{1,32}$/.test(code) ? code : "no code"})`;

      if (problem !== lastProblem) {
        log.error(`DevMirror worker: ${what}: ${problem}.`);
        lastProblem = problem;
      }
    }
  }

  function schedule(): void {
    timer = setTimeout(() => {
      running = runOnce().finally(() => {
        running = undefined;

        if (!stopped) {
          schedule();
        }
      });
    }, intervalMs);
  }

  return {
    runOnce,
    start: schedule,
    /** Resolves once a round in progress has ended. */
    async stop(): Promise<void> {
      stopped = true;
      clearTimeout(timer);
      await running;
    },
  };
}
