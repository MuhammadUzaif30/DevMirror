import type { AnalysisFilesResponse, AnalysisSourceResponse } from "@devmirror/shared";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { count, displayText } from "../analysis-text";
import { type Loader, createLoader, useLoaded } from "./loader";
import {
  type Lines,
  MAX_LINES,
  type Piece,
  cut,
  gitHubUrl,
  lineCount,
  lineNumbers,
  linesWithin,
  pieces,
} from "./source-text";
import { type SourceProblem, TOO_MANY_LINES, sourceProblem } from "./words";

/** In pixels, and the same in map.css: the bar behind the marked lines depends on it. */
const LINE_HEIGHT = 20;

/**
 * React writes strings as text nodes, so nothing of a file becomes HTML. There is
 * no other way to the page here: no dangerouslySetInnerHTML, and no link is made
 * from what a file says.
 */
function Pieces({ of }: { of: readonly Piece[] }) {
  return of.map((piece, index) =>
    typeof piece === "string" ? (
      <Fragment key={index}>{piece}</Fragment>
    ) : (
      <span className="dm-unseen" key={index} title="A character that cannot be seen">
        {piece.code}
      </span>
    ),
  );
}

function Code({ text, marked }: { text: string; marked: Lines | undefined }) {
  const scroller = useRef<HTMLDivElement>(null);
  const lines = useMemo(() => lineCount(text), [text]);
  const numbers = useMemo(() => lineNumbers(lines), [lines]);
  const start = linesWithin(marked, lines)?.startLine;
  const end = linesWithin(marked, lines)?.endLine;
  const [before, inside, after] = useMemo(
    () =>
      cut(
        text,
        start === undefined || end === undefined ? undefined : { startLine: start, endLine: end },
      ).map(pieces) as [Piece[], Piece[], Piece[]],
    [text, start, end],
  );

  // The marked lines, a third of the way down, so that what is around them is seen too.
  useEffect(() => {
    const element = scroller.current;

    if (element) {
      element.scrollTop =
        start === undefined ? 0 : (start - 1) * LINE_HEIGHT - element.clientHeight / 3;
      element.scrollLeft = 0;
    }
  }, [text, start]);

  const bar = start !== undefined && end !== undefined && (
    <div
      aria-hidden="true"
      className="dm-marked"
      style={{ top: (start - 1) * LINE_HEIGHT, height: (end - start + 1) * LINE_HEIGHT }}
    />
  );

  return (
    <div
      aria-label="Lines"
      className="dm-code min-h-0 flex-1 overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset"
      ref={scroller}
      role="group"
      tabIndex={0}
    >
      <div className="relative flex min-w-max">
        {bar}
        {/* Stays in place, and in front of the text, when a long line is scrolled. */}
        <div aria-hidden="true" className="dm-gutter">
          {bar}
          <pre className="dm-numbers">{numbers}</pre>
        </div>
        <pre className="dm-text" dir="ltr">
          <Pieces of={before} />
          {inside.length > 0 && (
            <mark>
              <Pieces of={inside} />
            </mark>
          )}
          <Pieces of={after} />
        </pre>
      </div>
    </div>
  );
}

function Problem({ problem, onRetry }: { problem: SourceProblem; onRetry: () => void }) {
  return (
    <div className="grid flex-1 place-items-center p-6">
      <div className="max-w-md text-center" role="alert">
        <h3 className="font-semibold">{problem.title}</h3>
        <p className="mt-2 text-sm text-muted">{problem.text}</p>
        {problem.retry && (
          <button
            className="mt-4 rounded-lg bg-accent px-4 py-2 text-sm font-medium text-on-accent outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
            onClick={onRetry}
            type="button"
          >
            Try again
          </button>
        )}
      </div>
    </div>
  );
}

