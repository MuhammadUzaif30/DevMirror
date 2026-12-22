import type {
  AnalysisFile,
  AnalysisFilesResponse,
  AnalysisRun,
  AnalysisRunsResponse,
} from "@devmirror/shared";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import {
  displayPath,
  failureMessage,
  requestErrorMessage,
  statusText,
  warnings,
} from "./analysis-text";
import { apiFetch } from "./api";

export const POLL_INTERVAL_MS = 2_000;
export const REQUEST_TIMEOUT_MS = 15_000;

const isActive = (run: AnalysisRun) =>
  run.status === "PENDING" || run.status === "QUEUED" || run.status === "RUNNING";

const buttonClass =
  "rounded-xl border border-slate-700 px-3 py-1.5 text-sm font-medium hover:border-cyan-400 disabled:opacity-50";

/** Sends a state-changing request; returns a message if it failed. */
async function send(method: "POST" | "DELETE", path: string, body = {}): Promise<string | null> {
  try {
    const response = await apiFetch(path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (response.ok) {
      return null;
    }

    const answer = (await response.json()) as { error?: { code?: unknown; retryAt?: unknown } };
    return requestErrorMessage(answer.error?.code, answer.error?.retryAt);
  } catch {
    return requestErrorMessage(undefined);
  }
}

/** Undefined if the list could not be loaded. */
async function loadRuns(): Promise<AnalysisRun[] | undefined> {
  try {
    const response = await apiFetch("/api/v1/analysis", {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    return response.ok ? ((await response.json()) as AnalysisRunsResponse).runs : undefined;
  } catch {
    return undefined;
  }
}

function Files({ run }: { run: AnalysisRun }) {
  const [page, setPage] = useState(1);
  const [answer, setAnswer] = useState<{ page: number; files: AnalysisFile[] | "failed" }>();
  const pages = Math.max(1, Math.ceil((run.summary?.files ?? 0) / 100));

  useEffect(() => {
    const controller = new AbortController();
    // Ends with the page or, if the answer never comes, with an error message.
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);

    void apiFetch(`/api/v1/analysis/${run.id}/files?page=${page}`, { signal })
      .then(async (response) => {
        const files = response.ok
          ? ((await response.json()) as AnalysisFilesResponse).files
          : "failed";

        if (!controller.signal.aborted) {
          setAnswer({ page, files });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setAnswer({ page, files: "failed" });
        }
      });

    return () => controller.abort();
  }, [run.id, page]);

  // The rows of another page are never shown under this page's number.
  const files = answer?.page === page ? answer.files : undefined;

  return (
    <div className="mt-4 overflow-x-auto">
      {files === undefined ? (
        <p className="text-sm text-slate-400">Loading files...</p>
      ) : files === "failed" ? (
        <p className="text-sm text-rose-300" role="alert">
          The files could not be loaded.
        </p>
      ) : (
        <table className="w-full text-left text-sm">
          <thead className="text-slate-400">
            <tr>
              <th className="py-1 pr-4 font-medium">Path</th>
              <th className="py-1 pr-4 font-medium">Language</th>
              <th className="py-1 pr-4 text-right font-medium">Lines</th>
              <th className="py-1 text-right font-medium">Bytes</th>
            </tr>
          </thead>
          <tbody>
            {files.map((file) => (
              <tr className="border-t border-slate-800" key={file.path}>
                <td className="py-1 pr-4 font-mono break-all">
                  <bdi className="whitespace-pre-wrap">{displayPath(file.path)}</bdi>
                  {file.generated && <span className="ml-2 text-slate-400">(generated)</span>}
                </td>
                <td className="py-1 pr-4">{file.language ?? "-"}</td>
                <td className="py-1 pr-4 text-right">{file.lineCount.toLocaleString()}</td>
                <td className="py-1 text-right">{file.sizeBytes.toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {pages > 1 && (
        <div className="mt-3 flex items-center gap-3 text-sm">
          <button
            className={buttonClass}
            disabled={page <= 1}
            onClick={() => setPage(page - 1)}
            type="button"
          >
            Previous
          </button>
          <span>
            Page {page} of {pages}
          </span>
          <button
            className={buttonClass}
            disabled={page >= pages}
            onClick={() => setPage(page + 1)}
            type="button"
          >
            Next
          </button>
        </div>
      )}
    </div>
  );
}

function Run({
  run,
  open,
  busy,
  onToggle,
  onAction,
}: {
  run: AnalysisRun;
  open: boolean;
  /** Another request is on its way. */
  busy: boolean;
  onToggle: () => void;
  onAction: (method: "POST" | "DELETE", path: string) => void;
}) {
  const { summary, repositoryId } = run;

  return (
    <li className="rounded-2xl border border-slate-700 bg-slate-950/80 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="font-medium break-all">{run.name}</p>
          <p className="mt-1 text-sm text-slate-400">
            {statusText(run)}
            {run.commitSha !== null && (
              <>
                {" "}
                at commit <code>{run.commitSha.slice(0, 12)}</code>
              </>
            )}
          </p>
        </div>
        <div className="flex gap-2">
          {isActive(run) && (
            <button
              className={buttonClass}
              disabled={busy || run.cancelRequested}
              onClick={() => onAction("POST", `/api/v1/analysis/${run.id}/cancel`)}
              type="button"
            >
              Cancel
            </button>
          )}
          {run.status === "COMPLETED" && (
            <button aria-expanded={open} className={buttonClass} onClick={onToggle} type="button">
              {open ? "Hide files" : "Show files"}
            </button>
          )}
          {!isActive(run) && repositoryId !== null && (
            <button
              className={buttonClass}
              disabled={busy}
              onClick={() => {
                if (window.confirm(`Delete ${run.name} and all its analyses?`)) {
                  onAction("DELETE", `/api/v1/repositories/${repositoryId}`);
                }
              }}
              type="button"
            >
              Delete repository
            </button>
          )}
        </div>
      </div>
      {run.status === "FAILED" && (
        <p className="mt-3 text-sm text-rose-300">{failureMessage(run)}</p>
      )}
      {summary !== null && (
        <>
          <p className="mt-3 text-sm">
            {summary.files.toLocaleString()} files, {summary.directories.toLocaleString()} folders
          </p>
          <ul className="mt-1 text-sm text-slate-400">
            {warnings(summary).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </>
      )}
      {open && <Files run={run} />}
    </li>
  );
}

/** Submit a public repository, follow its analysis and look at the result. */
export function Analyses() {
  const [runs, setRuns] = useState<AnalysisRun[]>();
  const [listFailed, setListFailed] = useState(false);
  const [name, setName] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [openId, setOpenId] = useState<string>();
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

  async function act(method: "POST" | "DELETE", path: string, body?: object): Promise<void> {
    setSending(true);
    const failure = await send(method, path, body);
    setProblem(failure);

    if (failure === null && body !== undefined) {
      // Text typed while the request was under way is kept.
      setName((current) => (current === name ? "" : current));
    }

    // Until the list is current, a second click could hit a deleted entry.
    await refresh();
    setSending(false);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void act("POST", "/api/v1/repositories", { name: name.trim() });
  }

  return (
    <section aria-labelledby="analyses-title">
      <h2 className="text-2xl font-semibold" id="analyses-title">
        Analyze a public GitHub repository
      </h2>
      <form className="mt-5 flex flex-wrap gap-3" onSubmit={submit}>
        <input
          aria-label="Repository (owner/name)"
          autoComplete="off"
          className="min-w-64 flex-1 rounded-xl border border-slate-700 bg-slate-950 px-4 py-2"
          maxLength={140}
          onChange={(event) => setName(event.target.value)}
          placeholder="owner/name"
          spellCheck={false}
          value={name}
        />
        <button
          className="rounded-xl bg-cyan-400 px-5 py-2 font-medium text-slate-950 disabled:opacity-50"
          disabled={sending || name.trim() === ""}
          type="submit"
        >
          Analyze
        </button>
      </form>
      {problem !== null && (
        <p className="mt-3 text-sm text-rose-300" role="alert">
          {problem}
        </p>
      )}
      {listFailed && (
        <p className="mt-3 text-sm text-rose-300" role="alert">
          Your analyses could not be loaded. Trying again...
        </p>
      )}
      {runs?.length === 0 && <p className="mt-5 text-slate-400">No analyses yet.</p>}
      <ul className="mt-5 flex flex-col gap-4">
        {runs?.map((run) => (
          <Run
            busy={sending}
            key={run.id}
            onAction={(method, path) => void act(method, path)}
            onToggle={() => setOpenId(openId === run.id ? undefined : run.id)}
            open={openId === run.id}
            run={run}
          />
        ))}
      </ul>
    </section>
  );
}
