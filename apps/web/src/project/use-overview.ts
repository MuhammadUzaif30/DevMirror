import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type Damage, damageFrom, damageOf } from "./breaking";
import { type Item, type LandKey, type ProjectMap, LANDS, buildMap, focusOn } from "./model";
import {
  type Change,
  type Personal,
  change,
  itemWho,
  landWho,
  personalOf,
  record,
  redo,
  startHistory,
  undo,
} from "./personal";
import type { ProjectData, ProjectSource } from "./source";

type Who = ReturnType<typeof itemWho>;

const seenKey = (id: string) => `devmirror:loose-ends-seen:${id}`;

/** The browser may refuse to keep anything. Then the message comes again. */
function wasSeen(id: string): boolean {
  try {
    return localStorage.getItem(seenKey(id)) !== null;
  } catch {
    return false;
  }
}

function keepSeen(id: string): void {
  try {
    localStorage.setItem(seenKey(id), "1");
  } catch {
    // See above.
  }
}

/** What is open, selected, broken and changed: the same for the map and for the list. */
export function useOverview(source: ProjectSource, data: ProjectData, saved: Personal) {
  const [site, setSite] = useState<string | undefined>(undefined);
  const [history, setHistory] = useState(() => startHistory(saved));
  const [open, setOpen] = useState<LandKey | undefined>(undefined);
  const [selected, setSelected] = useState<string | undefined>(undefined);
  const [damage, setDamage] = useState<Damage | undefined>(undefined);
  const [breakFailed, setBreakFailed] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [isNew, setIsNew] = useState(() => !wasSeen(data.overview.analysisId));
  const asked = useRef(0);
  const kept = useRef(saved);
  const personal = history.now;
  const map = useMemo(() => buildMap(data, site), [data, site]);

  /** Without what the user has hidden. */
  const { visible, hiddenLands, hiddenItems } = useMemo(() => {
    const lands = LANDS.filter((land) => personalOf(personal, landWho(land))?.hidden);
    const hidden = [...map.items.values()].filter(
      (item) => personalOf(personal, itemWho(item))?.hidden,
    );
    const gone = new Set(hidden.map(({ key }) => key));
    const items = new Map(
      [...map.items].filter(([key, { land }]) => !gone.has(key) && !lands.includes(land)),
    );
    const shown: ProjectMap = {
      ...map,
      items,
      byLand: new Map(
        [...map.byLand].map(([land, list]) => [land, list.filter(({ key }) => items.has(key))]),
      ),
      links: map.links.filter(({ from, to }) => items.has(from) && items.has(to)),
    };
    return { visible: shown, hiddenLands: lands, hiddenItems: hidden };
  }, [map, personal]);

  // Hidden, or of the other website: then nothing is selected.
  const current = visible.items.has(selected ?? "") ? selected : undefined;
  const focus = useMemo(
    () => (current === undefined ? undefined : focusOn(visible, current)),
    [visible, current],
  );

  // What the user changed is kept, whichever way it was changed.
  useEffect(() => {
    if (personal === kept.current) return;
    kept.current = personal;
    source.savePersonal([...personal.values()]).then(
      () => setSaveFailed(false),
      () => setSaveFailed(true),
    );
  }, [personal, source]);

  const select = useCallback((item: Item | undefined) => {
    setSelected(item?.key);
    if (item) setOpen(item.land);
  }, []);

  const heal = useCallback(() => {
    asked.current += 1;
    setDamage(undefined);
    setBreakFailed(false);
  }, []);

  const toggle = useCallback(
    (land: LandKey) => {
      setOpen(open === land ? undefined : land);
      if (open === land && map.items.get(selected ?? "")?.land === land) setSelected(undefined);
    },
    [map, open, selected],
  );

  const breakIt = useCallback(
    async (item: Item, symbol: string | null) => {
      const own = (asked.current += 1);
      setBreakFailed(false);
      try {
        const answer = item.fileId === null ? null : await source.changeCheck(item.fileId, symbol);
        // Something else was asked for in the meantime.
        if (own !== asked.current) return;
        setDamage(answer ? damageOf(map, item, answer) : damageFrom(map, item, symbol));
      } catch {
        if (own === asked.current) setBreakFailed(true);
      }
    },
    [map, source],
  );

  const edit = useCallback((who: Who, what: Change) => {
    setHistory((before) => record(before, change(before.now, who, what)));
  }, []);

  const chooseSite = useCallback(
    (id: string) => {
      heal();
      setSelected(undefined);
      setSite(id);
    },
    [heal],
  );

  const seen = useCallback(() => {
    keepSeen(data.overview.analysisId);
    setIsNew(false);
  }, [data]);

  return {
    source,
    data,
    map,
    visible,
    personal,
    open,
    selected: current,
    focus,
    damage,
    breakFailed,
    saveFailed,
    hiddenLands,
    hiddenItems,
    hiddenCount: hiddenLands.length + hiddenItems.length,
    looseEndsAreNew: isNew && data.looseEnds.length > 0,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
    canReset: personal.size > 0,
    select,
    toggle,
    close: useCallback(() => setOpen(undefined), []),
    breakIt,
    heal,
    edit,
    chooseSite,
    seen,
    undo: useCallback(() => setHistory(undo), []),
    redo: useCallback(() => setHistory(redo), []),
    reset: useCallback(() => setHistory((before) => record(before, new Map())), []),
  };
}

export type OverviewState = ReturnType<typeof useOverview>;
