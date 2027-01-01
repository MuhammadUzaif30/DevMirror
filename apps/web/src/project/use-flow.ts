import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { navigate } from "../navigation";
import { type FlowAddress, flowAddress, flowSearch } from "./address";
import { endingsOf, pagesOf, placeId, usualEnding } from "./flow-choices";
import { useReports } from "./reports";
import { messageAt, noteAt, readingTime, screenText, spoken, textsOf } from "./flow-text";
import type { FlowDetail, FlowStart, FlowStep, FlowTarget } from "@devmirror/shared";
import { type View, type Way, journeyOf, lastShared, sameStop } from "./journey";
import type { ProjectData } from "./source";
import type { Requests } from "./use-flows";

export const SPEEDS = [0.5, 1, 2] as const;

/** What the address says, as far as it still exists. */
export interface Chosen {
  flow: FlowDetail;
  way: Way | null;
}

/**
 * What the page does with an answer was followed for the first start. Another page, or another
 * function, can do something else with it: then nothing is said.
 */
export function seenFrom(flow: FlowDetail, start: FlowStart, target: FlowTarget): FlowTarget {
  const [first] = flow.starts;
  const last = ({ steps }: FlowStart) => {
    const step = steps.at(-1);
    return `${step?.name} ${step?.place?.path} ${step?.place?.startLine}`;
  };
  const isSame =
    !first ||
    (first.pageId === start.pageId &&
      first.sharedId === start.sharedId &&
      last(first) === last(start));
  if (isSame) return target;
  const sentence = "DevMirror did not follow what happens on the screen for this way to start it.";
  const screen = {
    sentence,
    effects: [],
    gap: { code: "screen_unknown" as const, sentence, place: null },
  };
  return { ...target, endings: target.endings.map((ending) => ({ ...ending, screen })) };
}

function choose(data: ProjectData, address: FlowAddress): Chosen | null {
  const flow = data.flows.find(({ id }) => id === address.flow);
  if (!flow) return null;
  const start = flow.starts.find(({ id }) => id === address.start) ?? flow.starts[0];
  // Two servers could answer: nobody chooses for the user.
  const found =
    flow.targets.find(({ id }) => id === address.target) ??
    (flow.targets.length === 1 ? flow.targets[0] : undefined);
  if (!start || !found) return { flow, way: null };
  const target = seenFrom(flow, start, found);
  const ending = target.endings.find(({ id }) => id === address.ending) ?? usualEnding(target);
  const steps = [flow.request, ...target.steps];
  const failing = steps.find(({ id }) => id === address.failing)?.id;
  return { flow, way: { flow, start, target, ending, failing } };
}

const go = (address: FlowAddress, isStep = false) =>
  navigate(window.location.pathname + flowSearch(address), { replace: isStep });

