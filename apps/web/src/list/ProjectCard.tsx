import { useEffect, useId, useRef, useState } from "react";
import type { AnalysisRun } from "@devmirror/shared";
import {
  adviceFor,
  count,
  displayText,
  failureMessage,
  isActive,
  mayWorkLater,
  statusText,
} from "../analysis-text";
import { Link } from "../Link";
import { mapPath } from "../map/address";
import { projectPath } from "../project/address";
import { ByAi } from "../project/ByAi";
import { CardMenu } from "./CardMenu";
import { Details } from "./Details";
import { Files } from "./Files";
import { projectName } from "./project-name";
import { type Project, figuresOf, hintOf } from "./projects";

export type Panel = "details" | "files";
export type Act = (method: "POST" | "DELETE", path: string, body?: object) => void;

const STAGES = [null, "FETCHING", "SCANNING", "FINALIZING"] as const;

/** What happens right now, in words, and how far it is. */
function Progress({ run, isBusy, onAct }: { run: AnalysisRun; isBusy: boolean; onAct: Act }) {
  const at = run.status === "RUNNING" ? Math.max(1, STAGES.indexOf(run.stage)) : 0;
  return (
    <div className="dl-progress">
      <p role="status">{statusText(run)}</p>
      <span aria-hidden="true" className="dl-steps">
        {[1, 2, 3].map((step) => (
          <i data-is={step < at ? "done" : step === at ? "now" : "ahead"} key={step} />
        ))}
      </span>
      <button
        className="dp-button"
        disabled={isBusy || run.cancelRequested}
        onClick={() => onAct("POST", `/api/v1/analysis/${run.id}/cancel`)}
        type="button"
      >
        Cancel
      </button>
    </div>
  );
}

/** Why it did not work, and what can be done about it. */
const Failure = ({ run, title }: { run: AnalysisRun; title: string }) => (
  <div className="dl-failure">
    <p>{title}</p>
    <p>
      {failureMessage(run)} {adviceFor(run)}
    </p>
  </div>
);

