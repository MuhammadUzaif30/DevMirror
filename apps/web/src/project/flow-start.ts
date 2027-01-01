import { closedBy } from "./closed";
import {
  type Action,
  type PageChoice,
  actionsOf,
  endingsOf,
  pagesOf,
  placeId,
  siteOf,
} from "./flow-choices";
import type { Searchable } from "./flow-search";
import type { AccessLock, FlowDetail, FlowTarget } from "@devmirror/shared";
import { byImportance, isOnPurpose } from "./importance";
import { sitesOf } from "./model";
import { namesOf, plainNamesOf, readable } from "./naming";
import type { ProjectData } from "./source";

/** The start of "Request flow": everything that can be watched, in words that everybody reads. */

export interface Entry extends Action, Searchable {
  /** Its name: "Generate a thumbnail". */
  label: string;
  /** Every way to do the same on this page: a click, or Ctrl + Enter. */
  keys: string[];
  /** The readable names of the pages where it can be done. */
  pages: string[];
  /** The same in a few words. */
  page: string;
  site: string | undefined;
  /** What it is for, in somebody's words. Null: nobody wrote it. */
  about: string | null;
  isByAi: boolean;
  isNamedByAi: boolean;
  /** Traced from the code. */
  sentence: string;
}

export interface EntryGroup {
  /** Empty: what was found has an order of its own. */
  name: string;
  entries: Entry[];
}

export const EVERYWHERE = "On every page";
export const ON_PURPOSE = "What people do";
export const BY_ITSELF = "What happens by itself";

/** Every address of one page is the same page. */
function placesOf(data: ProjectData, pages: readonly PageChoice[]) {
  const own = new Map(data.overview.pages.map((page) => [page.id, page]));
  const found = new Map<string, { name: string; ids: string[] }>();
  for (const { id, isShared, name } of pages) {
    const page = own.get(id);
    const key = isShared ? "" : `${page?.appId} ${page?.place?.path ?? id} ${name}`;
    const known = found.get(key);
    if (known) known.ids.push(id);
    else {
      found.set(key, { name: isShared ? EVERYWHERE : name, ids: [id] });
    }
  }
  return [...found.values()];
}

/** An action is written as the rest of "Someone …". */
const someone = (text: string) => `Someone ${text}${/[.!?…]$/.test(text) ? "" : "."}`;

function entryOf(data: ProjectData, action: Action, page: string, component: string): Entry {
  const { flow, name: label, start, words } = action;
  const written = data.actions.find(
    (one) => one.flowId === flow.id && (one.startId === null || one.startId === start.id),
  );
  // "Someone clicks Save." comes before what it is for.
  const about = written ? [someone(written.text), written.about ?? ""].join(" ").trim() : null;
  const sentence = `${flow.sentence} ${start.sentence}`;
  const names = namesOf(data);
  // What it is called without these words: also who knows the code finds it.
  const plain = plainNamesOf(data);
  const old = [
    plain.action(flow.id, start.id),
    plain.page(placeId(start)),
    ...flow.targets.flatMap(({ routeId }) =>
      routeId === null ? [] : [plain.route(routeId), names.route(routeId)],
    ),
  ];
  const endings = flow.targets.flatMap((target) => endingsOf(data.flows, target));
  const said = (isCommon: boolean) =>
    endings
      .filter(({ problem }) => (problem !== null) === isCommon)
      .flatMap(({ ending }) => ending.messages)
      .join(" ");
  return {
    ...action,
    key: `${flow.id} ${start.id}`,
    keys: [`${flow.id} ${start.id}`],
    label,
    pages: [page],
    page,
    site: siteOf(data, start),
    about,
    isByAi: written?.writtenBy === "ai",
    isNamedByAi: names.isByAi.action(flow.id, start.id),
    sentence,
    names: old,
    texts: [
      { text: `${label} ${words} ${flow.title}`, weight: 6 },
      { text: `${page} ${readable(component)}`, weight: 3 },
      { text: `${about ?? ""} ${sentence}`, weight: 2 },
      { text: `${flow.method} ${flow.paths.join(" ")}`, weight: 2 },
      { text: said(false), weight: 2 },
      // Nearly every action has these: they say little about this one.
      { text: said(true), weight: 0.4 },
    ],
  };
}

