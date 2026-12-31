import { displayText } from "../analysis-text";
import { ByAi } from "./ByAi";
import { Icon } from "./icons";
import type { Item } from "./model";
import { lockWords } from "./words";

/** The path of a page or a route is worth a line. The name of a file is its address. */
const isAddressed = ({ land }: Item) => land === "pages" || land === "api";
const isByAi = ({ isNamedByAi, purpose }: Item) => purpose?.writtenBy === "ai" || isNamedByAi;

/** Once above a list: who wrote its texts. What is different says so itself. */
export function ListByAi({ items }: { items: readonly Item[] }) {
  if (!items.some(isByAi)) return null;
  const isMixed = items.some(({ purpose }) => purpose?.writtenBy !== "ai");
  return (
    <p className="dp-list-by">
      <ByAi />
      {isMixed && <span>, if nothing else is said</span>}
    </p>
  );
}

/** What a row of an opened list says: the name, what it is for in full, then where and for whom. */
export function RowWords({
  item,
  text,
  among,
}: {
  item: Item;
  text: string;
  /** The list it stands in. If an AI wrote something there, this one says it if it was not. */
  among: readonly Item[];
}) {
  const lock = lockWords(item.lock);
  const from =
    !among.some(isByAi) || item.purpose?.writtenBy === "ai" || text === ""
      ? null
      : item.purpose
        ? "Written by a person"
        : item.isNamedByAi
          ? "Only the name is by AI"
          : "Read from the code";
  return (
    <span className="dp-row-words">
      <span className="dp-row-title">{displayText(item.name)}</span>
      {text !== "" && <span className="dp-row-about">{displayText(text)}</span>}
      {(isAddressed(item) || lock !== null || from !== null) && (
        <span className="dp-row-where">
          {isAddressed(item) && <span className="dp-row-address">{displayText(item.detail)}</span>}
          {lock !== null && (
            <span className="dp-lock">
              <Icon className="size-3.5" name="lock" />
              {displayText(lock)}
            </span>
          )}
          {from !== null && <span>{from}</span>}
        </span>
      )}
    </span>
  );
}