/** Which request is shown, how far it is, and everything that can be done with it. */
export function useFlow(
  data: ProjectData,
  search: string,
  isShown: boolean,
  isStill: boolean,
  { isLoading, missing }: Pick<Requests, "isLoading" | "missing">,
) {
  const address = useMemo(() => flowAddress(search), [search]);
  const chosen = useMemo(() => choose(data, address), [data, address]);
  const way = chosen?.way ?? null;
  const texts = useMemo(() => textsOf(data), [data]);
  const full = useReports()?.full;
  const all = useMemo(() => (full ? textsOf(full) : texts), [full, texts]);
  // The step changes many times, the way does not.
  const wayKey = JSON.stringify([
    address.flow,
    way?.start.id,
    way?.target.id,
    way?.ending?.id,
    way?.failing,
  ]);
  const [kept, setKept] = useState({ key: wayKey, way });
  if (kept.key !== wayKey) setKept({ key: wayKey, way });
  const own = kept.key === wayKey ? kept.way : way;
  const { view } = address;
  const journey = useMemo(() => own && journeyOf(own, view), [own, view]);
  const count = journey?.visits.length ?? 0;
  const at = Math.min(address.step, Math.max(0, count - 1));

  const [isWanted, setIsWanted] = useState(false);
  const [speed, setSpeed] = useState<number>(1);
  const [moving, setMoving] = useState<{ key: string; to: number } | null>(null);
  /** The ending before "What if this fails?". */
  const [healthy, setHealthy] = useState<string | undefined>(undefined);
  /** The step whose panel is open: of the place, and of the box around it. */
  const [opened, setOpened] = useState<{ place: string; step: FlowStep | null } | null>(null);
  const isPlaying = isWanted && isShown;
  const isMoving = moving !== null && moving.to === at && moving.key === wayKey + view;
  const landed = isMoving ? at - 1 : at;

  const note = useMemo(
    () => (own && journey ? noteAt(own, journey, landed, texts, all) : null),
    [own, journey, landed, texts, all],
  );
  const message = useMemo(
    () => (own && journey ? messageAt(own, journey, landed) : null),
    [own, journey, landed],
  );
  const isAtScreen = journey?.places.get(journey.visits[landed]?.place ?? "")?.kind === "screen";
  const screen = useMemo(
    () => (isAtScreen && own?.ending ? screenText(own.ending, view) : null),
    [isAtScreen, own, view],
  );

  const moveTo = useCallback(
    (to: number) => {
      if (to < 0 || to >= count) return;
      setMoving(to === at + 1 && !isStill ? { key: wayKey + view, to } : null);
      go({ ...address, step: to }, true);
    },
    [address, at, count, isStill, view, wayKey],
  );

  const onLanded = useCallback(() => {
    setMoving(null);
    if (at >= count - 1) setIsWanted(false);
  }, [at, count]);

  const pause = useCallback(() => setIsWanted(false), []);
  const play = useCallback(() => {
    if (count < 2) return;
    const isOver = at >= count - 1;
    setIsWanted(true);
    moveTo(isOver ? 0 : at + 1);
  }, [at, count, moveTo]);

  // The note stays long enough to be read.
  const later = useRef(moveTo);
  useEffect(() => {
    later.current = moveTo;
  }, [moveTo]);
  useEffect(() => {
    if (!isPlaying || isMoving || !note) return;
    if (at >= count - 1) {
      const end = window.setTimeout(() => setIsWanted(false));
      return () => window.clearTimeout(end);
    }
    const timer = window.setTimeout(() => later.current(at + 1), readingTime(note, screen) / speed);
    return () => window.clearTimeout(timer);
  }, [isPlaying, isMoving, note, screen, at, count, speed]);

  const start = useCallback((next: Partial<FlowAddress>) => {
    setIsWanted(false);
    setMoving(null);
    setOpened(null);
    go({
      flow: undefined,
      start: undefined,
      target: undefined,
      ending: undefined,
      failing: undefined,
      view: next.view ?? "simple",
      step: 0,
      ...next,
    });
  }, []);

  /** Another ending of the same request: back to where both are still the same. */
  const changeWay = useCallback(
    (next: Pick<FlowAddress, "ending" | "failing">, isFromStep = false) => {
      if (!own || !journey) return;
      const ending = own.target.endings.find(({ id }) => id === next.ending) ?? own.ending;
      const other = journeyOf({ ...own, ending, failing: next.failing }, view);
      setMoving(null);
      setIsWanted(isFromStep);
      go({
        ...address,
        start: own.start.id,
        target: own.target.id,
        ending: next.ending,
        failing: next.failing,
        step: isFromStep ? Math.max(0, other.failsAt) : Math.min(at, lastShared(journey, other)),
      });
    },
    [address, at, journey, own, view],
  );

  const fail = useCallback(
    (step: FlowStep, ending: string) => {
      if (address.failing === undefined) setHealthy(own?.ending?.id);
      changeWay({ ending, failing: step.id }, true);
    },
    [address, changeWay, own],
  );
  const repair = useCallback(
    () => changeWay({ ending: healthy, failing: undefined }),
    [changeWay, healthy],
  );

  const setView = useCallback(
    (next: View) => {
      if (next === view) return;
      const step = own && journey ? sameStop(journey, landed, journeyOf(own, next)) : 0;
      setMoving(null);
      go({ ...address, view: next, step });
    },
    [address, journey, landed, own, view],
  );

  const open = useCallback((place: string, step: FlowStep | null = null) => {
    setIsWanted(false);
    setOpened({ place, step });
  }, []);

  return {
    data,
    address,
    chosen,
    way: own,
    wayKey,
    texts,
    journey,
    view,
    at,
    landed,
    isMoving,
    isPlaying,
    speed,
    note,
    screen,
    message,
    opened: journey?.places.has(opened?.place ?? "") ? opened : null,
    words: journey && note ? spoken(journey, landed, note, screen) : "",
    /** Why the request of the address is not shown. */
    absence:
      address.flow === undefined || chosen !== null
        ? undefined
        : !missing.has(address.flow)
          ? ("gone" as const)
          : isLoading
            ? ("loading" as const)
            : ("failed" as const),
    setSpeed,
    moveTo,
    onLanded,
    play,
    pause,
    replay: useCallback(() => {
      setIsWanted(true);
      setMoving(null);
      go({ ...address, step: 0 }, true);
    }, [address]),
    start,
    changeWay,
    fail,
    repair,
    setView,
    open,
    close: useCallback(() => setOpened(null), []),
  };
}

export type FlowState = ReturnType<typeof useFlow>;

/** Everything that can be chosen, for the website that is shown. */
export function useChoices(data: ProjectData, site: string | undefined, flow: FlowState) {
  const pages = useMemo(() => pagesOf(data, site), [data, site]);
  const page = flow.way
    ? pages.find(({ id }) => id === placeId((flow.way as Way).start))
    : flow.chosen
      ? pages.find(({ id }) => flow.chosen?.flow.starts.some((start) => placeId(start) === id))
      : undefined;
  const target = flow.way?.target;
  const endings = useMemo(() => (target ? endingsOf(data.flows, target) : []), [data, target]);
  return { pages, page, endings };
}
