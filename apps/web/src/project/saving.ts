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

/** What was sent, and the version that it was sent for. */
interface Sent {
  version: number;
  items: Personal;
  sent: readonly PersonalItem[];
}

const isLost = (error: unknown) => !(error instanceof SourceError) || error.code === undefined;

/** Keeps what the user changes, one request after the other. */
export class Saver {
  readonly #source: Pick<ProjectSource, "loadPersonal" | "savePersonal">;
  /** What is saved, and its version. */
  #saved: SavedState;
  #now: Personal;
  #isBusy = false;
  /** On its way, without an answer yet. */
  #sending: Sent | undefined;
  /** What was sent after it, because the page went away. True: it was saved. */
  #late: { items: Personal; sent: readonly PersonalItem[]; answer: Promise<boolean> }[] = [];
  #last: Personal | undefined;
  /** Sent, but the answer was lost: it can be saved or not. */
  #unsure: Personal[] = [];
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
    const { items: sent } = fitting(this.#now);
    const items = toPersonal(sent);
    if (!before || this.#last === this.#now || samePersonal(items, before.items)) return;
    this.#last = this.#now;
    const answer = this.#source.savePersonal(before.version, sent, true, before.sent).then(
      (version) => {
        this.#keep({ items, version });
        return true;
      },
      (error: unknown) => {
        if (isLost(error)) this.#unsure.push(items);
        return false;
      },
    );
    this.#late.push({ items, sent, answer });
  }

  /** Two answers can come in any order: the later version counts. The samples have only one. */
  #keep(saved: SavedState): void {
    if (saved.version < this.#saved.version) return;
    this.#saved = saved;
  }

  /** False: what is saved is not what was sent. Then it has to be looked at again. */
  async #send(own: Personal, isLast: boolean): Promise<boolean> {
    if (this.#unsure.length > 0) {
      await this.#load();
      return false;
    }
    const { items: sent, left } = fitting(own);
    const items = toPersonal(sent);
    if (!samePersonal(items, this.#saved.items)) {
      const { version: base } = this.#saved;
      this.#sending = { items, sent, version: base };
      this.#last = undefined;
      const failure = await this.#source.savePersonal(base, sent, isLast).then(
        (version) => {
          this.#keep({ items, version });
          return undefined;
        },
        (error: unknown) => ({ error }),
      );
      // The page was only hidden: what it sent then comes first. Nothing overtakes it.
      const isKept = await this.#settle(failure === undefined ? base + 1 : undefined);
      if (failure && !isKept) {
        const { error } = failure;
        if (isLost(error)) this.#unsure.push(items);
        if (!(error instanceof SourceError) || error.code !== "PERSONALIZATION_CHANGED")
          throw error;
        await this.#load();
        return false;
      }
      if (isKept || this.#unsure.length > 0) return false;
    }
    this.#listener?.onTrouble(left > 0 ? "full" : null);
    return true;
  }

  /** Waits for what was sent when the page went away. True: one of them was saved. */
  async #settle(version: number | undefined): Promise<boolean> {
    let isKept = false;
    for (let late = this.#late.shift(); late; late = this.#late.shift()) {
      // Hidden once more: this one is what the next last save comes after.
      this.#sending = version === undefined ? undefined : { ...late, version };
      isKept = (await late.answer) || isKept;
    }
    this.#sending = undefined;
    return isKept;
  }

  /** What is saved now. If somebody else did it, `#now` has both afterwards. */
  async #load(): Promise<void> {
    const { items, version } = await this.#source.loadPersonal();
    const base = this.#saved.items;
    const theirs = toPersonal(items);
    const isOwn = [base, ...this.#unsure].some((one) => samePersonal(one, theirs));
    this.#saved = { items: theirs, version };
    this.#unsure = [];
    if (isOwn) return;
    const repeat = (mine: Personal) => repeatOn(theirs, base, mine);
    this.#now = repeat(this.#now);
    this.#listener?.onMerge(repeat);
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
