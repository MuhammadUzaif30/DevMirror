import type {
  AnalysisFile,
  AnalysisFilesResponse,
  AnalysisRelation,
  AnalysisRelationsResponse,
  AnalysisRoutesResponse,
  AnalysisRun,
  AnalysisSymbolsResponse,
} from "@devmirror/shared";
import { type ReactNode, useState } from "react";
import { count, displayText, mayHaveSymbols, parseText, unresolvedLines } from "../analysis-text";
import { Link } from "../Link";
import type { NavigateOptions } from "../navigation";
import { type MapAddress, formatLines, parseAddress } from "./address";
import { FolderCounts } from "./FolderCounts";
import type { Hue } from "./hues";
import { Icon } from "./icons";
import { type Loader, useLoaded } from "./loader";
import { folderOf, nameOf } from "./model";
import type { Lines } from "./source-text";
import { packageNote, relationWords, unresolvedText } from "./words";

const PER_PAGE = 100;
const linkClass =
  "rounded text-accent underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent";
const buttonClass =
  "rounded-lg border border-line-strong px-3 py-1.5 text-sm font-medium outline-none hover:border-accent focus-visible:ring-2 focus-visible:ring-accent";

/** The other files that this one is connected with. */
export interface Ends {
  usedBy: readonly { name: string; path: string; hue: Hue }[];
  uses: readonly { name: string; path: string; hue: Hue }[];
  /** The folder whose folders have the colors. */
  top: string;
}

function EndsRow({ title, ends, top }: { title: string; ends: Ends["uses"]; top: string }) {
  return (
    <div className="dm-card-row">
      <dt className="font-medium">
        {title} {ends.length.toLocaleString()}
      </dt>
      <dd className="flex min-w-0 flex-wrap gap-x-3">
        {ends.length === 0 && <span className="text-muted">nothing found</span>}
        {ends.length > 0 && ends.length <= 3 ? (
          ends.map(({ name, hue }, index) => (
            <span className={`dm-key hue-${hue}`} key={index}>
              <bdi className="truncate">{displayText(name)}</bdi>
            </span>
          ))
        ) : (
          <FolderCounts all={ends} top={top} />
        )}
      </dd>
    </div>
  );
}

type HrefOf = (change: Partial<MapAddress>) => string;

/** One part of the details, a page of up to 100 at a time. */
function Section<T extends { total: number }>({
  title,
  url,
  loader,
  empty,
  unit,
  children,
}: {
  title: string;
  /** What is counted, if it is not what the title says. */
  unit?: string;
  /** Without a page. */
  url: string;
  loader: Loader;
  /** Undefined: the section is there only if it has something. */
  empty: string | undefined;
  children: (answer: T) => ReactNode;
}) {
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState<number>();
  const [answer, retry] = useLoaded<T>(loader, `${url}&page=${page}`);
  const pages = Math.ceil((total ?? 0) / PER_PAGE);

  // Kept while another page loads, so that its buttons stay in place.
  if (answer?.kind === "ok" && answer.value.total !== total) {
    setTotal(answer.value.total);
  }

  if (empty === undefined && answer?.kind !== "error" && !total) {
    return null;
  }

  return (
    <section aria-label={title}>
      <h3 className="font-medium">
        {title}
        {total !== undefined && total > 0 && (
          <span className="ml-1.5 font-normal text-muted">
            {unit === undefined ? total.toLocaleString() : count(total, unit)}
          </span>
        )}
      </h3>
      {answer === undefined ? (
        <p className="mt-1 text-muted">Loading...</p>
      ) : answer.kind === "error" ? (
        <p className="mt-1 text-danger" role="alert">
          Could not be loaded.{" "}
          <button className="text-accent underline" onClick={retry} type="button">
            Try again
          </button>
        </p>
      ) : answer.value.total === 0 ? (
        <p className="mt-1 text-muted">{empty}</p>
      ) : (
        children(answer.value)
      )}
      {pages > 1 && (
        <div className="mt-2 flex items-center gap-2 text-xs">
          <button
            aria-label={`Previous page of ${title}`}
            className={buttonClass}
            disabled={page <= 1}
            onClick={() => setPage(page - 1)}
            type="button"
          >
            Previous
          </button>
          <span>
            {page} of {pages}
          </span>
          <button
            aria-label={`Next page of ${title}`}
            className={buttonClass}
            disabled={page >= pages}
            onClick={() => setPage(page + 1)}
            type="button"
          >
            Next
          </button>
        </div>
      )}
    </section>
  );
}

