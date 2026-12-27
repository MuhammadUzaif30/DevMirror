import { displayText } from "../analysis-text";
import { Icon } from "./icons";
import { LANDS, LAND_TEXT } from "./model";
import { ItemDetails, Messages } from "./parts";
import { itemColor, landColor, landWho, personalOf, tint } from "./personal";
import type { OverviewState } from "./use-overview";
import { lockWords } from "./words";

/** The same as on the map, for a small screen: one territory after the other. */
export function OverviewList({ state }: { state: OverviewState }) {
  const { damage, open, personal, selected, visible } = state;
  const could = (key: string) => {
    if (damage?.key === key) return "Broken";
    const distance = damage?.items.get(key);
    return distance === undefined
      ? undefined
      : `Could break, ${distance} step${distance === 1 ? "" : "s"} away`;
  };

  return (
    <>
      <div className="dp-phone">
        {LANDS.filter((land) => !state.hiddenLands.includes(land)).map((land) => {
          const items = visible.byLand.get(land) ?? [];
          const { name, meaning } = LAND_TEXT[land];
          const isOpen = open === land;
          const hurt = items.filter(({ key }) => could(key) !== undefined).length;
          const limit = visible.limits.get(land);
          const note = personalOf(personal, landWho(land))?.note ?? "";
          return (
            <section
              aria-label={name}
              className="dp-phone-land"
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
                      {name} <span className="dp-count">{items.length}</span>
                    </span>
                    <span className="dp-meaning">{meaning}</span>
                    {hurt > 0 && <span className="block text-[#ff7a82]">{hurt} could break</span>}
                  </span>
                  <Icon className={isOpen ? "rotate-180" : ""} name="down" />
                </button>
              </h2>
              {isOpen && (
                <>
                  {note !== "" && <p className="dp-land-note">{displayText(note)}</p>}
                  {items.length === 0 && <p className="p-3 text-muted">Nothing was found here.</p>}
                  <ul className="px-2 pb-2">
                    {items.map((item) => {
                      const isSelected = item.key === selected;
                      const words = lockWords(item.lock);
                      const danger = could(item.key);
                      return (
                        <li key={item.key}>
                          <button
                            aria-expanded={isSelected}
                            className={`dp-row ${isSelected ? "is-selected" : ""} ${danger ? "is-hurt" : ""}`}
                            onClick={() => state.select(isSelected ? undefined : item)}
                            type="button"
                          >
                            <span
                              className="dp-dot is-drawn"
                              style={tint(itemColor(personal, item))}
                            />
                            <span className="min-w-0 grow">
                              <span className="dp-row-name">{displayText(item.name)}</span>
                              <span className="dp-row-detail">{displayText(item.detail)}</span>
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
                          {isSelected && <ItemDetails item={item} showLinks state={state} />}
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
                </>
              )}
            </section>
          );
        })}
      </div>
      <Messages hint="Tap a part of the project to open it." state={state} />
    </>
  );
}