function groupsIn(data: ProjectData, site: string | undefined): EntryGroup[] {
  const pages = pagesOf(data, site);
  const codes = new Map(
    [...data.overview.pages, ...data.overview.shared].map(({ id, name }) => [id, name]),
  );
  const own = new Map<string, Entry>();
  for (const { ids, name } of placesOf(data, pages)) {
    for (const id of ids) {
      for (const action of actionsOf(data, id)) {
        const entry = entryOf(data, action, name, codes.get(id) ?? "");
        // Two that had names of their own stay two when both names are hidden.
        const hidden = data.unnamed?.get(entry.flow.id);
        const old = hidden?.get(entry.start.id) ?? hidden?.get(null) ?? "";
        const key = JSON.stringify([entry.flow.id, entry.label, old]);
        const known = own.get(key);
        if (!known) own.set(key, entry);
        else {
          known.keys.push(entry.key);
          if (!known.pages.includes(name)) known.pages.push(name);
          // It can be found by each of its pages.
          known.texts = [...known.texts, { text: name, weight: 3 }];
          known.names = [...(known.names ?? []), ...(entry.names ?? [])];
        }
      }
    }
  }
  const entries = [...own.values()]
    .map((entry) => ({ ...entry, page: pageWords(entry.pages) }))
    .sort(byImportance);
  return [
    { name: ON_PURPOSE, entries: entries.filter(({ start }) => isOnPurpose(start)) },
    { name: BY_ITSELF, entries: entries.filter(({ start }) => !isOnPurpose(start)) },
  ].filter((group) => group.entries.length > 0);
}

/** One page by its name, many by their number. */
function pageWords(names: readonly string[]): string {
  if (names.includes(EVERYWHERE)) return EVERYWHERE;
  const [first = "", second] = names;
  if (second === undefined) return first;
  return names.length === 2
    ? `${first} and ${second}`
    : `${first} and ${names.length - 1} more pages`;
}

/** For each website: what people do there, the most important first, and what happens by itself. */
export function startOf(data: ProjectData): ReadonlyMap<string | undefined, EntryGroup[]> {
  const sites = sitesOf(data.overview).map(({ id }) => id);
  return new Map(
    (sites.length === 0 ? [undefined] : sites).map((site) => [site, groupsIn(data, site)]),
  );
}

export type LoginNeed = "needed" | "open" | "unknown";

function loginOf(lock: AccessLock | null): { need: LoginNeed; text: string } {
  switch (lock?.login) {
    case "required":
      return {
        need: "needed",
        text: lock.role ? `Needs a login as ${lock.role}` : "Needs a login",
      };
    case "not_required":
      return { need: "open", text: "No login needed" };
    default:
      return {
        need: "unknown",
        text: lock?.sentence.replace(/\.$/, "") ?? "Not known if a login is needed",
      };
  }
}

const ways = (count: number) => `${count} ${count === 1 ? "way" : "ways"}`;

function endsOf({ endings, gap }: FlowTarget): { good: string; bad: string } {
  const closed = gap && closedBy(gap);
  const good = endings.filter(({ outcome }) => outcome === "success").length;
  const bad = endings.length - good;
  return {
    good: closed
      ? `Ends at the ${closed.isHere ? closed.name : "server"}: what it answers is not known`
      : good === 0
        ? "How it succeeds is not known"
        : `${ways(good)} to succeed`,
    bad: bad === 0 ? "No failure is known" : `${ways(bad)} to fail`,
  };
}

const joined = (all: readonly string[]) => [...new Set(all)].join(", or ");

/** One route fits, and it is not certain that it is the one. */
export const isPossible = ({ targets: [target, ...others] }: FlowDetail) =>
  others.length === 0 && target?.routeId != null && target.certainty === "possible";

/** What somebody wants to know before watching it. */
export function factsOf({ flow }: Action) {
  const logins = flow.targets.map(({ lock }) => loginOf(lock));
  const ends = flow.targets.map(endsOf);
  const [first] = logins;
  return {
    login: joined(logins.map(({ text }) => text)),
    need: logins.every(({ need }) => need === first?.need) ? (first?.need ?? "unknown") : "unknown",
    good: joined(ends.map(({ good }) => good)),
    bad: joined(ends.map(({ bad }) => bad)),
    isGoodKnown: flow.targets.some(({ endings }) =>
      endings.some(({ outcome }) => outcome === "success"),
    ),
    /** The only route that fits, but the code does not say for sure that it answers. */
    isPossible: isPossible(flow),
    /** Two servers could be meant: somebody has to choose first. */
    targets: flow.targets.length,
  };
}