/** Another reference takes the place of the open one: Back then closes the source. */
const overTheMap = (): NavigateOptions => ({
  overlay: true,
  replace: parseAddress(window.location.search).source !== undefined,
});

function SourceLink({ file, lines, hrefOf }: { file: string; lines: Lines; hrefOf: HrefOf }) {
  return (
    <Link
      className={`${linkClass} whitespace-nowrap underline decoration-accent/50 hover:decoration-accent`}
      how={overTheMap}
      to={hrefOf({ source: { file, lines } })}
    >
      {lines.startLine === lines.endLine ? "line" : "lines"} {formatLines(lines)}
    </Link>
  );
}

interface Group {
  key: string;
  /** Undefined: an external package. */
  file: { id: string; path: string } | undefined;
  name: string;
  relations: AnalysisRelation[];
}

/**
 * The same file or package once, with everything that connects it. What the file
 * does within itself comes last: it is no answer to "what uses it".
 */
function grouped(
  relations: readonly AnalysisRelation[],
  direction: "in" | "out",
  fileId: string,
): Group[] {
  const groups = new Map<string, Group>();

  for (const relation of relations) {
    const { source, target } = relation;
    const end = direction === "in" ? source : target.kind === "file" ? target : undefined;
    const name = end?.path ?? (target.kind === "package" ? target.name : "");
    const key = `${end ? "file" : target.kind} ${name}`;
    const group = groups.get(key) ?? {
      key,
      file: end && { id: end.fileId, path: end.path },
      name,
      relations: [],
    };
    group.relations.push(relation);
    groups.set(key, group);
  }

  const all = [...groups.values()];
  const isSelf = ({ file }: Group) => file?.id === fileId;
  return [...all.filter((group) => !isSelf(group)), ...all.filter(isSelf)];
}

/** "calls save, 3 times, inferred" */
function RelationText({ relation }: { relation: AnalysisRelation }) {
  const { verb, name, note } = relationWords(relation);
  return (
    <>
      {verb}
      {name !== "" && (
        <>
          {" "}
          <bdi>{name}</bdi>
        </>
      )}
      {verb !== "" && ", "}
      {note}
    </>
  );
}

