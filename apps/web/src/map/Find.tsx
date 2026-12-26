import type { AnalysisFilesResponse, AnalysisGraphResponse, AnalysisRun } from "@devmirror/shared";
import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import { count, displayText } from "../analysis-text";
import { Icon } from "./icons";
import type { Loader } from "./loader";
import { LOADED_NODES, folderOf, nameOf } from "./model";
import { type Found, search } from "./search";

const MAX_SHOWN = 12;
/** 100 files each: more would take too long for a small window that is open for a moment. */
const MAX_PAGES = 100;
const AT_ONCE = 4;

/** All files: at once if one answer can hold them, or else page by page. */
function useFiles(loader: Loader, run: AnalysisRun) {
  const [files, setFiles] = useState<readonly Found[]>([]);
  const [state, setState] = useState<"loading" | "done" | "cut" | "failed">("loading");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;

    async function load() {
      const base = `/api/v1/analysis/${run.id}`;

      if ((run.summary?.files ?? Infinity) <= LOADED_NODES) {
        const query = new URLSearchParams({ level: "file", within: "" });
        const answer = await loader<AnalysisGraphResponse>(`${base}/graph?${query}`);
        if (!current) return;
        if (
          answer.kind === "ok" &&
          !(answer.value.truncated && answer.value.nodes.length >= LOADED_NODES)
        ) {
          setFiles(
            answer.value.nodes.flatMap((node) =>
              node.kind === "file" ? [{ id: node.id, path: node.path }] : [],
            ),
          );
          setState("done");
          return;
        }
      }

      const page = (n: number) => loader<AnalysisFilesResponse>(`${base}/files?page=${n}`);
      const first = await page(1);
      if (!current) return;
      if (first.kind === "error") {
        setState("failed");
        return;
      }
      const found = first.value.files.map(({ id, path }) => ({ id, path }));
      // The answer has no total; the summary of the analysis counts the same files.
      const total = run.summary?.files ?? found.length;
      const pages = Math.ceil(total / Math.max(1, first.value.pageSize));
      const last = Math.min(pages, MAX_PAGES);
      setFiles([...found]);

      for (let n = 2; n <= last; n += AT_ONCE) {
        const some = await Promise.all(
          Array.from({ length: Math.min(AT_ONCE, last - n + 1) }, (_, index) => page(n + index)),
        );
        if (!current) return;
        for (const answer of some) {
          if (answer.kind === "error") {
            setState("failed");
            return;
          }
          found.push(...answer.value.files.map(({ id, path }) => ({ id, path })));
        }
        setFiles([...found]);
      }

      setState(pages > MAX_PAGES ? "cut" : "done");
    }

    void load();
    return () => {
      current = false;
    };
  }, [loader, run, attempt]);

  return {
    files,
    state,
    retry: () => {
      setState("loading");
      setAttempt((value) => value + 1);
    },
  };
}

/** Finds a file of the whole analysis by a part of its path. */
export function Find({
  loader,
  run,
  onChoose,
  onClose,
}: {
  loader: Loader;
  run: AnalysisRun;
  onChoose: (file: Found) => void;
  onClose: () => void;
}) {
  const { files, state, retry } = useFiles(loader, run);
  const [text, setText] = useState("");
  const [index, setIndex] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useId();
  const found = useMemo(() => search(files, text), [files, text]);
  const shown = found.slice(0, MAX_SHOWN);
  const active = Math.min(index, shown.length - 1);

  // A modal dialog of the browser: nothing behind it can be reached.
  useEffect(() => {
    const own = dialog.current;
    const before = document.activeElement;
    own?.showModal();
    input.current?.focus();
    return () => {
      own?.close();
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setIndex((active + step + shown.length) % Math.max(1, shown.length));
    } else if (event.key === "Enter" && document.activeElement === input.current) {
      event.preventDefault();
      const file = shown[active];
      if (file) onChoose(file);
    }
  };

  return (
    <dialog
      aria-label="Find a file"
      className="fixed inset-0 m-0 size-full max-h-none max-w-none bg-canvas/70 px-4 pt-[12vh] backdrop:bg-transparent"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onKeyDown={onKeyDown}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      ref={dialog}
    >
      <div
        className="mx-auto w-full max-w-xl overflow-hidden rounded-2xl border border-line-strong bg-surface text-ink shadow-float"
        // A click on a text leaves the keyboard in here.
        tabIndex={-1}
      >
        <input
          aria-activedescendant={shown.length > 0 ? `${list}-${active}` : undefined}
          aria-autocomplete="list"
          aria-controls={list}
          aria-expanded={shown.length > 0}
          aria-label="Name or path"
          autoComplete="off"
          className="w-full border-b border-line bg-transparent px-5 py-4 text-base outline-none placeholder:text-muted"
          onChange={(event) => {
            setText(event.target.value);
            setIndex(0);
          }}
          placeholder="Name or path of a file"
          ref={input}
          role="combobox"
          spellCheck={false}
          type="text"
          value={text}
        />
        <ul
          aria-label="Files"
          className="max-h-[50vh] overflow-y-auto p-2"
          id={list}
          role="listbox"
        >
          {shown.map((file, position) => (
            <li
              aria-selected={position === active}
              className={`flex cursor-pointer items-baseline gap-2.5 rounded-lg px-3 py-2 ${position === active ? "bg-raised" : ""}`}
              id={`${list}-${position}`}
              key={file.id}
              onClick={() => onChoose(file)}
              onMouseMove={() => setIndex(position)}
              role="option"
            >
              <Icon className="translate-y-0.5 text-muted" name="file" />
              <bdi className="shrink-0 text-sm font-medium">{displayText(nameOf(file.path))}</bdi>
              <bdi className="min-w-0 truncate text-xs text-muted">
                {displayText(folderOf(file.path))}
              </bdi>
            </li>
          ))}
        </ul>
        <p className="border-t border-line px-5 py-2.5 text-xs text-muted" role="status">
          {state === "loading" && files.length > 0
            ? `Loading the names: ${files.length.toLocaleString()} of ${(run.summary?.files ?? files.length).toLocaleString()} so far. `
            : state === "loading"
              ? "Loading the names... "
              : state === "cut"
                ? `Only the first ${files.length.toLocaleString()} files are searched. `
                : ""}
          {state !== "failed" &&
            (text.trim() === ""
              ? state === "done" && `${count(files.length, "file")} to search`
              : found.length > MAX_SHOWN
                ? `${found.length.toLocaleString()} found, the ${MAX_SHOWN} nearest are listed`
                : `${found.length.toLocaleString()} found`)}
        </p>
        {state === "failed" && (
          <p className="px-5 pb-3 text-xs text-danger" role="alert">
            {files.length === 0
              ? "The names could not be loaded. "
              : `Only ${files.length.toLocaleString()} names could be loaded. `}
            <button
              className="text-accent underline"
              onClick={() => {
                retry();
                input.current?.focus();
              }}
              type="button"
            >
              Try again
            </button>
          </p>
        )}
      </div>
    </dialog>
  );
}