/** One repository: what it is, and the way in. */
export function ProjectCard({
  project: { run, attempt, earlier },
  panel,
  problem,
  isBusy,
  onPanel,
  onAct,
}: {
  project: Project;
  /** What is open below the card. */
  panel: Panel | null;
  /** Why the last thing that was asked of this one did not work. */
  problem: string | null;
  /** Another request is on its way. */
  isBusy: boolean;
  onPanel: (panel: Panel | null) => void;
  onAct: Act;
}) {
  const [isAsking, setIsAsking] = useState(false);
  const card = useRef<HTMLElement>(null);
  const below = useRef<HTMLElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const id = useId();

  const name = projectName(run.name);
  const title = displayText(name.title);
  const isDone = run.status === "COMPLETED";
  const isRunning = isActive(run) || (attempt !== null && isActive(attempt));
  const hint = isDone && attempt === null ? hintOf(run) : null;
  const toDots = () => card.current?.querySelector<HTMLElement>(".dl-dots")?.focus();

  useEffect(() => {
    if (isAsking) keep.current?.focus();
  }, [isAsking]);
  useEffect(() => {
    if (panel === null) return;
    below.current?.focus({ preventScroll: true });
    below.current?.scrollIntoView?.({ block: "nearest" });
  }, [panel]);

  const again = () =>
    run.retryable
      ? onAct("POST", `/api/v1/analysis/${run.id}/again`)
      : onAct("POST", "/api/v1/repositories", { name: run.name });
  const show = (wanted: Panel) => onPanel(panel === wanted ? null : wanted);
  const hidePanel = () => {
    onPanel(null);
    toDots();
  };

  return (
    <li className="dl-project">
      <article
        aria-labelledby={`${id}-name`}
        className="dl-card"
        data-is={isDone ? "done" : isActive(run) ? "running" : "over"}
        data-open={panel ?? undefined}
        ref={card}
      >
        <header>
          <h2 id={`${id}-name`} title={displayText(run.name)}>
            {title}
          </h2>
          {name.owner !== "" && <p className="dl-owner">{displayText(name.owner)}</p>}
        </header>

        {isDone ? (
          <>
            {run.project && (
              <p className="dl-about">
                {displayText(run.project.about?.text ?? run.project.sentence)}{" "}
                {run.project.about?.writtenBy === "ai" && <ByAi />}
              </p>
            )}
            <ul className="dl-figures">
              {figuresOf(run).map(({ land, noun, value }) => (
                <li data-land={land} key={land}>
                  <b>{value.toLocaleString()}</b> {value === 1 ? noun : `${noun}s`}
                </li>
              ))}
            </ul>
            {hint !== null && <p className="dl-hint">{hint}</p>}
            {attempt &&
              (isActive(attempt) ? (
                <Progress isBusy={isBusy} onAct={onAct} run={attempt} />
              ) : (
                <Failure run={attempt} title="Analyzing it again did not work" />
              ))}
          </>
        ) : isActive(run) ? (
          <Progress isBusy={isBusy} onAct={onAct} run={run} />
        ) : run.status === "FAILED" ? (
          <Failure run={run} title="The analysis did not work" />
        ) : (
          <p className="dl-hint">You cancelled this analysis.</p>
        )}

        {problem !== null && (
          <p className="dl-problem" role="alert">
            {problem}
          </p>
        )}

        {isDone && (
          <footer>
            <Link aria-label={`Open ${title}`} className="dl-main" to={projectPath(run.id)}>
              Open project
            </Link>
          </footer>
        )}
        {!isDone && !isActive(run) && mayWorkLater(run) && (
          <footer>
            <button className="dp-button" disabled={isBusy} onClick={again} type="button">
              {run.status === "FAILED" ? "Try again" : "Analyze again"}
            </button>
          </footer>
        )}

        {(isDone || (!isRunning && run.repositoryId !== null)) && !isAsking && (
          <CardMenu name={title}>
            {(close) => (
              <>
                {isDone && (
                  <>
                    <Link to={mapPath(run.id)}>Folder map</Link>
                    <button
                      aria-expanded={panel === "files"}
                      onClick={() => {
                        close();
                        toDots();
                        show("files");
                      }}
                      type="button"
                    >
                      All files
                    </button>
                    <button
                      aria-expanded={panel === "details"}
                      onClick={() => {
                        close();
                        toDots();
                        show("details");
                      }}
                      type="button"
                    >
                      Details
                    </button>
                    <button
                      disabled={isBusy || isRunning}
                      onClick={() => {
                        close();
                        toDots();
                        again();
                      }}
                      type="button"
                    >
                      Analyze again
                    </button>
                  </>
                )}
                {run.repositoryId !== null && (
                  <button
                    className="dl-delete"
                    disabled={isBusy || isRunning}
                    onClick={() => setIsAsking(true)}
                    type="button"
                  >
                    Delete
                  </button>
                )}
              </>
            )}
          </CardMenu>
        )}

        {isAsking && (
          <div
            aria-describedby={`${id}-ask`}
            aria-labelledby={`${id}-delete`}
            className="dl-ask"
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              setIsAsking(false);
              window.setTimeout(toDots);
            }}
            role="alertdialog"
          >
            <p id={`${id}-delete`}>Delete {title}?</p>
            <p id={`${id}-ask`}>
              {earlier.length > 0
                ? `All ${count(earlier.length + 1, "result")} of it are deleted.`
                : "Its result is deleted."}{" "}
              Nothing changes on GitHub.
            </p>
            <div>
              <button
                className="dp-button"
                onClick={() => {
                  setIsAsking(false);
                  window.setTimeout(toDots);
                }}
                ref={keep}
                type="button"
              >
                Keep it
              </button>
              <button
                className="dp-button dp-strong"
                disabled={isBusy}
                onClick={() => {
                  setIsAsking(false);
                  // If it does not work, the card stays.
                  window.setTimeout(toDots);
                  onAct("DELETE", `/api/v1/repositories/${run.repositoryId}`);
                }}
                type="button"
              >
                Delete
              </button>
            </div>
          </div>
        )}
      </article>

      {isDone && panel !== null && (
        <section
          aria-label={`${panel === "files" ? "All files" : "Details"} of ${title}`}
          className="dl-panel"
          onKeyDown={(event) => {
            if (event.key === "Escape") hidePanel();
          }}
          ref={below}
          tabIndex={-1}
        >
          <header>
            <h3>
              {panel === "files" ? "All files" : "Details"} <span>of {title}</span>
            </h3>
            <button className="dp-button" onClick={hidePanel} type="button">
              Close
            </button>
          </header>
          {panel === "files" ? (
            <Files key={run.resultId} run={run} />
          ) : (
            <Details earlier={earlier} run={run} />
          )}
        </section>
      )}
    </li>
  );
}