function Groups({
  groups,
  fileId,
  hrefOf,
}: {
  groups: readonly Group[];
  /** The file that the details are about. */
  fileId: string;
  hrefOf: HrefOf;
}) {
  return (
    <ul className="mt-1 space-y-1">
      {groups.map(({ key, file, name, relations }) => (
        <li key={key}>
          {file?.id === fileId ? (
            <span className="text-muted">Within this file</span>
          ) : file ? (
            <Link
              className={`${linkClass} leading-6 break-all`}
              to={hrefOf({
                within: folderOf(file.path),
                file: file.id,
                reach: false,
                around: undefined,
                source: undefined,
              })}
            >
              <bdi>{displayText(name)}</bdi>
            </Link>
          ) : (
            <bdi className="break-all">{displayText(name)}</bdi>
          )}
          <ul className="text-xs leading-6 text-muted">
            {relations.map((relation, index) => (
              <li className="break-words" key={index}>
                <SourceLink
                  file={relation.evidence.fileId}
                  hrefOf={hrefOf}
                  lines={relation.evidence}
                />
                {": "}
                <RelationText relation={relation} />
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

/** One line for each package, so that what comes after it is not far away. */
function Packages({ groups, hrefOf }: { groups: readonly Group[]; hrefOf: HrefOf }) {
  return (
    <ul className="mt-1 leading-6">
      {groups.map(({ key, name, relations }) => (
        <li className="flex items-baseline justify-between gap-3" key={key}>
          <bdi className="min-w-24 break-words">{displayText(name)}</bdi>
          <span className="flex min-w-0 flex-wrap justify-end gap-x-1 text-xs text-muted">
            {relations.map((relation, index) => {
              const note = packageNote(relation);
              return (
                <span className="whitespace-nowrap" key={index}>
                  <SourceLink
                    file={relation.evidence.fileId}
                    hrefOf={hrefOf}
                    lines={relation.evidence}
                  />
                  {note !== "" && ` (${note})`}
                  {index < relations.length - 1 && ","}
                </span>
              );
            })}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Relations({
  title,
  empty,
  url,
  fileId,
  direction,
  types,
  loader,
  hrefOf,
}: {
  title: string;
  empty: string;
  url: string;
  fileId: string;
  direction: "in" | "out";
  types: string;
  loader: Loader;
  hrefOf: HrefOf;
}) {
  return (
    <Section<AnalysisRelationsResponse>
      empty={empty}
      loader={loader}
      title={title}
      unit="relationship"
      url={`${url}&direction=${direction}${types && `&type=${types}`}`}
    >
      {({ relations, total }) => {
        const groups = grouped(relations, direction, fileId);
        const files = groups.filter(({ file }) => file !== undefined);
        const packages = groups.filter(({ file }) => file === undefined);

        return (
          <>
            {direction === "in" &&
              total <= PER_PAGE &&
              files.every(({ file }) => file?.id === fileId) && (
                <p className="mt-1 text-muted">Nothing found in other files</p>
              )}
            {files.length > 0 && <Groups fileId={fileId} groups={files} hrefOf={hrefOf} />}
            {packages.length > 0 && (
              <>
                <h4 className="mt-2 text-xs text-muted">
                  <span className="font-medium">External packages</span>, detected unless it says
                  otherwise
                </h4>
                <Packages groups={packages} hrefOf={hrefOf} />
              </>
            )}
          </>
        );
      }}
    </Section>
  );
}

function Contents({
  run,
  file,
  loader,
  hrefOf,
}: {
  run: AnalysisRun;
  file: AnalysisFile;
  loader: Loader;
  hrefOf: HrefOf;
}) {
  const base = `/api/v1/analysis/${run.id}`;
  const relations = `${base}/relations?file=${file.id}`;
  const unresolved = unresolvedLines(file.referenceCounts ?? {});
  const ofFile = { url: relations, fileId: file.id, loader, hrefOf };

  return (
    <>
      {file.referenceStatus !== null && (
        <Relations
          {...ofFile}
          direction="out"
          empty="No imports detected"
          title="Imports"
          types="IMPORTS,RE_EXPORTS"
        />
      )}
      <Relations
        {...ofFile}
        direction="in"
        empty="Nothing found that uses this file"
        title="Used by"
        types=""
      />
      {file.referenceStatus !== null && (
        <>
          <Relations
            {...ofFile}
            direction="out"
            empty="None detected"
            title="Calls and base types"
            types="CALLS,EXTENDS,IMPLEMENTS"
          />
          <Section<AnalysisRelationsResponse>
            empty={undefined}
            loader={loader}
            title="Handles routes"
            url={`${relations}&direction=out&type=HANDLES`}
          >
            {(handled) => (
              <ul className="mt-1 space-y-1.5">
                {handled.relations.map((relation, index) => {
                  const { name, note } = relationWords(relation);
                  return (
                    <li key={index}>
                      <bdi className="font-mono text-xs break-all">{name}</bdi>
                      <span className="block text-xs leading-6 text-muted">
                        <SourceLink
                          file={relation.evidence.fileId}
                          hrefOf={hrefOf}
                          lines={relation.evidence}
                        />
                        {relation.evidence.fileId !== file.id && (
                          <>
                            {" of "}
                            <bdi className="break-all">{displayText(relation.evidence.path)}</bdi>
                          </>
                        )}
                        {relation.source.symbol && (
                          <>
                            {", by "}
                            <bdi>{displayText(relation.source.symbol.qualifiedName)}</bdi>
                          </>
                        )}
                        {`, ${note}`}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </Section>
          <Section<AnalysisRoutesResponse>
            empty="No routes detected in this file"
            loader={loader}
            title="Routes"
            url={`${base}/routes?file=${file.id}`}
          >
            {({ routes }) => (
              <ul className="mt-1 space-y-1.5">
                {routes.map((route) => (
                  <li key={route.id}>
                    <span className="font-mono text-xs font-semibold">{route.method}</span>{" "}
                    <bdi className="font-mono text-xs break-all">
                      {route.complete ? "" : "..."}
                      {displayText(route.path)}
                    </bdi>
                    <span className="block text-xs leading-6 text-muted">
                      <SourceLink file={route.fileId} hrefOf={hrefOf} lines={route.evidence} />
                      {route.complete ? "" : ", more may stand before this path"}
                      {route.handlers.length === 0 && ", handler not found"}
                      {route.handlers.map((handler, index) => (
                        <span key={index}>
                          {", handled in "}
                          <bdi>{displayText(handler.path)}</bdi>
                          {handler.symbol && (
                            <>
                              {" by "}
                              <bdi>{displayText(handler.symbol.qualifiedName)}</bdi>
                            </>
                          )}
                          {` (${handler.confidence})`}
                        </span>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </>
      )}
      {mayHaveSymbols(file) && (
        <Section<AnalysisSymbolsResponse>
          empty="No symbols detected"
          loader={loader}
          title="Symbols"
          url={`${base}/symbols?file=${file.id}`}
        >
          {({ symbols }) => (
            <ul className="mt-1 leading-6">
              {symbols.map((symbol) => (
                <li className="flex items-baseline justify-between gap-3" key={symbol.id}>
                  <span className="min-w-0">
                    <bdi className="font-mono text-xs break-all">
                      {displayText(symbol.qualifiedName)}
                    </bdi>{" "}
                    <span className="text-xs text-muted">
                      {symbol.kind.replace("_", " ")}
                      {symbol.exported && ", exported"}
                    </span>
                  </span>
                  <span className="shrink-0 text-xs">
                    <SourceLink file={file.id} hrefOf={hrefOf} lines={symbol} />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}
      {unresolved.length > 0 && (
        <section aria-label="Not resolved">
          <h3 className="font-medium">Not resolved</h3>
          <p className="mt-1 text-xs text-muted">
            DevMirror saw these in the file, but does not know where they lead:
          </p>
          <ul className="mt-1 text-xs text-muted">
            {unresolved.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/** The key that does the same. */
const Key = ({ children }: { children: string }) => (
  <kbd aria-hidden="true" className="ml-2 font-mono text-[11px] text-muted">
    {children}
  </kbd>
);

/** The external packages of a file that is shown next to the map. */
function PackagesRow({ loader, url }: { loader: Loader; url: string }) {
  const [answer] = useLoaded<AnalysisRelationsResponse>(loader, url);
  if (answer?.kind !== "ok" || answer.value.total > PER_PAGE) return null;
  const names = [
    ...new Set(
      answer.value.relations.flatMap(({ target }) =>
        target.kind === "package" ? [target.name] : [],
      ),
    ),
  ];
  if (names.length === 0) return null;

  return (
    <div className="dm-card-row">
      <dt className="font-medium">Packages {names.length}</dt>
      <dd className="truncate text-muted">
        {names.slice(0, 2).map((name, index) => (
          <span key={name}>
            {index > 0 && ", "}
            <bdi>{displayText(name)}</bdi>
          </span>
        ))}
        {names.length > 2 && `, +${names.length - 2}`}
      </dd>
    </div>
  );
}

const importsUrl = (runId: string, file: string) =>
  `/api/v1/analysis/${runId}/relations?file=${file}&direction=out&type=IMPORTS,RE_EXPORTS&page=1`;

/** What is known about one file, each statement with the line that shows it. */
export function FileDetails({
  run,
  fileId,
  isAround,
  isMap,
  ends,
  unresolved,
  isTall,
  onTall,
  loader,
  hrefOf,
  onClose,
}: {
  run: AnalysisRun;
  fileId: string;
  /** The map already shows the files around this one. */
  isAround: boolean;
  /** Next to the map, which can show more about the file. */
  isMap: boolean;
  /** Undefined: not all files are known, so they cannot be counted. */
  ends: Ends | undefined;
  /** References in it that lead nowhere that is known. */
  unresolved: number;
  /** Whether it takes all of the height that there is. Next to the map only. */
  isTall: boolean;
  onTall: () => void;
  loader: Loader;
  hrefOf: HrefOf;
  onClose: () => void;
}) {
  const [answer, retry] = useLoaded<AnalysisFilesResponse>(
    loader,
    `/api/v1/analysis/${run.id}/files?file=${fileId}`,
  );
  const file = answer?.kind === "ok" ? answer.value.files[0] : undefined;

  return (
    <div className="space-y-5 p-4 text-sm">
      <div>
        <div className="flex items-start justify-between gap-2">
          <h2 className="font-semibold break-all">
            <bdi>{file ? displayText(nameOf(file.path)) : "File"}</bdi>
          </h2>
          <span className="flex shrink-0 gap-1">
            {isMap && (
              <button
                aria-label="Larger details"
                aria-pressed={isTall}
                className="rounded p-1 text-muted outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-accent"
                onClick={onTall}
                title={isTall ? "Smaller" : "Larger"}
                type="button"
              >
                <Icon className={isTall ? "rotate-90" : "-rotate-90"} name="open" />
              </button>
            )}
            <button
              aria-label="Close the details of this file"
              className="rounded p-1 text-muted outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-accent"
              onClick={onClose}
              type="button"
            >
              <Icon name="close" />
            </button>
          </span>
        </div>
        {answer === undefined && <p className="mt-1 text-muted">Loading...</p>}
        {answer?.kind === "error" && (
          <p className="mt-1 text-muted" role="alert">
            {answer.code === "NOT_FOUND" ? (
              "This file is not part of this analysis."
            ) : (
              <>
                Could not be loaded.{" "}
                <button className="text-accent underline" onClick={retry} type="button">
                  Try again
                </button>
              </>
            )}
          </p>
        )}
        {file && (
          <>
            {folderOf(file.path) !== "" && (
              <p className="text-xs break-all text-muted">
                in <bdi>{displayText(folderOf(file.path))}</bdi>
              </p>
            )}
            <p className="mt-1 text-xs text-muted">
              {[file.language, count(file.lineCount, "line"), file.generated && "generated"]
                .filter(Boolean)
                .join(", ")}
              . {parseText(file, run)}
            </p>
            {ends && (
              <dl className="mt-3 text-[13px]">
                <EndsRow ends={ends.usedBy} title="Used by" top={ends.top} />
                <EndsRow ends={ends.uses} title="Uses" top={ends.top} />
                {isMap && file.referenceStatus !== null && (
                  // The same answer as that of the imports below.
                  <PackagesRow loader={loader} url={importsUrl(run.id, file.id)} />
                )}
              </dl>
            )}
            <div
              className={
                isMap
                  ? "mt-3 border-y border-line py-2 text-[13px] font-medium"
                  : "mt-3 flex flex-wrap gap-2"
              }
            >
              <Link
                className={isMap ? "dm-action" : buttonClass}
                how={overTheMap}
                to={hrefOf({ source: { file: fileId, lines: undefined } })}
              >
                Read the source
                {isMap && <Key>Enter</Key>}
              </Link>
              {isMap && (
                <Link
                  className="dm-action"
                  to={hrefOf({ around: undefined, reach: true, source: undefined })}
                >
                  See what a change reaches
                  <Key>R</Key>
                </Link>
              )}
              {!isAround && (
                <Link
                  className={isMap ? "dm-action" : buttonClass}
                  to={hrefOf({
                    around: { file: fileId, steps: 1 },
                    reach: false,
                    source: undefined,
                  })}
                >
                  Show neighbors
                </Link>
              )}
            </div>
            {isMap && unresolved > 0 && (
              <p className="mt-2 text-xs text-muted">{unresolvedText(unresolved)}</p>
            )}
          </>
        )}
      </div>
      {file && <Contents file={file} hrefOf={hrefOf} loader={loader} run={run} />}
    </div>
  );
}
