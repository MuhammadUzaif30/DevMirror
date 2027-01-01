import { useCallback, useMemo, useRef, useState } from "react";
import type { ChangeCheckResponse } from "@devmirror/shared";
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
  mapHistory,
  personalOf,
  record,
  redo,
  startHistory,
  undo,
} from "./personal";
import { type Question, keyOf, quizOf } from "./quiz";
import { type SavedState, useSaving } from "./saving";
import type { ProjectData, ProjectSource } from "./source";
import { tourOf } from "./tour";
import type { Requests } from "./use-flows";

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
  /** Without it, all of them. */
  canWatch?: (flow: string) => boolean;
  requests?: Requests;
}

interface Broken {
  key: string;
  symbol: string | null;
  answer: ChangeCheckResponse | null;
}

export interface Quiz {
  /** Null: too little about this project is certain. */
  questions: readonly Question[] | null;
  at: number;
  /** The choice for each question so far. */
  picked: readonly number[];
}

/** What is open, selected, broken and changed: the same for the map and for the list. */
export function useOverview(
  source: ProjectSource,
  data: ProjectData,
  saved: SavedState,
  links: Links = {},
) {
  const [site, setSite] = useState(links.site);
  const [history, setHistory] = useState(() => startHistory(saved.items));
  const [open, setOpen] = useState<LandKey | undefined>(undefined);
  const [selected, setSelected] = useState<string | undefined>(undefined);
  /** What was broken, and the answer about it. Null: only the traced requests are known. */
  const [broken, setBroken] = useState<Broken | undefined>(undefined);
  /** The one whose wave has arrived everywhere. */
  /** The shapes of the line that is pointed at. */
  const [pointed, setPointed] = useState<ReadonlySet<string> | undefined>(undefined);
  const [breakFailed, setBreakFailed] = useState(false);
  const [tourAt, setTourAt] = useState<number | undefined>(undefined);
  const [quiz, setQuiz] = useState<Quiz | undefined>(undefined);
  /** What was asked since this page was opened. */
  const quizzed = useRef<ReadonlySet<string>>(new Set());
  /** Counts how often the map was put back: then it is shown from the start, too. */
  const [resets, setResets] = useState(0);
  // The example keeps nothing, so it does not begin with what would come again every time.
  const isKept = source.example === undefined;
  const [isNew, setIsNew] = useState(
    () => isKept && !wasSeen(looseEndsKey(data.overview.analysisId)),
  );
  const [isGuideOpen, setIsGuideOpen] = useState(() => isKept && !wasSeen(GUIDE_KEY));
  const asked = useRef(0);
  const personal = history.now;
  // Somebody else saved in between: also what Undo goes back to has their changes.
  const onMerge = useCallback(
    (repeat: (own: Personal) => Personal) => setHistory((before) => mapHistory(before, repeat)),
    [],
  );
  const { trouble, saveAgain } = useSaving(source, saved, personal, onMerge);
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

  /** Only what exists: a territory without anything in it would look like a mistake. */
  const lands = useMemo(
    () => LANDS.filter((land) => (visible.byLand.get(land)?.length ?? 0) > 0),
    [visible],
  );

  const tour = useMemo(() => tourOf(data, visible), [data, visible]);
  const stop = tourAt === undefined ? undefined : tour.stops[tourAt];

  const question = quiz?.questions?.[quiz.at];
  const isAnswered = quiz !== undefined && quiz.picked[quiz.at] !== undefined;

  // Hidden, or of the other website: then nothing is selected.
  const current = visible.items.has(selected ?? "") ? selected : undefined;
  const focus = useMemo(
    () => (current === undefined ? undefined : focusOn(visible, current)),
    [visible, current],
  );

  // What is hidden cannot be broken.
  const damage = useMemo((): Damage | undefined => {
    const item = broken && visible.items.has(broken.key) && map.items.get(broken.key);
    if (!item) return undefined;
    // Worked out again with the map: a name that has come since then is the same everywhere.
    return broken.answer
      ? damageOf(map, item, broken.answer)
      : damageFrom(map, item, broken.symbol, data.overview.flows);
  }, [broken, data, map, visible]);

  /** Something is open: the quiz waits, and keeps its place. */
  const isQuizAside = open !== undefined || current !== undefined || damage !== undefined;
  /** What the tour or the quiz shows. Nothing is lit before the answer: it would tell it. */
  const guided = useMemo(() => {
    if (stop) return { lit: stop.lit, item: stop.item, row: stop.item };
    if (!quiz || isQuizAside) return undefined;
    if (!question || !isAnswered) return { lit: undefined, item: null, row: null };
    return {
      lit: { ...question.light(), named: question.item },
      item: null,
      row: visible.items.get(question.item) ?? null,
    };
  }, [isAnswered, isQuizAside, question, quiz, stop, visible]);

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
      // There is only one thing to say about it.
      if (open !== land && land === "server") setSelected(map.byLand.get(land)?.[0]?.key);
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
        setBroken({ key: item.key, symbol, answer });
      } catch {
        if (own === asked.current) setBreakFailed(true);
      }
    },
    [source],
  );

  const edit = useCallback((who: Who, what: Change) => {
    setHistory((before) => record(before, change(before.now, who, what)));
  }, []);

  const chooseSite = useCallback(
    (id: string) => {
      heal();
      setTourAt(undefined);
      setQuiz(undefined);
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
      setQuiz(undefined);
      setTourAt(at);
    },
    [heal],
  );

  /** Back to the question: what was opened from it is closed. */
  const showQuiz = useCallback(() => {
    heal();
    setTourAt(undefined);
    setSelected(undefined);
    setOpen(undefined);
  }, [heal]);
  /** Whatever is open stays open: the requests may have arrived a while after the button. */
  const makeQuiz = useCallback(() => {
    // What is hidden still takes part in the answers, but nobody is asked about it.
    const questions = quizOf(data, map, visible, Math.random, quizzed.current);
    const keys = (questions ?? []).map(keyOf);
    // One that was there already: everything has been asked, so it starts again.
    const isAgain = keys.some((key) => quizzed.current.has(key));
    quizzed.current = new Set([...(isAgain ? [] : quizzed.current), ...keys]);
    setQuiz({ questions, at: 0, picked: [] });
  }, [data, map, visible]);
  const startQuiz = useCallback(() => {
    showQuiz();
    makeQuiz();
  }, [makeQuiz, showQuiz]);
  const answer = useCallback((choice: number) => {
    setQuiz((now) =>
      !now || now.picked[now.at] !== undefined ? now : { ...now, picked: [...now.picked, choice] },
    );
  }, []);
  const nextQuestion = useCallback(() => {
    setQuiz((now) => now && { ...now, at: now.at + 1 });
  }, []);

  const seen = useCallback(() => {
    if (isKept) keepSeen(looseEndsKey(data.overview.analysisId));
    setIsNew(false);
  }, [data, isKept]);

  const closeGuide = useCallback(() => {
    if (isKept) keepSeen(GUIDE_KEY);
    setIsGuideOpen(false);
  }, [isKept]);

  return {
    source,
    data,
    onFlows: links.onFlows,
    onFlow: links.onFlow,
    canWatch: links.canWatch ?? (() => true),
    requests: links.requests,
    map,
    visible,
    lands,
    personal,
    open: open !== undefined && lands.includes(open) ? open : undefined,
    selected: current,
    focus,
    damage,
    pointed: damage && pointed,
    point: useCallback(
      (keys: readonly string[] | undefined) => setPointed(keys && new Set(keys)),
      [],
    ),
    breakFailed,
    saveTrouble: trouble,
    saveAgain,
    hiddenLands,
    hiddenItems,
    hiddenCount: hiddenLands.length + hiddenItems.length,
    tour,
    tourAt,
    stop,
    guided,
    quiz,
    question,
    isQuizAside,
    startQuiz,
    makeQuiz,
    showQuiz,
    answer,
    nextQuestion,
    endQuiz: useCallback(() => setQuiz(undefined), []),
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
