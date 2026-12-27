import {
  type KeyboardEvent,
  type PointerEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { displayText } from "../analysis-text";
import { ByAi } from "./explanation";
import { FlowPath, FlowPicture } from "./FlowPicture";
import { type Entry, factsOf, usualWay } from "./flow-start";
import type { Texts } from "./flow-text";
import { Icon } from "./icons";
import type { About, StartState } from "./use-start";

/** On the way to the preview, the pointer crosses other actions: they do not count. */
const PASSING_MS = 160;

/** Which action the pointer means. */
function usePointing(select: (key: string) => void) {
  const last = useRef<{ x: number; y: number } | null>(null);
  const timer = useRef(0);
  const forget = () => window.clearTimeout(timer.current);
  return {
    onPointerLeave: () => {
      forget();
      last.current = null;
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      if (event.pointerType === "touch") return;
      const { clientX: x, clientY: y } = event;
      const from = last.current;
      // The list scrolled under a pointer that stands still.
      if (from?.x === x && from.y === y) return;
      last.current = { x, y };
      const key = (event.target as Element).closest<HTMLElement>("[data-entry]")?.dataset["entry"];
      forget();
      if (key === undefined) return;
      const isPassing = from !== null && x - from.x > Math.abs(y - from.y) * 0.5;
      if (isPassing) timer.current = window.setTimeout(() => select(key), PASSING_MS);
      else select(key);
    },
  };
}

const HEADS = {
  found: "What happens when someone...",
  all: "What happens when someone...",
  closest: "This project has no action like that",
  elsewhere: "Not on this website, but on another one",
};

/** Everything that can be watched, in one column. */
export function ActionList({
  start,
  texts,
  about,
  opened,
  isGone,
  isWide,
  onForget,
  onOpen,
}: {
  start: StartState;
  texts: Texts;
  about: About;
  /** The one that is on the stage now. */
  opened: string | undefined;
  isGone: boolean;
  isWide: boolean;
  onForget: () => void;
  onOpen: (entry: Entry) => void;
}) {
  const { entries, entry: current, groups, query, select, shown } = start;
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const pointing = usePointing(select);
  const isPart = about !== null && query.trim() === "";

  // On a phone the preview of another action closes above it: what was tapped stays in place.
  const tapped = useRef<{ key: string; top: number } | null>(null);
  const buttonOf = (key: string) =>
    [...(root.current?.querySelectorAll<HTMLElement>("[data-entry]") ?? [])].find(
      ({ dataset }) => dataset["entry"] === key,
    );
  useLayoutEffect(() => {
    const own = tapped.current;
    tapped.current = null;
    const button = own && buttonOf(own.key);
    if (own && button && scroller.current) {
      scroller.current.scrollTop += button.getBoundingClientRect().top - own.top;
    }
  }, [current?.key]);

  // Another list begins at its top, or where the chosen one is.
  const shownGroups = useRef(groups);
  useLayoutEffect(() => {
    if (shownGroups.current === groups) return;
    shownGroups.current = groups;
    if (!scroller.current) return;
    scroller.current.scrollTop = 0;
    if (current && current !== entries[0]) {
      buttonOf(current.key)?.scrollIntoView?.({ block: "nearest" });
    }
  }, [groups, entries, current]);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target as HTMLElement;
    const isField = target.matches("input");
    if (!isField && target.dataset["entry"] === undefined) return;
    if (event.key === "Enter" && isField) {
      // Or the same key would press Play as well.
      event.preventDefault();
      // What is only near is not what was asked for.
      if (current && shown !== "closest") onOpen(current);
      return;
    }
    if (isField && (event.key === "Home" || event.key === "End")) return;
    const at = isField ? -1 : entries.findIndex(({ key }) => key === current?.key);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: entries.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    if (to < 0) {
      if (!isField) root.current?.querySelector("input")?.focus();
      return;
    }
    const next = entries[to];
    if (!next) return;
    select(next.key);
    buttonOf(next.key)?.focus();
  };

  return (
    <div className="df-actions" onKeyDown={onKeyDown} ref={root}>
      <div className="df-ask">
        <input
          aria-label="Describe what you want to see"
          autoComplete="off"
          className="dp-field"
          onChange={({ target }) => start.search(target.value)}
          placeholder="Describe what you want to see"
          type="search"
          value={query}
        />
        {isGone && (
          <p className="df-gone" role="alert">
            This request does not exist in this version of the project. Choose another one.
          </p>
        )}
        <h2 id={id} role={shown === "closest" || shown === "elsewhere" ? "status" : undefined}>
          {isPart ? (
            <>
              <bdi>{displayText(about.name)}</bdi> takes part when someone...
            </>
          ) : (
            HEADS[shown]
          )}
        </h2>
        {shown === "closest" && entries.length > 0 && (
          <p className="text-muted">The closest are:</p>
        )}
        {isPart && (
          <button className="dp-button" onClick={onForget} type="button">
            Show everything
          </button>
        )}
      </div>
      <div
        aria-labelledby={id}
        className="df-scroll"
        ref={scroller}
        role="group"
        {...(isWide ? pointing : {})}
      >
        {groups.map(({ entries: own, name }) => (
          <section aria-label={name} key={name}>
            <h3>{displayText(name)}</h3>
            <ul>
              {own.map((entry) => {
                const isCurrent = entry.key === current?.key;
                const siteName = start.siteNameOf(entry);
                return (
                  <li key={entry.key}>
                    <button
                      aria-current={entry.key === opened ? "page" : undefined}
                      aria-expanded={isWide ? undefined : isCurrent}
                      className="df-entry"
                      data-current={isCurrent ? "" : undefined}
                      data-entry={entry.key}
                      onClick={({ currentTarget }) => {
                        if (isWide) return onOpen(entry);
                        const { top } = currentTarget.getBoundingClientRect();
                        tapped.current = { key: entry.key, top };
                        select(entry.key);
                      }}
                      onFocus={({ currentTarget }) => {
                        if (isWide && currentTarget.matches(":focus-visible")) select(entry.key);
                      }}
                      tabIndex={isCurrent ? 0 : -1}
                      type="button"
                    >
                      {displayText(entry.words)}
                      {siteName !== undefined && <small> {displayText(siteName)}</small>}
                    </button>
                    {!isWide && isCurrent && (
                      <Preview
                        entry={entry}
                        isWide={false}
                        onOpen={onOpen}
                        start={start}
                        texts={texts}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        {isPart && entries.length === 0 && (
          <p className="text-muted">Nothing on this website. Try the other one.</p>
        )}
      </div>
    </div>
  );
}

/** What somebody wants to know before watching it. */
export function Preview({
  entry,
  start,
  texts,
  isWide,
  onOpen,
}: {
  entry: Entry;
  start: StartState;
  texts: Texts;
  isWide: boolean;
  onOpen: (entry: Entry) => void;
}) {
  const way = useMemo(() => usualWay(entry), [entry]);
  const facts = factsOf(entry);
  return (
    <section aria-label="Preview" className="df-preview">
      <div className="df-said">
        {isWide && (
          <>
            <p className="df-where">{displayText(entry.page)}</p>
            <h2>When someone {displayText(entry.words)}</h2>
          </>
        )}
        <p className="df-about">
          {displayText(entry.about)} {entry.isByAi && <ByAi />}
        </p>
        <ul className="df-facts">
          <li data-is={facts.need}>
            <Icon name="lock" />
            {displayText(facts.login)}
          </li>
          <li data-is={facts.isGoodKnown ? "good" : "unknown"}>{facts.good}</li>
          <li data-is="bad">{facts.bad}</li>
        </ul>
      </div>
      <div className="df-watch">
        <button className="dp-button df-go" onClick={() => onOpen(entry)} type="button">
          <Icon name="play" />
          Watch it happen
        </button>
        {facts.targets > 1 && (
          <p className="text-muted">
            The code allows {facts.targets} ways. You choose one next. The picture shows{" "}
            {displayText(way.target.path)}.
          </p>
        )}
      </div>
      {isWide ? (
        <FlowPicture frame={start.frame} texts={texts} way={way} />
      ) : (
        <FlowPath texts={texts} way={way} />
      )}
      <p className="df-basis">Read from the code. Nothing was run.</p>
    </section>
  );
}