/** One file of the analyzed commit, as plain text, over the map. */
export function SourceView({
  runId,
  repository,
  commitSha,
  fileId,
  marked,
  loader,
  onClose,
}: {
  runId: string;
  repository: string;
  commitSha: string;
  fileId: string;
  marked: Lines | undefined;
  loader: Loader;
  onClose: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  // Only what is open: whoever opens a file again is asked again whether they may
  // see it, and whether the repository is still public.
  const [sources] = useState(() => createLoader(1));
  const base = `/api/v1/analysis/${runId}`;
  const [files] = useLoaded<AnalysisFilesResponse>(loader, `${base}/files?file=${fileId}`);
  const [answer, retry] = useLoaded<AnalysisSourceResponse>(
    sources,
    `${base}/source?file=${fileId}`,
  );
  const path =
    answer?.kind === "ok"
      ? answer.value.path
      : files?.kind === "ok"
        ? files.value.files[0]?.path
        : undefined;
  const lines = answer?.kind === "ok" ? lineCount(answer.value.text) : 0;
  const problem =
    answer?.kind === "error"
      ? sourceProblem(answer)
      : lines > MAX_LINES
        ? TOO_MANY_LINES
        : undefined;
  const onGitHub =
    path === undefined || problem?.onGitHub === false
      ? undefined
      : gitHubUrl({ repository, commitSha, path }, marked);
  const shown = answer?.kind === "ok" ? linesWithin(marked, lines) : undefined;

  // The keyboard goes with the reader, for each reference that is opened.
  useEffect(() => {
    panel.current?.focus();
  }, [fileId, marked?.startLine, marked?.endLine]);

  return (
    <section
      aria-labelledby="source-title"
      className="absolute inset-0 z-20 flex flex-col bg-surface outline-none max-[899px]:fixed"
      ref={panel}
      tabIndex={-1}
    >
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-line px-4 py-2.5">
        <div className="min-w-0">
          <h2 className="font-mono text-sm font-semibold break-all" id="source-title">
            <span className="sr-only">Source of </span>
            <bdi>{path === undefined ? "a file" : displayText(path)}</bdi>
          </h2>
          <p aria-live="polite" className="mt-0.5 text-xs text-muted">
            {answer === undefined
              ? "Loading from GitHub..."
              : answer.kind === "ok" &&
                `${count(lines, "line")}${
                  marked === undefined || problem
                    ? ""
                    : shown === undefined
                      ? `, there is no line ${marked.startLine}`
                      : shown.startLine === shown.endLine
                        ? `, line ${shown.startLine} is marked`
                        : `, lines ${shown.startLine} to ${shown.endLine} are marked`
                }`}
          </p>
        </div>
        <div className="flex items-center gap-2 text-sm">
          {onGitHub !== undefined && (
            <a
              className="rounded-lg border border-line-strong/60 px-3 py-1.5 outline-none hover:border-accent focus-visible:ring-2 focus-visible:ring-accent"
              href={onGitHub}
              rel="noreferrer"
              target="_blank"
            >
              Open on GitHub
              <span className="sr-only"> (new tab)</span>
            </a>
          )}
          <button
            className="rounded-lg border border-line-strong/60 px-3 py-1.5 outline-none hover:border-accent focus-visible:ring-2 focus-visible:ring-accent"
            onClick={onClose}
            type="button"
          >
            Close <kbd className="ml-1 text-xs text-muted max-[899px]:hidden">Esc</kbd>
          </button>
        </div>
      </header>
      {answer?.kind === "ok" && !answer.value.matches && (
        <p className="border-b border-notice-line bg-notice px-4 py-2 text-xs" role="note">
          This is not exactly the content that was analyzed, so line numbers may be off.
        </p>
      )}
      {problem ? (
        <Problem onRetry={retry} problem={problem} />
      ) : answer?.kind === "ok" ? (
        answer.value.text === "" ? (
          <p className="p-6 text-sm text-muted">This file is empty.</p>
        ) : (
          <Code marked={marked} text={answer.value.text} />
        )
      ) : (
        <div className="flex-1" />
      )}
    </section>
  );
}
