import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMedia } from "../map/media";
import { type Damage, damageFrom, damageOf } from "./breaking";
import {
  type Item,
  type LandKey,
  type ProjectMap,
  LANDS,
  buildMap,
  focusOn,
  followPaths,
} from "./model";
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
import { WAVE_MS } from "./stage";
import { tourOf } from "./tour";

type Who = ReturnType<typeof itemWho>;

const looseEndsKey = (id: string) => `devmirror:loose-ends-seen:${id}`;
/** Not for each project: who can read one map can read all of them. */
const GUIDE_KEY = "devmirror:overview-guide-seen";

/** The browser may refuse to keep anything. Then the message comes again. */
function wasSeen(key: string): boolean {
  try {
    return localStorage.getItem(key) !== null;
  } catch {
    return false;
  }
}

function keepSeen(key: string): void {
  try {
    localStorage.setItem(key, "1");
  } catch {
    // See above.
  }
}

/** Where the Overview leads to, if there are other tabs. */
export interface Links {
  /** The website at the start. */
  site?: string | undefined;
  onFlows?: (item: Item) => void;
  onFlow?: (flow: string) => void;
}

/** What is open, selected, broken and changed: the same for the map and for the list. */
export function useOverview(
  source: ProjectSource,
  data: ProjectData,
  saved: Personal,
  links: Links = {},
) {
  const [site, setSite] = useState(links.site);
  const [history, setHistory] = useState(() => startHistory(saved));
  const [open, setOpen] = useState<LandKey | undefined>(undefined);
  const [selected, setSelected] = useState<string | undefined>(undefined);
  const [broken, setBroken] = useState<Damage | undefined>(undefined);
  /** The one whose wave has arrived everywhere. */
  const [settled, setSettled] = useState<Damage | undefined>(undefined);
  /** The shapes of the line that is pointed at. */
  const [pointed, setPointed] = useState<ReadonlySet<string> | undefined>(undefined);
  const isStill = useMedia("(prefers-reduced-motion: reduce)");
  const [breakFailed, setBreakFailed] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [tourAt, setTourAt] = useState<number | undefined>(undefined);
  /** Counts how often the map was put back: then it is shown from the start, too. */
  const [resets, setResets] = useState(0);
  const [isNew, setIsNew] = useState(() => !wasSeen(looseEndsKey(data.overview.analysisId)));
  const [isGuideOpen, setIsGuideOpen] = useState(() => !wasSeen(GUIDE_KEY));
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
      links: followPaths(
        map.links.filter(({ from, to }) => items.has(from) && items.has(to)),
        map.paths,
        (key) => items.has(key),
      ),
    };
    return { visible: shown, hiddenLands: lands, hiddenItems: hidden };
  }, [map, personal]);

  const tour = useMemo(() => tourOf(data, visible), [data, visible]);
  const stop = tourAt === undefined ? undefined : tour.stops[tourAt];

  // Hidden, or of the other website: then nothing is selected.
  const current = visible.items.has(selected ?? "") ? selected : undefined;
  const focus = useMemo(
    () => (current === undefined ? undefined : focusOn(visible, current)),
    [visible, current],
  );

  // What is hidden cannot be broken.
  const damage = broken && visible.items.has(broken.key) ? broken : undefined;
  useEffect(() => {
    if (!damage) return;
    const steps = Math.max(0, ...damage.items.values()) + 1;
    const timer = setTimeout(() => setSettled(damage), isStill ? 0 : steps * WAVE_MS + 150);
    return () => clearTimeout(timer);
  }, [damage, isStill]);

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
    setTourAt(undefined);
    setSelected(item?.key);
    if (item) setOpen(item.land);
  }, []);

  const heal = useCallback(() => {
    asked.current += 1;
    setBroken(undefined);
    setPointed(undefined);
    setBreakFailed(false);
  }, []);

  const toggle = useCallback(
    (land: LandKey) => {
      setTourAt(undefined);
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
        setPointed(undefined);
        setBroken(answer ? damageOf(map, item, answer) : damageFrom(map, item, symbol));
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
      setTourAt(undefined);
      setSelected(undefined);
      setSite(id);
    },
    [heal],
  );

  const goToStop = useCallback(
    (at: number) => {
      heal();
      setSelected(undefined);
      setOpen(undefined);
      setTourAt(at);
    },
    [heal],
  );

  const seen = useCallback(() => {
    keepSeen(looseEndsKey(data.overview.analysisId));
    setIsNew(false);
  }, [data]);

  const closeGuide = useCallback(() => {
    keepSeen(GUIDE_KEY);
    setIsGuideOpen(false);
  }, []);

  return {
    source,
    data,
    onFlows: links.onFlows,
    onFlow: links.onFlow,
    map,
    visible,
    personal,
    open,
    selected: current,
    focus,
    damage,
    /** The wave is over: now there is time to read. */
    isSettled: damage !== undefined && settled === damage,
    pointed: damage && pointed,
    point: useCallback(
      (keys: readonly string[] | undefined) => setPointed(keys && new Set(keys)),
      [],
    ),
    breakFailed,
    saveFailed,
    hiddenLands,
    hiddenItems,
    hiddenCount: hiddenLands.length + hiddenItems.length,
    tour,
    tourAt,
    stop,
    resets,
    isGuideOpen,
    openGuide: useCallback(() => setIsGuideOpen(true), []),
    closeGuide,
    looseEndsAreNew: isNew && data.looseEnds.length > 0,
    undos: history.past.length,
    redos: history.future.length,
    canReset: personal.size > 0,
    select,
    toggle,
    close: useCallback(() => setOpen(undefined), []),
    breakIt,
    heal,
    edit,
    chooseSite,
    goToStop,
    endTour: useCallback(() => setTourAt(undefined), []),
    seen,
    undo: useCallback(() => setHistory(undo), []),
    redo: useCallback(() => setHistory(redo), []),
    reset: useCallback(() => {
      setResets((before) => before + 1);
      setHistory((before) => record(before, new Map()));
    }, []),
  };
}

export type OverviewState = ReturnType<typeof useOverview>;
