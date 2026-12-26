import { count, displayText } from "../analysis-text";
import { FolderCounts } from "./FolderCounts";
import { Icon } from "./icons";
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
    <div className="p-4 text-sm">
      <div className="flex items-start justify-between gap-2">
        <h2 className="font-semibold break-all">
          If <bdi>{start === undefined ? "this file" : displayText(nameOf(start))}</bdi> changes
        </h2>
        <button
          aria-label="Back to the file"
          className="rounded p-1 text-muted outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-accent"
          onClick={onClose}
          type="button"
        >
          <Icon name="close" />
        </button>
      </div>
      {failed ? (
        <p className="mt-2 text-danger" role="alert">
          Could not be loaded.{" "}
          <button className="text-accent underline" onClick={onRetry} type="button">
            Try again
          </button>
        </p>
      ) : !reach ? (
        <p className="mt-2 text-muted" role="status">
          Following the imports...
        </p>
      ) : reached.length === 0 ? (
        <p className="mt-2 text-muted">No file was found that imports it.</p>
      ) : (
        <>
          <ol className="mt-3 space-y-2">
            {waves.map((paths, index) => {
              const named = paths.map((path) => ({
                path,
                hue: folderOf(path) === top ? ("hub" as const) : hueOf(hues, path, top),
              }));
              return (
                <li className="flex gap-3" key={index}>
                  <span className="w-16 shrink-0 font-medium">{count(index + 1, "step")}</span>
                  <span className="flex min-w-0 flex-wrap gap-x-3">
                    <span className="sr-only">{count(paths.length, "file")}: </span>
                    {paths.length <= 2 ? (
                      named.map(({ path, hue }) => (
                        <span className={`dm-key hue-${hue}`} key={path} title={displayText(path)}>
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
          <p className="mt-3 border-t border-line pt-3">
            {total === undefined || others > 0
              ? `Can affect ${least}${count(reached.length, "file")}`
              : `Can affect ${least}${reached.length.toLocaleString()} of ${count(total, "code file")}`}
          </p>
        </>
      )}
      <p className="mt-2 text-xs text-muted">
        Follows imports only. What DevMirror could not resolve is missing here.
      </p>
    </div>
  );
}
