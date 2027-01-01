import { type KeyboardEvent, useId, useLayoutEffect, useRef } from "react";
import { count, displayText } from "../analysis-text";
import { ByAi } from "./ByAi";
import { type Entry, factsOf } from "./flow-start";
import { ONLY_POSSIBLE } from "./flow-text";
import { FlowSketch } from "./FlowSketch";
import { Icon } from "./icons";
import type { ProjectData } from "./source";
import type { FlowState } from "./use-flow";
import type { Requests } from "./use-flows";
import type { About, StartState } from "./use-start";
import { Wrong } from "./Wrong";
import { entryTexts } from "./reports";

const HEADS = {
  found: "Found",
  all: "All actions",
  closest: "This project has no action like that",
  elsewhere: "Not on this website, but on another one",
};

/** Everything that can be watched, in one column. */
export function ActionList({
  start,
  about,
  opened,
  absence,
  data,
  isWide,
  onForget,
  onOpen,
  requests: { isLoading, missing, retry },
}: {
  start: StartState;
  about: About;
  /** The one that is on the stage now. */
  opened: string | undefined;
  absence: FlowState["absence"];
  data: ProjectData;
  isWide: boolean;
  onForget: () => void;
  onOpen: (entry: Entry) => void;
  requests: Requests;
}) {
  const { entries, entry: current, groups, query, select, shown } = start;
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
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
    if (event.key === "Enter" && isWide && current?.key === target.dataset["entry"]) {
      // Its details are there already: the next step is to watch it.
      event.preventDefault();
      if (current) onOpen(current);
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
        {absence === "gone" && (
          <p className="df-gone" role="alert">
            This request does not exist in this version of the project. Choose another one.
          </p>
        )}
        {absence === "failed" && (
          <p className="df-gone" role="alert">
            This request could not be loaded.
          </p>
        )}
        <h2 id={id} role={shown === "closest" || shown === "elsewhere" ? "status" : undefined}>
          {isPart ? (
            <>
              <bdi>{displayText(about.name)}</bdi> takes part in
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
      <div aria-labelledby={id} className="df-scroll" ref={scroller} role="group">
        {groups.map(({ entries: own, name }) => (
          <section aria-label={name || undefined} key={name}>
            {name !== "" && <h3>{name}</h3>}
            <ul>
              {own.map((entry) => {
                const isCurrent = entry.key === current?.key;
                const siteName = start.siteNameOf(entry);
                return (
                  <li key={entry.key}>
                    <button
                      aria-current={
                        opened !== undefined && entry.keys.includes(opened) ? "page" : undefined
                      }
                      aria-expanded={isWide ? undefined : isCurrent}
                      aria-pressed={isWide && opened === undefined ? isCurrent : undefined}
                      className="df-entry"
                      data-current={isCurrent ? "" : undefined}
                      data-entry={entry.key}
                      onClick={({ currentTarget }) => {
                        if (isWide) {
                          // While one plays, there are no details next to the list.
                          if (opened === undefined) select(entry.key);
                          else onOpen(entry);
                          return;
                        }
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
                      {displayText(entry.label)}
                      <small>
                        {displayText(entry.page)}
                        {siteName !== undefined && ` · ${displayText(siteName)}`}
                      </small>
                    </button>
                    {!isWide && isCurrent && (
                      <Preview data={data} entry={entry} isWide={false} onOpen={onOpen} />
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        {missing.size > 0 && (
          <p className="df-late" role="status">
            {isLoading ? (
              "Loading what the requests do..."
            ) : (
              <>
                {count(missing.size, "request")} could not be loaded.{" "}
                <button className="dp-small" onClick={retry} type="button">
                  Try again
                </button>
              </>
            )}
          </p>
        )}
        {isPart && !isLoading && entries.length === 0 && (
          <p className="text-muted">Nothing on this website. Try the other one.</p>
        )}
      </div>
    </div>
  );
}

/** Instead of the list, if nothing in the project starts a request. */
export function NoActions({ why, onOverview }: { why: string; onOverview: () => void }) {
  return (
    <section aria-label="Request flow" className="df-none">
      <h2>There is no request to watch</h2>
      <p>{displayText(why)}</p>
      <button className="dp-button" onClick={onOverview} type="button">
        See the Overview
      </button>
    </section>
  );
}

/** What somebody wants to know before watching it. */
export function Preview({
  data,
  entry,
  isWide,
  onOpen,
}: {
  data: ProjectData;
  entry: Entry;
  isWide: boolean;
  onOpen: (entry: Entry) => void;
}) {
  const facts = factsOf(entry);
  return (
    <section aria-label="Preview" className="df-preview">
      {isWide && <FlowSketch entry={entry} />}
      {isWide && (
        <>
          <p className="df-where">{displayText(entry.page)}</p>
          <h2>{displayText(entry.label)}</h2>
        </>
      )}
      <div className="df-about">
        {entry.about !== null && <p>{displayText(entry.about)}</p>}
        {(entry.about !== null && entry.isByAi) || entry.isNamedByAi ? (
          <ByAi what={entry.isByAi ? undefined : "The name was"} />
        ) : null}
        <Wrong data={data} key={entry.key} of={(all) => entryTexts(all, entry)} />
        <p className={entry.about === null ? undefined : "df-traced"}>
          {displayText(entry.sentence)}
        </p>
      </div>
      <ul className="df-facts">
        <li data-is={facts.need}>
          <Icon name="lock" />
          {displayText(facts.login)}
        </li>
        <li data-is={facts.isGoodKnown ? "good" : "unknown"}>{facts.good}</li>
        <li data-is="bad">{facts.bad}</li>
      </ul>
      <div className="df-watch">
        <button className="dp-button df-go" onClick={() => onOpen(entry)} type="button">
          <Icon name="play" />
          Watch it happen
        </button>
        {facts.isPossible && <p className="text-muted">{ONLY_POSSIBLE}</p>}
        {facts.targets > 1 && (
          <p className="text-muted">There are {facts.targets} versions. You choose one next.</p>
        )}
      </div>
      <p className="df-basis">Read from the code. Nothing was run.</p>
    </section>
  );
}
