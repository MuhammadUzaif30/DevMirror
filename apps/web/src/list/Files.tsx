import type {
  AnalysisFile,
  AnalysisFilesResponse,
  AnalysisRelationsResponse,
  AnalysisRun,
  AnalysisSymbolsResponse,
} from "@devmirror/shared";
import { Fragment, useEffect, useState } from "react";
import {
  BEFORE_RELATIONS,
  count,
  displayText,
  lineRange,
  mayHaveSymbols,
  parseText,
  relationNote,
  unresolvedLines,
} from "../analysis-text";
import { apiFetch } from "../api";
import { REQUEST_TIMEOUT_MS } from "./ask";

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
          className="dp-button"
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
          className="dp-button"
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

export function Files({ run }: { run: AnalysisRun }) {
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
