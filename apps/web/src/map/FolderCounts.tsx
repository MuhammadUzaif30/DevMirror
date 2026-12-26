import { count, displayText } from "../analysis-text";
import { type Hue, byFolder } from "./hues";
import { nameOf } from "./model";

const MAX_NAMED = 4;

/** How many of some files are in which folder. Colors can repeat, so each has its name. */
export function FolderCounts({
  all,
  top,
}: {
  all: readonly { path: string; hue: Hue }[];
  /** The folder whose folders have the colors. */
  top: string;
}) {
  const folders = byFolder(all, top).sort((a, b) => b.count - a.count);
  const more = folders.length - MAX_NAMED;

  return (
    <>
      {folders.slice(0, MAX_NAMED).map(({ folder, hue, count: n }) => (
        <span className={`dm-key hue-${hue}`} key={folder}>
          <bdi className="truncate">
            {folder === top ? "not in a folder" : displayText(nameOf(folder))}
          </bdi>{" "}
          <span className="ml-1.5 text-muted">{n.toLocaleString()}</span>
        </span>
      ))}
      {more > 0 && <span className="text-muted">and {count(more, "more folder")}</span>}
    </>
  );
}
