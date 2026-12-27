import type {
  AnalysisFile,
  AnalysisFilesResponse,
  AnalysisRelationsResponse,
  AnalysisRun,
  AnalysisRunsResponse,
  AnalysisSymbolsResponse,
} from "@devmirror/shared";
import { type FormEvent, Fragment, useCallback, useEffect, useRef, useState } from "react";
import {
  BEFORE_RELATIONS,
  count,
  displayText,
  failureMessage,
  isActive,
  lineRange,
  mayHaveSymbols,
  parseSummary,
  parseText,
  relationNote,
  relationSummary,
  requestErrorMessage,
  statusText,
  unresolvedLines,
  warnings,
} from "./analysis-text";
import { apiFetch } from "./api";
import { mapPath } from "./map/address";
import { Link } from "./Link";
import { projectPath } from "./project/address";

export const POLL_INTERVAL_MS = 2_000;
export const REQUEST_TIMEOUT_MS = 15_000;

const buttonClass =
  "rounded-full border border-line-strong px-4 py-1.5 text-sm font-medium outline-none hover:border-accent focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50";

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

/**
 * One page of a list. "failed" if it could not be loaded, undefined while it
 * loads: the rows of another page are never shown under this page's number.
 */
function usePage<T>(path: string, page: number): T | "failed" | undefined {
  const url = `${path}page=${page}`;
  const [answer, setAnswer] = useState<{ url: string; content: T | "failed" }>();

  useEffect(() => {
    const controller = new AbortController();
    // Ends with the page or, if the answer never comes, with an error message.
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);

    void apiFetch(url, { signal })
      .then(async (response) => {
        const content = response.ok ? ((await response.json()) as T) : "failed";

        if (!controller.signal.aborted) {
          setAnswer({ url, content });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setAnswer({ url, content: "failed" });
        }
      });

    return () => controller.abort();
  }, [url]);

  return answer?.url === url ? answer.content : undefined;
}

/** Nothing for a single page. `of` tells the buttons of two lists apart. */
function Pages({
  page,
  pages,
  of,
  onPage,
}: {
  page: number;
  pages: number;
  of: string;
  onPage: (page: number) => void;
}) {
  return (
    pages > 1 && (
      <div className="mt-3 flex items-center gap-3 text-sm">
        <button
          aria-label={`Previous page of ${of}`}
          className={buttonClass}
          disabled={page <= 1}
          onClick={() => onPage(page - 1)}
          type="button"
        >
          Previous
        </button>
        <span>
          Page {page} of {pages}
        </span>
        <button
          aria-label={`Next page of ${of}`}
          className={buttonClass}
          disabled={page >= pages}
          onClick={() => onPage(page + 1)}
          type="button"
        >
          Next
        </button>
      </div>
    )
  );
}

