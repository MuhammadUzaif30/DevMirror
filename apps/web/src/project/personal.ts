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

export const toPersonal = (items: readonly PersonalItem[]): Personal =>
  new Map(items.map((item) => [keyOf(item), item]));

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
