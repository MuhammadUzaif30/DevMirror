import { type ReactNode, useEffect, useMemo, useState } from "react";
import type { AnalysisRun } from "@devmirror/shared";
import {
  displayText,
  failureMessage,
  isActive,
  requestErrorMessage,
  statusText,
} from "../analysis-text";
import { Link } from "../Link";
import { mapPath } from "../map/address";
import { HOME_PATH, navigate } from "../navigation";
import { projectPath } from "./address";
import { apiSource, ask } from "./api-source";
import { LoadFailure, Notice } from "./Notice";
import ProjectPage from "./ProjectPage";
import { SourceError } from "./source";
import "./project.css";

const POLL_INTERVAL_MS = 2_000;

export interface Account {
  displayName: string;
  onSignOut: () => void;
  signOutFailed: boolean;
}

/** An analysis of the user (/project/<analysis ID>): the project, or why there is none yet. */
export default function AnalysisPage({ runId, account }: { runId: string; account: Account }) {
  const [run, setRun] = useState<AnalysisRun>();
  const [error, setError] = useState<SourceError>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const over = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      ask<AnalysisRun>(`/api/v1/analysis/${runId}`, { signal: over.signal }).then(
        (found) => {
          if (over.signal.aborted) return;
          setError(undefined);
          setRun(found);
          // It opens on its own as soon as it is finished.
          if (isActive(found)) timer = setTimeout(load, POLL_INTERVAL_MS);
        },
        (reason: unknown) => {
          if (over.signal.aborted) return;
          setError(reason instanceof SourceError ? reason : new SourceError());
        },
      );
    };
    load();
    return () => {
      over.abort();
      clearTimeout(timer);
    };
  }, [runId, attempt]);

  const name = run?.name;
  useEffect(() => {
    if (name !== undefined) document.title = `${displayText(name)} · DevMirror`;
    return () => {
      document.title = "DevMirror";
    };
  }, [name]);

  const isDone = run?.status === "COMPLETED";
  const source = useMemo(
    () => (run && isDone && run.summary?.flows ? apiSource(run) : undefined),
    [run, isDone],
  );
  const menu = (
    <>
      {isDone && (
        <Link className="dp-button" to={mapPath(runId)}>
          Folder map
        </Link>
      )}
      <Link className="dp-button" to={HOME_PATH}>
        Your analyses
      </Link>
      <button
        className="dp-button"
        onClick={account.onSignOut}
        title={`Signed in as ${displayText(account.displayName)}`}
        type="button"
      >
        Sign out
      </button>
      {account.signOutFailed && <p role="alert">Sign-out failed. Please try again.</p>}
    </>
  );
  const folderMap = (
    <Link className="dp-button dp-strong" to={mapPath(runId)}>
      Open the folder map
    </Link>
  );

  if (source) return <ProjectPage folderMap={folderMap} menu={menu} source={source} />;

  const content = (): ReactNode => {
    if (error) {
      const retry = () => {
        setError(undefined);
        setAttempt(attempt + 1);
      };
      return <LoadFailure error={error} menu={menu} name={name} onRetry={retry} />;
    }
    if (!run) {
      return (
        <p className="m-auto text-muted" role="status">
          Loading the project...
        </p>
      );
    }
    if (isActive(run)) {
      return (
        <Notice menu={menu} name={name} title="This project is being analyzed">
          <p className="text-muted" role="status">
            {statusText(run)}. It opens here as soon as it is ready.
          </p>
        </Notice>
      );
    }
    if (!isDone) {
      return (
        <Notice
          menu={menu}
          name={name}
          title={
            run.status === "FAILED" ? "The analysis did not work" : "The analysis was cancelled"
          }
        >
          {run.status === "FAILED" && <p className="text-muted">{failureMessage(run)}</p>}
        </Notice>
      );
    }
    return (
      <Notice
        menu={menu}
        name={name}
        title="This analysis was made by an older version of DevMirror"
      >
        <p className="text-muted">
          It does not know yet how the project works together. Analyze it again to see that. The
          folder map works as before.
        </p>
        <AnalyzeAgain name={run.name} />
        {folderMap}
      </Notice>
    );
  };
  return <div className="dm-project">{content()}</div>;
}

/** The latest commit, with this version of DevMirror. */
function AnalyzeAgain({ name }: { name: string }) {
  const [isBusy, setIsBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const start = async () => {
    setIsBusy(true);
    setProblem(null);
    try {
      const { id } = await ask<{ id: string }>("/api/v1/repositories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      navigate(projectPath(id));
    } catch (error) {
      const { code, retryAt } = error instanceof SourceError ? error : new SourceError();
      setProblem(requestErrorMessage(code, retryAt));
      setIsBusy(false);
    }
  };
  return (
    <>
      <button
        className="dp-button dp-strong"
        disabled={isBusy}
        onClick={() => void start()}
        type="button"
      >
        Analyze again
      </button>
      {problem !== null && <p role="alert">{problem}</p>}
    </>
  );
}