function SymbolList({ run, file }: { run: AnalysisRun; file: AnalysisFile }) {
  const [page, setPage] = useState(1);
  const answer = usePage<AnalysisSymbolsResponse>(
    `/api/v1/analysis/${run.id}/symbols?file=${file.id}&`,
    page,
  );
  const [total, setTotal] = useState(0);

  // Kept while another page loads, so that its buttons stay in place.
  if (answer !== undefined && answer !== "failed" && answer.total !== total) {
    setTotal(answer.total);
  }

  return (
    <>
      {answer === undefined ? (
        <p className="mt-2 text-muted">Loading symbols...</p>
      ) : answer === "failed" ? (
        <p className="mt-2 text-danger" role="alert">
          The symbols could not be loaded.
        </p>
      ) : answer.total === 0 ? (
        <p className="mt-2">No symbols detected</p>
      ) : (
        <>
          <p className="mt-2">{count(answer.total, "symbol")} detected</p>
          <table className="mt-2 w-full text-left">
            <thead className="text-muted">
              <tr>
                <th className="py-1 pr-4 font-medium">Symbol</th>
                <th className="py-1 pr-4 font-medium">Kind</th>
                <th className="py-1 pr-4 font-medium">Exported</th>
                <th className="py-1 text-right font-medium">Lines</th>
              </tr>
            </thead>
            <tbody>
              {answer.symbols.map((symbol, index) => (
                // Two symbols of a file may be equal in everything shown.
                <tr className="border-t border-line" key={index}>
                  <td className="py-1 pr-4 font-mono break-all">
                    <bdi>{displayText(symbol.qualifiedName)}</bdi>
                  </td>
                  <td className="py-1 pr-4">{symbol.kind.replace("_", " ")}</td>
                  <td className="py-1 pr-4">{symbol.exported ? "yes" : "-"}</td>
                  <td className="py-1 text-right whitespace-nowrap">{lineRange(symbol)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      <Pages of="symbols" onPage={setPage} page={page} pages={Math.ceil(total / 100)} />
    </>
  );
}

/** The files and packages that a file imports, or the files that import it. */
function Imports({
  run,
  file,
  direction,
}: {
  run: AnalysisRun;
  file: AnalysisFile;
  direction: "in" | "out";
}) {
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const answer = usePage<AnalysisRelationsResponse>(
    `/api/v1/analysis/${run.id}/relations?file=${file.id}&direction=${direction}&type=IMPORTS,RE_EXPORTS&`,
    page,
  );
  const title = direction === "out" ? "Imports" : "Used by";
  const titleId = `${file.id}-${direction}`;

  if (answer !== undefined && answer !== "failed" && answer.total !== total) {
    setTotal(answer.total);
  }

  return (
    <section aria-labelledby={titleId} className="mt-4">
      <h4 className="font-medium" id={titleId}>
        {title}
      </h4>
      {answer === undefined ? (
        <p className="mt-1 text-muted">Loading...</p>
      ) : answer === "failed" ? (
        <p className="mt-1 text-danger" role="alert">
          {direction === "out"
            ? "The imports could not be loaded."
            : "The files that use this one could not be loaded."}
        </p>
      ) : answer.total === 0 ? (
        <p className="mt-1 text-muted">
          {direction === "out" ? "No imports detected" : "No imports of this file detected"}
        </p>
      ) : (
        <ul className="mt-1">
          {answer.relations.map((relation, index) => {
            const { source, target, evidence } = relation;
            const name =
              direction === "in"
                ? source.path
                : target.kind === "package"
                  ? target.name
                  : target.path;
            return (
              <li className="border-t border-line py-1" key={index}>
                <bdi className="font-mono break-all whitespace-pre-wrap">{displayText(name)}</bdi>{" "}
                <span className="text-muted">
                  {direction === "out" && target.kind === "package" && "external, "}
                  {relationNote(relation)}, line {lineRange(evidence)}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <Pages
        of={direction === "out" ? "imports" : "files that use this one"}
        onPage={setPage}
        page={page}
        pages={Math.ceil(total / 100)}
      />
    </section>
  );
}

function FileDetails({ run, file }: { run: AnalysisRun; file: AnalysisFile }) {
  const unresolved = unresolvedLines(file.referenceCounts ?? {});

  return (
    <div className="border-l-2 border-notice-line bg-notice py-2 pl-4">
      <p className="text-muted">{parseText(file, run)}</p>
      {mayHaveSymbols(file) && <SymbolList file={file} run={run} />}
      {run.summary?.relations === undefined ? (
        <p className="mt-2 text-muted">{BEFORE_RELATIONS}</p>
      ) : (
        <>
          {file.referenceStatus !== null && <Imports direction="out" file={file} run={run} />}
          <Imports direction="in" file={file} run={run} />
          {unresolved.length > 0 && (
            <>
              <h4 className="mt-4 font-medium">Not resolved in this file</h4>
              <ul className="mt-1 text-muted">
                {unresolved.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </div>
  );
}

function Files({ run }: { run: AnalysisRun }) {
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState<string>();
  const pages = Math.max(1, Math.ceil((run.summary?.files ?? 0) / 100));
  const answer = usePage<AnalysisFilesResponse>(`/api/v1/analysis/${run.id}/files?`, page);

  return (
    <div className="mt-4 overflow-x-auto">
      {answer === undefined ? (
        <p className="text-sm text-muted">Loading files...</p>
      ) : answer === "failed" ? (
        <p className="text-sm text-danger" role="alert">
          The files could not be loaded.
        </p>
      ) : (
        <table className="w-full text-left text-sm">
          <thead className="text-muted">
            <tr>
              <th className="py-1 pr-4 font-medium">Path</th>
              <th className="py-1 pr-4 font-medium">Language</th>
              <th className="py-1 pr-4 text-right font-medium">Lines</th>
              <th className="py-1 text-right font-medium">Bytes</th>
            </tr>
          </thead>
          <tbody>
            {answer.files.map((file) => (
              <Fragment key={file.id}>
                <tr className="border-t border-line">
                  <td className="py-1 pr-4 font-mono break-all">
                    <button
                      aria-expanded={openId === file.id}
                      className="text-left underline decoration-line-strong underline-offset-4 hover:decoration-accent"
                      onClick={() => setOpenId(openId === file.id ? undefined : file.id)}
                      type="button"
                    >
                      <bdi className="whitespace-pre-wrap">{displayText(file.path)}</bdi>
                    </button>
                    {file.generated && <span className="ml-2 text-muted">(generated)</span>}
                  </td>
                  <td className="py-1 pr-4">{file.language ?? "-"}</td>
                  <td className="py-1 pr-4 text-right">{file.lineCount.toLocaleString()}</td>
                  <td className="py-1 text-right">{file.sizeBytes.toLocaleString()}</td>
                </tr>
                {openId === file.id && (
                  <tr>
                    <td className="pb-3" colSpan={4}>
                      <FileDetails file={file} run={run} />
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      )}
      <Pages of="files" onPage={setPage} page={page} pages={pages} />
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
    <li className="border-t border-line py-7">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xl font-semibold tracking-[-0.01em] break-all">{run.name}</p>
          <p className="mt-1 text-sm text-muted">
            {statusText(run)}
            {run.commitSha !== null && (
              <>
                {" "}
                at commit <code>{run.commitSha.slice(0, 12)}</code>
              </>
            )}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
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
            <Link
              aria-label={`Open ${run.name}`}
              className="rounded-full bg-accent px-4 py-1.5 text-sm font-medium text-on-accent outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
              to={projectPath(run.id)}
            >
              Open project
            </Link>
          )}
          {run.status === "COMPLETED" && (
            <Link
              aria-label={`Folder map of ${run.name}`}
              className={buttonClass}
              to={mapPath(run.id)}
            >
              Folder map
            </Link>
          )}
          {run.status === "COMPLETED" && (
            <button aria-expanded={open} className={buttonClass} onClick={onToggle} type="button">
              {open ? "Hide files" : "Show files"}
            </button>
          )}
          {run.retryable && (
            <button
              className={buttonClass}
              disabled={busy}
              onClick={() => onAction("POST", `/api/v1/analysis/${run.id}/again`)}
              title="Analyzes the same commit again. This result stays until the new one is complete."
              type="button"
            >
              Analyze again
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
      {run.status === "FAILED" && <p className="mt-3 text-sm text-danger">{failureMessage(run)}</p>}
      {summary !== null && (
        <>
          <p className="mt-3 text-sm">
            {summary.files.toLocaleString()} files, {summary.directories.toLocaleString()} folders
          </p>
          <ul className="mt-1 text-sm text-muted">
            {warnings(summary).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <ul className="mt-3 gap-x-10 text-sm leading-6 text-muted sm:columns-2">
            {[...parseSummary(summary), ...relationSummary(summary)].map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          {run.retryable && (
            <p className="mt-2 text-sm text-muted">
              A limit left something out. Analyzing the same commit again may find more, and counts
              toward the 10 analyses in 24 hours. This result stays until the new one is complete.
            </p>
          )}
        </>
      )}
      {open && <Files key={run.resultId} run={run} />}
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
    <section aria-labelledby="analyses-title" className="mt-12">
      <h2 className="text-lg font-semibold" id="analyses-title">
        Analyze a public GitHub repository
      </h2>
      <form
        className="mt-4 flex max-w-xl items-center gap-2 rounded-full border border-line-strong bg-surface p-1.5 shadow-float focus-within:border-accent"
        onSubmit={submit}
      >
        <input
          aria-label="Repository (owner/name)"
          autoComplete="off"
          className="min-w-0 flex-1 bg-transparent px-4 py-2 outline-none placeholder:text-muted"
          maxLength={140}
          onChange={(event) => setName(event.target.value)}
          placeholder="owner/name"
          spellCheck={false}
          value={name}
        />
        <button
          className="rounded-full bg-accent px-5 py-2 font-medium text-on-accent outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:opacity-50"
          disabled={sending || name.trim() === ""}
          type="submit"
        >
          Analyze
        </button>
      </form>
      {problem !== null && (
        <p className="mt-3 text-sm text-danger" role="alert">
          {problem}
        </p>
      )}
      {listFailed && (
        <p className="mt-3 text-sm text-danger" role="alert">
          Your analyses could not be loaded. Trying again...
        </p>
      )}
      {runs?.length === 0 && <p className="mt-5 text-muted">No analyses yet.</p>}
      <ul className="mt-12">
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
