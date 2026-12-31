import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { displayText } from "../analysis-text";
import {
  type Lines,
  type Piece,
  cut,
  gitHubUrl,
  lineCount,
  lineNumbers,
  linesWithin,
  pieces,
} from "../map/source-text";
import type { CodePlace } from "@devmirror/shared";
import { type SourceProblem, sourceProblem } from "../map/words";
import { type ProjectSource, type SourceCode, SourceError } from "./source";

/** In pixels, and the same in flow.css: the bar behind the marked lines depends on it. */
const LINE = 19;

const Pieces = ({ of }: { of: readonly Piece[] }) =>
  of.map((piece, index) =>
    typeof piece === "string" ? (
      <Fragment key={index}>{piece}</Fragment>
    ) : (
      <span className="df-unseen" key={index} title="A character that cannot be seen">
        {piece.code}
      </span>
    ),
  );

function Text({ text, marked }: { text: string; marked: Lines | undefined }) {
  const scroller = useRef<HTMLDivElement>(null);
  const lines = useMemo(() => lineCount(text), [text]);
  const numbers = useMemo(() => lineNumbers(lines), [lines]);
  const startLine = marked?.startLine;
  const endLine = marked?.endLine;
  const own = useMemo(
    () =>
      startLine === undefined || endLine === undefined
        ? undefined
        : linesWithin({ startLine, endLine }, lines),
    [startLine, endLine, lines],
  );
  const parts = useMemo(() => cut(text, own).map(pieces), [text, own]);

  // A little above them, so that it is seen where they stand.
  useEffect(() => {
    if (scroller.current && own) scroller.current.scrollTop = (own.startLine - 3) * LINE;
  }, [own]);

  return (
    <div aria-label="Code" className="df-code" ref={scroller} role="group" tabIndex={0}>
      <div className="relative flex min-w-max">
        {own && (
          <div
            aria-hidden="true"
            className="df-marked"
            style={{
              top: (own.startLine - 1) * LINE,
              height: (own.endLine - own.startLine + 1) * LINE,
            }}
          />
        )}
        <pre aria-hidden="true" className="df-numbers">
          {numbers}
        </pre>
        <pre className="df-text" dir="ltr">
          <Pieces of={parts[0] ?? []} />
          {(parts[1]?.length ?? 0) > 0 && (
            <mark>
              <Pieces of={parts[1] ?? []} />
            </mark>
          )}
          <Pieces of={parts[2] ?? []} />
        </pre>
      </div>
    </div>
  );
}

/** "server/app.ts:12–20" */
const placeWords = ({ endLine, path, startLine }: CodePlace) =>
  `${displayText(path)}:${startLine}${endLine > startLine ? `–${endLine}` : ""}`;

type Loaded =
  { kind: "ok"; code: SourceCode } | { kind: "none" } | { kind: "failed"; problem: SourceProblem };

/** The real code of one place, or of a whole file, as plain text. */
export function CodeView({
  source,
  place,
  commitSha,
  isWhole = false,
}: {
  source: ProjectSource;
  place: CodePlace;
  commitSha: string;
  /** The file is meant, no lines of it. */
  isWhole?: boolean;
}) {
  const [answer, setAnswer] = useState<{ of: string; loaded: Loaded } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const { fileId, path } = place;
  const own = `${attempt} ${path}`;

  useEffect(() => {
    let isOld = false;
    source.code({ fileId, path }).then(
      (code) => {
        if (isOld) return;
        setAnswer({ of: own, loaded: code === null ? { kind: "none" } : { kind: "ok", code } });
      },
      (error: unknown) => {
        if (isOld) return;
        const { code, retryAt } = error instanceof SourceError ? error : new SourceError();
        setAnswer({
          of: own,
          loaded: { kind: "failed", problem: sourceProblem({ code, retryAt }) },
        });
      },
    );
    return () => {
      isOld = true;
    };
  }, [source, fileId, path, own]);

  // The example says where it is written. It does not have the code itself.
  if (source.example) return <p className="dp-path">{placeWords(place)}</p>;

  const loaded = answer?.of === own ? answer.loaded : undefined;
  const link =
    source.repository === null
      ? undefined
      : gitHubUrl({ repository: source.repository, commitSha, path }, isWhole ? undefined : place);
  return (
    <div className="df-source">
      <p className="df-source-head">
        <span className="dp-path">{isWhole ? displayText(path) : placeWords(place)}</span>
        {link !== undefined && (
          <a className="dp-small" href={link} rel="noreferrer" target="_blank">
            Open on GitHub
            <span className="sr-only"> (new tab)</span>
          </a>
        )}
      </p>
      {loaded?.kind === "ok" ? (
        <>
          {!loaded.code.matches && (
            <p className="df-code-note">
              This is not the text that was analyzed. The lines may be other ones.
            </p>
          )}
          <Text marked={isWhole ? undefined : place} text={loaded.code.text} />
        </>
      ) : (
        <div className="df-code df-code-empty" role="status">
          {loaded === undefined && "Loading the code..."}
          {loaded?.kind === "none" && "This file is not in the sample data."}
          {loaded?.kind === "failed" && (
            <span>
              The code could not be loaded. {loaded.problem.text}{" "}
              {loaded.problem.retry && (
                <button className="dp-small" onClick={() => setAttempt(attempt + 1)} type="button">
                  Try again
                </button>
              )}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
