import { count, displayText } from "../analysis-text";
import { CardHead } from "./CardHead";
import { FolderCounts } from "./FolderCounts";
import { type Hue, hueOf } from "./hues";
import type { Reach } from "./reach";
import { isCode } from "./scene";
import { folderOf, nameOf } from "./model";

/** What a change to a file can reach, step by step: only counted, never judged. */
export function ReachCard({
  reach,
  failed,
  hues,
  top,
  onRetry,
  onClose,
}: {
  reach: Reach | undefined;
  failed: boolean;
  hues: ReadonlyMap<string, Hue>;
  top: string;
  onRetry: () => void;
  onClose: () => void;
}) {
  const start = reach && [...reach.steps].find(([, step]) => step === 0)?.[0];
  const waves: string[][] = [];
  for (const [path, step] of reach?.steps ?? []) {
    if (step > 0) (waves[step - 1] ??= []).push(path);
  }
  const reached = waves.flat();
  const least = reach?.isAtLeast ? "at least " : "";
  const total = reach?.codeFiles;
  const others = reached.filter((path) => !isCode(path)).length;

  return (
    <div className="dm-side">
      <CardHead closeLabel="Back to the file" onClose={onClose}>
        If <bdi>{start === undefined ? "this file" : displayText(nameOf(start))}</bdi> changes
      </CardHead>
      <div className="dm-side-body">
        {failed ? (
          <p className="text-danger" role="alert">
            Could not be loaded.{" "}
            <button className="dp-link" onClick={onRetry} type="button">
              Try again
            </button>
          </p>
        ) : !reach ? (
          <p className="text-muted" role="status">
            Following the imports...
          </p>
        ) : reached.length === 0 ? (
          <p className="dm-side-words">No file was found that imports it.</p>
        ) : (
          <>
            <p className="dm-side-words">
              {total === undefined || others > 0
                ? `Can affect ${least}${count(reached.length, "file")}`
                : `Can affect ${least}${reached.length.toLocaleString()} of ${count(total, "code file")}`}
            </p>
            <ol className="dm-side-steps">
              {waves.map((paths, index) => {
                const named = paths.map((path) => ({
                  path,
                  hue: folderOf(path) === top ? ("hub" as const) : hueOf(hues, path, top),
                }));
                return (
                  <li key={index}>
                    {/* The same sign as on the lines of the map. */}
                    <span aria-hidden="true" className="dm-side-step">
                      {index + 1}
                    </span>
                    <span className="sr-only">{count(index + 1, "step")}</span>
                    <span className="flex min-w-0 flex-wrap gap-x-3 gap-y-1">
                      <span className="sr-only">{count(paths.length, "file")}: </span>
                      {paths.length <= 6 ? (
                        named.map(({ path, hue }) => (
                          <span
                            className={`dm-key hue-${hue}`}
                            key={path}
                            title={displayText(path)}
                          >
                            <bdi className="truncate">{displayText(nameOf(path))}</bdi>
                          </span>
                        ))
                      ) : (
                        <FolderCounts all={named} top={top} />
                      )}
                    </span>
                  </li>
                );
              })}
            </ol>
          </>
        )}
        <p className="dm-side-end">
          The number says how many steps away a file is. Follows imports only. What DevMirror could
          not resolve is missing here.
        </p>
      </div>
    </div>
  );
}
