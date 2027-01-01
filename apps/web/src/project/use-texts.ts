import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ExplanationState, ExplanationsResponse, TextReport } from "@devmirror/shared";
import { type ProjectSource, SourceError, type Texts } from "./source";

/** While they are being written, and while they wait for their turn. */
export const SOON_MS = 10_000;
export const LATER_MS = 60_000;

/** Nothing comes any more. States that are not known here are asked again, like waiting. */
const OVER: ReadonlySet<ExplanationState> = new Set([
  "off",
  "ready",
  "partial",
  "failed",
  "cancelled",
]);
/** These can still be stopped. */
const OPEN: ReadonlySet<ExplanationState> = new Set([
  "waiting",
  "waiting_until_tomorrow",
  "running",
]);

const pauseAfter = (state: ExplanationState) =>
  OVER.has(state) ? undefined : state === "running" ? SOON_MS : LATER_MS;

/** Only these: the rest of what is given belongs to somebody else. */
const textsOf = ({ about, actions, pages, purposes, routes, steps }: Texts): Texts => ({
  about,
  actions,
  pages,
  purposes,
  routes,
  steps,
});

const NO_REPORTS: readonly TextReport[] = [];

/** One quiet line: how far the texts are. */
export interface TextNews {
  sentence: string;
  /** "3 of 8", if the sentence does not say it. */
  count: string | null;
  /** Texts are there, but not shown: somebody was reading. */
  hasNew: boolean;
}

function newsOf(answer: ExplanationsResponse, hasNew: boolean): TextNews | null {
  const { progress, sentence, state } = answer;
  // Without AI the page is as it always was. With everything there, nothing has to be said.
  if (state === "off" || (state === "ready" && !hasNew)) return null;
  // All of them: that is no news.
  const count = state === "ready" ? null : progress && `${progress.done} of ${progress.total}`;
  return {
    sentence,
    count: count !== null && !sentence.includes(count) ? count : null,
    hasNew,
  };
}

export interface TextState {
  /** What the page shows. */
  texts: Texts;
  /** What this user has hidden, as the last answer says. */
  reports: readonly TextReport[];
  news: TextNews | null;
  /** Shows what has come in the meantime. */
  show: () => void;
  close: () => void;
  /** Stops the writing. False: that did not work. Null: there is nothing to stop. */
  stop: (() => Promise<boolean>) | null;
}

/**
 * The words that an AI writes, while the page is already in use. They are asked for after the
 * facts, and as often as the contract says, but not while nobody sees the page. The first answer
 * belongs to opening the page. After it, no text changes while somebody reads it: it waits until
 * `reading` is something else, until nobody looks, or until somebody asks for it.
 */
export function useTexts(source: ProjectSource, base: Texts, reading: string): TextState {
  const own = useMemo(() => textsOf(base), [base]);
  const [answer, setAnswer] = useState<ExplanationsResponse | null>(null);
  const [shown, setShown] = useState<Texts | null>(null);
  /** The state whose line somebody has closed. The next one says something else. */
  const [closed, setClosed] = useState<ExplanationState | null>(null);
  const [asked, setAsked] = useState(0);
  const known = useRef<string | undefined>(undefined);
  const [last, setLast] = useState(reading);
  const isMoved = useRef(false);
  const isOpened = useRef(false);
  const first = useRef<string | undefined>(undefined);
  useEffect(() => {
    first.current ??= reading;
    if (reading !== first.current) isMoved.current = true;
  }, [reading]);

  const received = useMemo(() => (answer ? textsOf(answer) : null), [answer]);
  // Most answers only say how far it is.
  const hasNew = useMemo(
    () => received !== null && JSON.stringify(received) !== JSON.stringify(shown ?? own),
    [own, received, shown],
  );
  if (last !== reading) {
    setLast(reading);
    if (received && hasNew) setShown(received);
  }

  useEffect(() => {
    const load = source.explanations;
    if (!load) return;
    const over = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pause: number | undefined = LATER_MS;
    /** Its time came while nobody saw the page. */
    let isDue = false;
    const plan = () => {
      if (pause !== undefined) timer = setTimeout(next, pause);
    };
    const next = () => {
      if (document.visibilityState === "hidden") {
        isDue = true;
        return;
      }
      load(known.current, over.signal).then(
        (found) => {
          if (over.signal.aborted) return;
          if (found) {
            known.current = found.version;
            pause = pauseAfter(found.answer.state);
            setAnswer(found.answer);
            if (!isMoved.current && !isOpened.current) setShown(textsOf(found.answer));
          }
          isOpened.current = true;
          plan();
        },
        // The page has everything that it needs. Maybe it works in a minute.
        (reason: unknown) => {
          // Somebody has read the facts by now.
          if (!over.signal.aborted) isOpened.current = true;
          const isGone = reason instanceof SourceError && reason.code === "NOT_FOUND";
          if (!over.signal.aborted && !isGone) plan();
        },
      );
    };
    const onVisible = () => {
      if (document.visibilityState === "hidden" || !isDue) return;
      isDue = false;
      next();
    };
    document.addEventListener("visibilitychange", onVisible);
    next();
    return () => {
      over.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [source, asked]);

  // Nobody is reading while the tab is in the background.
  useEffect(() => {
    if (!received || !hasNew) return;
    const onHidden = () => {
      if (document.visibilityState === "hidden") setShown(received);
    };
    onHidden();
    document.addEventListener("visibilitychange", onHidden);
    return () => document.removeEventListener("visibilitychange", onHidden);
  }, [received, hasNew]);

  const news = useMemo(() => answer && newsOf(answer, hasNew), [answer, hasNew]);
  const canStop =
    source.stopExplanations !== undefined && answer !== null && OPEN.has(answer.state);
  const stop = useCallback(async () => {
    try {
      await source.stopExplanations?.();
      // What it is now, the API says.
      setAsked((before) => before + 1);
      return true;
    } catch {
      return false;
    }
  }, [source]);

  return {
    texts: shown ?? own,
    reports: answer?.reports ?? NO_REPORTS,
    news: news && (news.hasNew || closed !== answer?.state) ? news : null,
    show: useCallback(() => setShown(received), [received]),
    close: useCallback(() => setClosed(answer?.state ?? null), [answer]),
    stop: canStop ? stop : null,
  };
}
