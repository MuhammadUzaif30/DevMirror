import { DELETE_INTERVAL_MS } from "./config.js";
import { createPoller } from "./poller.js";
import type { AnalysisStore } from "./store.js";

export interface DeleterOptions {
  store: Pick<AnalysisStore, "nextDeletion" | "deleteStep">;
  intervalMs?: number;
  log?: Pick<Console, "info" | "error">;
}

/**
 * Deletes in the background what the API only marked, and replaced results. The database holds all of
 * the progress: after a crash, the next round goes on with what is left.
 */
export function createDeleter({
  store,
  intervalMs = DELETE_INTERVAL_MS,
  log = console,
}: DeleterOptions) {
  let stopping = false;
  const poller = createPoller({
    intervalMs,
    problem: "deleted repositories are not removed",
    log,
    async tick() {
      let next = await store.nextDeletion();

      while (next && !stopping) {
        let step: Awaited<ReturnType<typeof store.deleteStep>> = true;

        while (!stopping && step === true) {
          step = await store.deleteStep(next);
        }

        if (step === "busy") {
          // Another worker deletes. The next round looks whether something is left.
          return;
        }

        if (!stopping) {
          log.info(`DevMirror worker: ${next.kind} ${next.id}: deleted.`);
          next = await store.nextDeletion();
        }
      }
    },
  });

  return {
    ...poller,
    /** Ends after the step in progress; the rest waits for the next start. */
    stop(): Promise<void> {
      stopping = true;
      return poller.stop();
    },
  };
}
