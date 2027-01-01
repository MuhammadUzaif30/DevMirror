import type { AccessLock } from "@devmirror/shared";
import type { Item } from "./model";

/** In two or three words, for a row. Null: nothing to say. */
export function lockWords(lock: AccessLock | null): string | null {
  if (!lock) return null;
  if (lock.role !== null) return `Only ${lock.role}`;
  switch (lock.login) {
    case "required":
      return "Login needed";
    case "partly":
      return "Login for some parts";
    case "unknown":
      // With a place the check is known, and it does not stop everybody.
      return lock.place ? "Login not always needed" : "Login unknown";
    case "not_required":
      return null;
  }
}

/** Only what is worth a line: that a shape is in no request. How many others it has says nothing. */
export const aloneWords = ({ name, threads }: Item) =>
  threads.size === 0 ? `${name} takes part in no request that was found.` : "";
