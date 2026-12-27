import {
  type Action,
  type PageChoice,
  actionsOf,
  byTrigger,
  endingsOf,
  pagesOf,
  siteOf,
  usualEnding,
} from "./flow-choices";
import type { Searchable } from "./flow-search";
import type { AccessLock, FlowTarget } from "./flows";
import { SIMPLE, layoutOf } from "./flow-layout";
import { type Way, journeyOf } from "./journey";
import { readable, sitesOf } from "./model";
import type { ProjectData } from "./source";

/** The start of "Request flow": everything that can be watched, in words that everybody reads. */

export interface Entry extends Action, Searchable {
  /** The readable name of its page. */
  page: string;
  site: string | undefined;
  about: string;
  isByAi: boolean;
}

export interface EntryGroup {
  name: string;
  entries: Entry[];
}

export const EVERYWHERE = "On every page";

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
      const written = data.pages.find(({ pageId }) => pageId === id)?.name;
      found.set(key, { name: isShared ? EVERYWHERE : (written ?? readable(name)), ids: [id] });
    }
  }
  return [...found.values()];
}

function entryOf(data: ProjectData, action: Action, page: string, component: string): Entry {
  const { flow, start, words } = action;
  const written = data.actions.find(
    (one) => one.flowId === flow.id && (one.startId === null || one.startId === start.id),
  );
  const about = written?.about ?? `${flow.sentence} ${start.sentence}`;
  const endings = flow.targets.flatMap((target) => endingsOf(data.flows, target));
  const said = (isCommon: boolean) =>
    endings
      .filter(({ problem }) => (problem !== null) === isCommon)
      .flatMap(({ ending }) => ending.messages)
      .join(" ");
  return {
    ...action,
    key: `${flow.id} ${start.id}`,
    page,
    site: siteOf(data, start),
    about,
    isByAi: written?.about != null && written.writtenBy === "ai",
    texts: [
      { text: `${words} ${flow.title}`, weight: 6 },
      { text: `${page} ${readable(component)}`, weight: 3 },
      { text: `${about} ${flow.sentence}`, weight: 2 },
      { text: `${flow.method} ${flow.paths.join(" ")}`, weight: 2 },
      { text: said(false), weight: 2 },
      // Nearly every action has these: they say little about this one.
      { text: said(true), weight: 0.4 },
    ],
  };
}

function groupsIn(data: ProjectData, site: string | undefined): EntryGroup[] {
  const pages = pagesOf(data, site);
  const names = new Map(pages.map(({ id, name }) => [id, name]));
  return placesOf(data, pages).map(({ ids, name }) => {
    const seen = new Set<string>();
    const entries = ids
      .flatMap((id) =>
        actionsOf(data, id).map((action) => entryOf(data, action, name, names.get(id) ?? "")),
      )
      .filter(({ flow, words }) => {
        const own = `${flow.id} ${words}`;
        return !seen.has(own) && seen.add(own);
      })
      // What changes something comes before what only looks something up.
      .sort(
        (a, b) =>
          byTrigger(a.start) - byTrigger(b.start) ||
          Number(a.flow.method === "GET") - Number(b.flow.method === "GET"),
      );
    return { name, entries };
  });
}

/** For each website: its pages in their order, and at the end what is on all of them. */
export function startOf(data: ProjectData): ReadonlyMap<string | undefined, EntryGroup[]> {
  const sites = sitesOf(data.overview).map(({ id }) => id);
  return new Map(
    (sites.length === 0 ? [undefined] : sites).map((site) => [site, groupsIn(data, site)]),
  );
}

/** The same actions in another order: the group of the best one comes first. */
export function regroup(entries: readonly Entry[]): EntryGroup[] {
  const groups = new Map<string, Entry[]>();
  for (const entry of entries) {
    const own = groups.get(entry.page);
    if (own) own.push(entry);
    else groups.set(entry.page, [entry]);
  }
  return [...groups].map(([name, list]) => ({ name, entries: list }));
}

/** The way that the small picture shows: how it usually ends. */
export const usualWay = ({ flow, start }: Action): Way => {
  const target = flow.targets[0] as FlowTarget;
  return { flow, start, target, ending: usualEnding(target) };
};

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
      return { need: "unknown", text: lock?.sentence ?? "Not known if a login is needed" };
  }
}

const ways = (count: number) => `${count} ${count === 1 ? "way" : "ways"}`;

function endsOf({ endings }: FlowTarget): { good: string; bad: string } {
  const good = endings.filter(({ outcome }) => outcome === "success").length;
  const bad = endings.length - good;
  return {
    good: good === 0 ? "How it succeeds is not known" : `${ways(good)} to succeed`,
    bad: bad === 0 ? "No failure is known" : `${ways(bad)} to fail`,
  };
}

const joined = (all: readonly string[]) => [...new Set(all)].join(", or ");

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
    /** Two servers could be meant: somebody has to choose first. */
    targets: flow.targets.length,
  };
}

/** Room for the largest of their pictures. */
export function frameOf(actions: readonly Action[]): { width: number; rows: number } {
  const all = actions.map((action) => layoutOf(journeyOf(usualWay(action), "simple"), SIMPLE));
  return {
    width: Math.max(1, ...all.map(({ width }) => width)),
    rows: Math.max(1, ...all.map(({ rows }) => rows)),
  };
}
