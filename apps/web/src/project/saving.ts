import { useEffect, useState } from "react";
import type { PersonalItem } from "@devmirror/shared";
import { type Personal, fitting, repeatOn, samePersonal, toPersonal } from "./personal";
import { type ProjectSource, SourceError } from "./source";

/** A moment after the last change. */
export const SAVE_AFTER_MS = 800;
/** Somebody who saves all the time would keep this going forever. */
const MAX_ATTEMPTS = 4;

/** `full`: more than the API keeps. `gone`: the project was deleted in the meantime. */
export type SaveTrouble = "failed" | "gone" | "full";

export interface SavedState {
  items: Personal;
  version: number;
}

interface Listener {
  /** Somebody else saved, too: `repeat` puts a state of this page on top of theirs. */
  onMerge: (repeat: (own: Personal) => Personal) => void;
  onTrouble: (trouble: SaveTrouble | null) => void;
}

/** Keeps what the user changes, one request after the other. */
export class Saver {
  readonly #source: Pick<ProjectSource, "loadPersonal" | "savePersonal">;
  /** What is saved, and its version. */
  #saved: SavedState;
  #now: Personal;
  #isBusy = false;
  /** On its way, without an answer yet. */
  #sending: (SavedState & { sent: readonly PersonalItem[] }) | undefined;
  /** What was sent after it, because the page went away. */
  #last: Personal | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #listener: Listener | undefined;

  constructor(source: Pick<ProjectSource, "loadPersonal" | "savePersonal">, saved: SavedState) {
    this.#source = source;
    this.#saved = saved;
    this.#now = saved.items;
  }

  listen(listener: Listener | undefined): void {
    this.#listener = listener;
  }

  change(now: Personal): void {
    if (now === this.#now) return;
    this.#now = now;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.save(), SAVE_AFTER_MS);
  }

  /** Now, not in a moment. */
  async save(isLast = false): Promise<void> {
    clearTimeout(this.#timer);
    if (this.#isBusy) {
      // What has changed since then follows on its own, if the page is still there.
      if (isLast) this.#sendLast();
      return;
    }
    this.#isBusy = true;
    try {
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
        const sent = this.#now;
        if (await this.#send(sent, isLast)) {
          if (sent === this.#now) return;
          attempt = -1;
        }
      }
      this.#listener?.onTrouble("failed");
    } catch (error) {
      const isGone = error instanceof SourceError && error.code === "NOT_FOUND";
      this.#listener?.onTrouble(isGone ? "gone" : "failed");
    } finally {
      this.#isBusy = false;
    }
  }

  /**
   * The page goes away before the answer to its last save is there. The API is told what that
   * save sent, so it can tell it from the change of another tab.
   */
  #sendLast(): void {
    const before = this.#sending;
    const { items } = fitting(this.#now);
    const wanted = toPersonal(items);
    if (!before || this.#last === this.#now || samePersonal(wanted, before.items)) return;
    this.#last = this.#now;
    this.#source.savePersonal(before.version, items, true, before.sent).then(
      (version) => this.#keep({ items: wanted, version }),
      // If the page is still there, the change follows as always.
      () => undefined,
    );
  }

  /** Two answers can come in any order: the later version counts. The samples have only one. */
  #keep(saved: SavedState): void {
    if (saved.version >= this.#saved.version) this.#saved = saved;
  }

  /** False: somebody else was faster. Then `#now` has both, and has to be sent again. */
  async #send(own: Personal, isLast: boolean): Promise<boolean> {
    const { items, left } = fitting(own);
    const wanted = toPersonal(items);
    if (!samePersonal(wanted, this.#saved.items)) {
      try {
        const { version: base } = this.#saved;
        this.#sending = { items: wanted, sent: items, version: base };
        const version = await this.#source
          .savePersonal(base, items, isLast)
          .finally(() => (this.#sending = undefined));
        this.#keep({ items: wanted, version });
      } catch (error) {
        if (!(error instanceof SourceError) || error.code !== "PERSONALIZATION_CHANGED")
          throw error;
        const latest = await this.#source.loadPersonal();
        const base = this.#saved.items;
        const theirs = toPersonal(latest.items);
        const repeat = (mine: Personal) => repeatOn(theirs, base, mine);
        this.#saved = { items: theirs, version: latest.version };
        this.#now = repeat(this.#now);
        this.#listener?.onMerge(repeat);
        return false;
      }
    }
    this.#listener?.onTrouble(left > 0 ? "full" : null);
    return true;
  }
}

/** Saves a moment after the last change, and at the latest when the page goes away. */
export function useSaving(
  source: ProjectSource,
  saved: SavedState,
  personal: Personal,
  onMerge: Listener["onMerge"],
) {
  const [saver] = useState(() => new Saver(source, saved));
  const [trouble, setTrouble] = useState<SaveTrouble | null>(null);

  useEffect(() => saver.change(personal), [saver, personal]);

  useEffect(() => {
    saver.listen({ onMerge, onTrouble: setTrouble });
    return () => saver.listen(undefined);
  }, [saver, onMerge]);

  useEffect(() => {
    const onLeave = () => void saver.save(true);
    const onHidden = () => {
      if (document.visibilityState === "hidden") onLeave();
    };
    const onOnline = () => void saver.save();
    window.addEventListener("pagehide", onLeave);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      window.removeEventListener("pagehide", onLeave);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onHidden);
      onLeave();
    };
  }, [saver]);

  return { trouble, saveAgain: () => void saver.save() };
}
