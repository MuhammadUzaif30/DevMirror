import { displayText } from "../analysis-text";
import { type ReactNode, useEffect, useRef } from "react";
import { DamageCard } from "./DamageCard";
import { Guide } from "./Guide";
import { QuizCard } from "./QuizCard";
import { TourCard } from "./TourCard";
import { shortOf } from "./explain";
import { ByAi } from "./ByAi";
import { Explanation, LandExplanation } from "./explanation";
import { Icon } from "./icons";
import { Messages } from "./parts";
import { itemColor, landColor, tint } from "./personal";
import type { OverviewState } from "./use-overview";
import type { TextState } from "./use-texts";
import { lockWords } from "./words";

/** The same as on the map, for a small screen: one territory after the other. */
export function OverviewList({
  state,
  texts,
  children,
}: {
  state: OverviewState;
  /** How far the texts of the AI are. */
  texts?: TextState;
  /** Above the first group. */
  children?: ReactNode;
}) {
  const { damage, guided, personal, visible } = state;
  const shown = guided?.row;
  const open = guided ? shown?.land : state.open;
  const selected = guided ? shown?.key : state.selected;
  const root = useRef<HTMLDivElement>(null);
  /** The card stands below its row, if that is there. */
  const broken = damage ? visible.items.get(damage.key) : undefined;
  const hasCard = broken !== undefined && !guided && open === broken.land;

  // The tour goes to each stop, and the quiz to what the answer is about.
  useEffect(() => {
    if (shown) root.current?.querySelector(".is-selected")?.scrollIntoView?.({ block: "center" });
  }, [shown]);

  // What could break is listed in the card: it may stand below the end of the screen.
  useEffect(() => {
    if (hasCard) root.current?.querySelector(".dp-damage")?.scrollIntoView?.({ block: "nearest" });
  }, [hasCard]);

  const could = (key: string) => {
    if (damage?.key === key) return "Broken";
    const distance = damage?.items.get(key);
    return distance === undefined
      ? undefined
      : `Could break, ${distance} step${distance === 1 ? "" : "s"} away`;
  };

  return (
    <>
      <div className="dp-phone" ref={root}>
        {children}
        <Guide isList state={state} />
        {state.lands.map((land) => {
          const items = visible.byLand.get(land) ?? [];
          const { name, meaning } = visible.texts[land];
          const isOpen = open === land;
          const hurt = items.filter(({ key }) => could(key) !== undefined).length;
          const limit = visible.limits.get(land);
          return (
            <section
              aria-label={name}
              className={`dp-phone-land ${!isOpen && items.some(({ key }) => state.pointed?.has(key)) ? "is-pointed" : ""}`}
              key={land}
              style={tint(landColor(personal, land))}
            >
              <h2>
                <button
                  aria-expanded={isOpen}
                  className="dp-phone-head"
                  onClick={() => state.toggle(land)}
                  type="button"
                >
                  <span className="grow text-left">
                    <span className="dp-name">
                      {displayText(name)}
                      {land !== "server" && (
                        <>
                          {" "}
                          <span className="dp-count">{items.length}</span>
                        </>
                      )}
                    </span>
                    <span className="dp-meaning">{displayText(meaning)}</span>
                    {hurt > 0 && <span className="block text-[#ff7a82]">{hurt} could break</span>}
                  </span>
                  <Icon className={isOpen ? "rotate-180" : ""} name="down" />
                </button>
              </h2>
              {isOpen && (
                <>
                  <ul className="px-2 pb-2">
                    {items.map((item) => {
                      const isSelected = item.key === selected;
                      const words = lockWords(item.lock);
                      const danger = could(item.key);
                      return (
                        <li key={item.key}>
                          <button
                            aria-expanded={isSelected}
                            className={`dp-row ${isSelected ? "is-selected" : ""} ${danger ? "is-hurt" : ""} ${state.pointed?.has(item.key) ? "is-pointed" : ""}`}
                            onClick={() => state.select(isSelected ? undefined : item)}
                            type="button"
                          >
                            <span
                              className="dp-dot is-drawn"
                              style={tint(itemColor(personal, item))}
                            />
                            <span className="min-w-0 grow">
                              <span className="dp-row-name">{displayText(item.name)}</span>
                              <span className="dp-row-text">
                                <span className="dp-row-detail">
                                  {displayText(
                                    land === "pages" || land === "api"
                                      ? item.detail
                                      : shortOf(state.data, visible, item),
                                  )}
                                </span>
                                {land !== "pages" &&
                                  land !== "api" &&
                                  item.purpose?.writtenBy === "ai" && <ByAi />}
                              </span>
                              {danger && <span className="block text-xs">{danger}</span>}
                              {item.looseEnds.length > 0 && (
                                <span className="block text-xs text-[#ffb469]">
                                  Possible loose end
                                </span>
                              )}
                            </span>
                            {words !== null && (
                              <span className="dp-lock">
                                <Icon className="size-3.5" name="lock" />
                                {displayText(words)}
                              </span>
                            )}
                          </button>
                          {damage && hasCard && item.key === damage.key && (
                            <DamageCard
                              damage={damage}
                              key={`${damage.key} ${damage.symbol}`}
                              state={state}
                            />
                          )}
                          {isSelected && !guided && <Explanation item={item} state={state} />}
                        </li>
                      );
                    })}
                  </ul>
                  {limit && (
                    <p className="p-3 text-muted">
                      Only {limit.shown.toLocaleString()} of {limit.total.toLocaleString()} were
                      read.
                    </p>
                  )}
                  {!items.some(({ key }) => key === selected) && (
                    <LandExplanation land={land} state={state} />
                  )}
                </>
              )}
            </section>
          );
        })}
      </div>
      {!guided && (
        <Messages
          hasCard={hasCard}
          hint={texts?.news ? "" : "Tap a part of the project to open it."}
          state={state}
          texts={texts}
        />
      )}
      {state.stop && <TourCard state={state} />}
      <QuizCard state={state} />
    </>
  );
}
