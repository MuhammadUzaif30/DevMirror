import type { AnalysisRun } from "@devmirror/shared";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { isActive } from "../analysis-text";
import { loadRuns, send } from "./ask";
import { type Panel, ProjectCard } from "./ProjectCard";
import { projectsOf } from "./projects";
import "../project/project.css";
import "./list.css";

export const POLL_INTERVAL_MS = 2_000;

/** A small project that DevMirror can read completely. */
const EXAMPLE = "MuhammadUzaif30/thumbify";

/** Submit a public repository, follow its analysis, and open the project. */
export function Projects() {
  const [runs, setRuns] = useState<AnalysisRun[]>();
  const [listFailed, setListFailed] = useState(false);
  const [name, setName] = useState("");
  /** What did not work. Without a key it was the form, otherwise the card with this key. */
  const [problem, setProblem] = useState<{ key: string | null; text: string } | null>(null);
  const [sending, setSending] = useState(false);
  const [opened, setOpened] = useState<{ key: string; panel: Panel } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const submitButton = useRef<HTMLButtonElement>(null);
  // Answers can overtake each other: one older than what is shown is ignored.
  const requests = useRef({ sent: 0, shown: 0, waiting: 0 });

  const refresh = useCallback((): Promise<void> => {
    const state = requests.current;
    const request = (state.sent += 1);
    state.waiting += 1;

    return loadRuns().then((loaded) => {
      state.waiting -= 1;

      if (request > state.shown) {
        state.shown = request;
        setListFailed(loaded === undefined);

        if (loaded) {
          setRuns(loaded);
        }
      }
    });
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Polls only while something can still change.
  const polling = listFailed || (runs ?? []).some(isActive);

  useEffect(() => {
    if (!polling) {
      return;
    }

    const timer = setInterval(() => {
      // A slow answer is waited for, not overtaken by more requests.
      if (requests.current.waiting === 0) {
        void refresh();
      }
    }, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [polling, refresh]);

  async function act(
    key: string | null,
    method: "POST" | "DELETE",
    path: string,
    body?: object,
  ): Promise<void> {
    setSending(true);
    const failure = await send(method, path, body);
    setProblem(failure === null ? null : { key, text: failure });

    if (failure === null && key === null) {
      // Text typed while the request was under way is kept.
      setName((current) => (current === name ? "" : current));
    }

    // Until the list is current, a second click could hit a deleted entry.
    await refresh();
    setSending(false);
    // The card is gone, and with it the place where the keyboard was.
    if (failure === null && method === "DELETE") heading.current?.focus();
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void act(null, "POST", "/api/v1/repositories", { name: name.trim() });
  }

  const projects = projectsOf(runs ?? []);

  return (
    <>
      <div className="dl-top">
        <h1 ref={heading} tabIndex={-1}>
          Your projects
        </h1>
        <form onSubmit={submit}>
          <label htmlFor="dl-repository">Analyze a public GitHub repository</label>
          <div>
            <input
              autoCapitalize="off"
              autoComplete="off"
              id="dl-repository"
              maxLength={140}
              onChange={(event) => setName(event.target.value)}
              placeholder="owner/name"
              spellCheck={false}
              value={name}
            />
            <button disabled={sending || name.trim() === ""} ref={submitButton} type="submit">
              Analyze
            </button>
          </div>
          {problem !== null && problem.key === null && (
            <p className="dl-problem" role="alert">
              {problem.text}
            </p>
          )}
        </form>
      </div>
      {listFailed && (
        <p className="dl-problem" role="alert">
          Your projects could not be loaded. Trying again...
        </p>
      )}
      {runs === undefined && !listFailed && (
        <p className="dl-empty" role="status">
          Loading your projects...
        </p>
      )}
      {runs?.length === 0 && (
        <p className="dl-empty">
          Enter the owner and the name of a public GitHub repository, for example{" "}
          <button
            onClick={() => {
              setName(EXAMPLE);
              // It can be sent as soon as the button knows about the text.
              window.setTimeout(() => submitButton.current?.focus());
            }}
            type="button"
          >
            {EXAMPLE}
          </button>
          .
        </p>
      )}
      {projects.length > 0 && (
        <ul aria-label="Your projects" className="dl-list">
          {projects.map((project) => (
            <ProjectCard
              isBusy={sending}
              key={project.key}
              onAct={(method, path, body) => void act(project.key, method, path, body)}
              onPanel={(panel) => setOpened(panel === null ? null : { key: project.key, panel })}
              panel={opened?.key === project.key ? opened.panel : null}
              problem={problem?.key === project.key ? problem.text : null}
              project={project}
            />
          ))}
        </ul>
      )}
    </>
  );
}
