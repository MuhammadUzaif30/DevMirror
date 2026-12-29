import type { CSSProperties } from "react";
import type { CodeRole, PersonalColor, PersonalItem } from "@devmirror/shared";
import { LAND_TEXT, type Item, type LandKey } from "./model";

/** What a user changed, by role and path: the API finds it the same way. */
export type Personal = ReadonlyMap<string, PersonalItem>;
export type Change = Partial<Omit<PersonalItem, "path" | "role">>;
interface Who {
  path: string;
  role: CodeRole;
}

const keyOf = ({ path, role }: Who) => `${role}\0${path}`;

/** A territory is the empty path of its role. */
export const landWho = (land: LandKey): Who => ({ path: "", role: LAND_TEXT[land].role });
export const itemWho = ({ personal }: Item): Who => personal;

const isPlain = ({ position, size, color, hidden, note }: PersonalItem) =>
  position === null && size === null && color === null && !hidden && note === "";

/** Exactly the fields of the contract: `missing` belongs to one answer only. */
export const toPersonal = (items: readonly PersonalItem[]): Personal =>
  new Map(
    items.map(({ path, role, position, size, color, hidden, note }) => [
      keyOf({ path, role }),
      { path, role, position, size, color, hidden, note },
    ]),
  );

export const personalOf = (personal: Personal, who: Who): PersonalItem | undefined =>
  personal.get(keyOf(who));

export function change(personal: Personal, who: Who, what: Change): Personal {
  const next = new Map(personal);
  const item: PersonalItem = {
    position: null,
    size: null,
    color: null,
    hidden: false,
    note: "",
    ...personalOf(personal, who),
    ...what,
    path: who.path,
    role: who.role,
  };
  if (isPlain(item)) next.delete(keyOf(who));
  else next.set(keyOf(who), item);
  return next;
}

const FIELDS = ["position", "size", "color", "hidden", "note"] as const;
const isSame = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export const samePersonal = (a: Personal, b: Personal) =>
  a === b ||
  (a.size === b.size &&
    [...a].every(([key, item]) => {
      const other = b.get(key);
      return other !== undefined && FIELDS.every((field) => isSame(item[field], other[field]));
    }));

/** What was changed from `base` to `mine`, repeated on what somebody else has saved. */
export function repeatOn(theirs: Personal, base: Personal, mine: Personal): Personal {
  let result = theirs;
  for (const key of new Set([...base.keys(), ...mine.keys()])) {
    const who = mine.get(key) ?? base.get(key);
    if (!who) continue;
    const plain = { position: null, size: null, color: null, hidden: false, note: "" };
    const before = base.get(key) ?? plain;
    const after = mine.get(key) ?? plain;
    const what = Object.fromEntries(
      FIELDS.flatMap((field) =>
        isSame(before[field], after[field]) ? [] : [[field, after[field]]],
      ),
    ) as Change;
    if (Object.keys(what).length > 0) result = change(result, who, what);
  }
  return result;
}

/** Of the contract. The text that is sent has a few characters more than the items. */
const MAX_ITEMS = 1_000;
const MAX_BYTES = 990_000;
const MAX_PATH_BYTES = 1_024;
const MAX_NOTE_LENGTH = 2_000;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]|\p{Cs}/u;
// eslint-disable-next-line no-control-regex
const NOTE_CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]|\p{Cs}/gu;

const bytes = (text: string) => new TextEncoder().encode(text).length;
const between = (least: number, value: number, most: number) =>
  Math.round(Math.min(most, Math.max(least, value)) * 100) / 100;

/** What the API accepts. One thing too much, and it would refuse all of it. */
export function fitting(personal: Personal): { items: PersonalItem[]; left: number } {
  const items: PersonalItem[] = [];
  let size = 0;
  for (const { note, position, size: own, ...item } of personal.values()) {
    const fit: PersonalItem = {
      ...item,
      position: position && {
        x: between(-1_000_000, position.x, 1_000_000),
        y: between(-1_000_000, position.y, 1_000_000),
      },
      size: own && {
        width: between(1, own.width, 10_000),
        height: between(1, own.height, 10_000),
      },
      note: note
        .replace(NOTE_CONTROL, "")
        .slice(0, MAX_NOTE_LENGTH)
        .replace(/\p{Cs}/gu, ""),
    };
    const more = bytes(JSON.stringify(fit)) + 1;
    const isTooMuch = items.length === MAX_ITEMS || size + more > MAX_BYTES;
    if (isTooMuch || CONTROL.test(item.path) || bytes(item.path) > MAX_PATH_BYTES) continue;
    size += more;
    items.push(fit);
  }
  return { items, left: personal.size - items.length };
}

/** Red and orange are not offered: on this map they mean something. */
export const COLORS = ["blue", "purple", "pink", "yellow", "green", "gray"] as const;
export type OwnColor = (typeof COLORS)[number];

/** Checks start with a color that nobody else has. Only the others can be chosen and saved. */
export type LandColor = OwnColor | "cyan";

/** On black, as bright as each other. The drawing uses them, too. */
export const HEX: Record<LandColor, string> = {
  blue: "#7aa5ff",
  purple: "#b794ff",
  pink: "#f58ae0",
  yellow: "#f7d36b",
  green: "#56d6a2",
  gray: "#a9adb8",
  cyan: "#5fd0e6",
};

export const tint = (color: LandColor) => ({ "--own": HEX[color] }) as CSSProperties;

export const STARTING: Record<LandKey, LandColor> = {
  pages: "blue",
  api: "purple",
  server: "gray",
  checks: "cyan",
  controllers: "pink",
  services: "green",
  models: "yellow",
  shared: "gray",
};

const own = (color: PersonalColor | null | undefined): OwnColor | undefined =>
  color === "red" ? "pink" : color === "orange" ? "yellow" : (color ?? undefined);

export const landColor = (personal: Personal, land: LandKey): LandColor =>
  own(personalOf(personal, landWho(land))?.color) ?? STARTING[land];

export const itemColor = (personal: Personal, item: Item): LandColor =>
  own(personalOf(personal, itemWho(item))?.color) ?? landColor(personal, item.land);

/* ------------------------------------------------------------- Undo and redo */

export interface History {
  past: readonly Personal[];
  now: Personal;
  future: readonly Personal[];
}

const MAX_STEPS = 100;

export const startHistory = (now: Personal): History => ({ past: [], now, future: [] });

export const record = ({ past, now }: History, next: Personal): History => ({
  past: [...past, now].slice(-MAX_STEPS),
  now: next,
  future: [],
});

export function undo(history: History): History {
  const before = history.past.at(-1);
  return before === undefined
    ? history
    : { past: history.past.slice(0, -1), now: before, future: [history.now, ...history.future] };
}

export function redo(history: History): History {
  const [after, ...future] = history.future;
  return after === undefined
    ? history
    : { past: [...history.past, history.now], now: after, future };
}

export const mapHistory = (
  { past, now, future }: History,
  what: (state: Personal) => Personal,
): History => ({ past: past.map(what), now: what(now), future: future.map(what) });
