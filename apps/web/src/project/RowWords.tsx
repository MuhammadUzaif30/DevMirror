import { displayText } from "../analysis-text";
import { ByAi } from "./ByAi";
import { Icon } from "./icons";
import { isShortByAi } from "./explain";
import type { Item } from "./model";
import type { ProjectData } from "./source";
import { lockWords } from "./words";

/** The path of a page or a route is worth a line. The name of a file is its address. */
const isAddressed = ({ land }: Item) => land === "pages" || land === "api";
const isByAi = (data: ProjectData, item: Item) => item.isNamedByAi || isShortByAi(data, item);
const isAllByAi = ({ purpose }: Item) => purpose?.writtenBy === "ai";

/** Once above a list: who wrote its texts. What is different says so itself. */
export function ListByAi({ data, items }: { data: ProjectData; items: readonly Item[] }) {
  if (!items.some((item) => isByAi(data, item))) return null;
  return (
    <p className="dp-list-by">
      <ByAi />
      {!items.every(isAllByAi) && <span>, if nothing else is said</span>}
    </p>
  );
}

/** Who wrote this row, if it is not simply an AI. */
function writerOf(data: ProjectData, item: Item): string {
  if (item.purpose) {
    return item.isNamedByAi ? "Text by a person, name by AI" : "Written by a person";
  }
  if (isShortByAi(data, item)) return "Some of these names were written by AI";
  return item.isNamedByAi ? "Only the name is by AI" : "Read from the code";
}

/** What a row of an opened list says: the name, what it is for in full, then where and for whom. */
export function RowWords({
  item,
  text,
  among,
  data,
  isOpen = false,
}: {
  item: Item;
  text: string;
  /** The list it stands in. If an AI wrote something there, this one says it if it was not. */
  among: readonly Item[];
  data: ProjectData;
  /** Its text stands below, in the explanation. Who wrote it is said here all the same. */
  isOpen?: boolean;
}) {
  const lock = lockWords(item.lock);
  const from =
    text === "" || isAllByAi(item) || !among.some((one) => isByAi(data, one))
      ? null
      : writerOf(data, item);
  return (
    <span className="dp-row-words">
      <span className="dp-row-title">{displayText(item.name)}</span>
      {text !== "" && !isOpen && <span className="dp-row-about">{displayText(text)}</span>}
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
