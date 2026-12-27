import { useEffect, useMemo, useState } from "react";
import { type Found, findActions } from "./flow-search";
import { type Entry, type EntryGroup, frameOf, regroup, startOf } from "./flow-start";
import { nameSites, sitesOf } from "./model";
import type { ProjectData } from "./source";

/** Only the requests of one item of the Overview. */
export type About = { name: string; flows: ReadonlySet<string> } | null;

/** What the list shows: everything, what was found, or what comes nearest. */
export type Shown = "all" | "found" | "elsewhere" | "closest";

/** The list of all actions, what is looked for in it, and the one that is shown beside it. */
export function useStart(
  data: ProjectData,
  site: string | undefined,
  about: About,
  opened: string | undefined,
) {
  const start = useMemo(() => startOf(data), [data]);
  const all = useMemo(
    () => [...start.values()].flatMap((groups) => groups.flatMap(({ entries }) => entries)),
    [start],
  );
  const siteNames = useMemo(() => nameSites(data.overview, sitesOf(data.overview)), [data]);
  const [query, setQuery] = useState("");
  const [answer, setAnswer] = useState<Found | null>(null);
  const [selected, setSelected] = useState(opened);
  const [lastOpened, setLastOpened] = useState(opened);
  if (lastOpened !== opened) {
    setLastOpened(opened);
    // Going back finds the one that was watched.
    if (opened !== undefined) setSelected(opened);
  }

  const asked = query.trim();
  useEffect(() => {
    if (asked === "") return;
    let isAsked = true;
    const answered = (found: Found) => {
      if (!isAsked) return;
      setAnswer(found);
      setSelected(undefined);
    };
    findActions(asked, all).then(answered, () => answered({ keys: [], closest: [] }));
    return () => {
      isAsked = false;
    };
  }, [asked, all]);

  const { groups, shown } = useMemo((): { groups: EntryGroup[]; shown: Shown } => {
    // Until the answer is there, the list stays as it is.
    if (asked === "" || answer === null) {
      const own = start.get(site) ?? [];
      if (about === null) return { groups: own, shown: "all" };
      const part = own.map(({ entries, name }) => ({
        name,
        entries: entries.filter(({ flow }) => about.flows.has(flow.id)),
      }));
      return { groups: part.filter(({ entries }) => entries.length > 0), shown: "all" };
    }
    const known = new Map(all.map((entry) => [entry.key, entry]));
    // Only what exists: whoever answers cannot add an action.
    const pick = (keys: readonly string[]): Entry[] =>
      [...new Set(keys)].flatMap((key) => known.get(key) ?? []);
    const found = pick(answer.keys);
    const here = found.filter((entry) => entry.site === site);
    if (here.length > 0) return { groups: regroup(here), shown: "found" };
    if (found.length > 0) return { groups: regroup(found), shown: "elsewhere" };
    return { groups: regroup(pick(answer.closest).slice(0, 3)), shown: "closest" };
  }, [about, all, answer, asked, site, start]);

  const entries = useMemo(() => groups.flatMap((group) => group.entries), [groups]);
  // The largest one decides: the picture never changes its size while somebody looks around.
  const frame = useMemo(() => frameOf(all), [all]);

  return {
    groups,
    entries,
    shown,
    query,
    frame,
    entry: entries.find(({ key }) => key === selected) ?? entries[0],
    select: setSelected,
    siteNameOf: (entry: Entry) =>
      entry.site === site || entry.site === undefined ? undefined : siteNames.get(entry.site),
    search: (next: string) => {
      setQuery(next);
      if (next.trim() === "") {
        setAnswer(null);
        setSelected(undefined);
      }
    },
  };
}

export type StartState = ReturnType<typeof useStart>;
