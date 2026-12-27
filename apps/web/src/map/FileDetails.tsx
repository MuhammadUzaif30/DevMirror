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
import { Glide } from "../project/Glide";
import { Icon } from "../project/icons";
import { type MapAddress, formatLines, parseAddress } from "./address";
import { CardHead } from "./CardHead";
import type { Hue } from "./hues";
import { knownFile } from "./known-files";
import { type Loader, useLoaded } from "./loader";
import { folderOf, nameOf } from "./model";
import type { Lines } from "./source-text";
import { kindsText, packageNote, relationWords } from "./words";

const PER_PAGE = 100;

/** The paths of the other files that this one is connected with. */
export interface Ends {
  usedBy: readonly string[];
  uses: readonly string[];
}

type HrefOf = (change: Partial<MapAddress>) => string;
type HueAt = (path: string) => Hue;

const Again = ({ onRetry }: { onRetry: () => void }) => (
  <>
    Could not be loaded.{" "}
    <button className="dp-link" onClick={onRetry} type="button">
      Try again
    </button>
  </>
);

/** One part of the details, a page of up to 100 at a time. */
function Section<T extends { total: number }>({
  title,
  hasTitle = true,
  url,
  loader,
  empty,
  children,
}: {
  title: string;
  /** Not where a tab above it already says it. */
  hasTitle?: boolean;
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
      {hasTitle && <h3>{title}</h3>}
      {answer === undefined ? (
        <p className="text-muted">Loading...</p>
      ) : answer.kind === "error" ? (
        <p className="text-danger" role="alert">
          <Again onRetry={retry} />
        </p>
      ) : answer.value.total === 0 ? (
        <p className="text-muted">{empty}</p>
      ) : (
        children(answer.value)
      )}
      {pages > 1 && (
        <div className="mt-2 flex items-center gap-2">
          <button
            aria-label={`Previous page of ${title}`}
            className="dp-button"
            disabled={page <= 1}
            onClick={() => setPage(page - 1)}
            type="button"
          >
            Previous
          </button>
          <span className="text-muted">
            {page} of {pages}
          </span>
          <button
            aria-label={`Next page of ${title}`}
            className="dp-button"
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
      className="dp-link dm-side-line"
      how={overTheMap}
      title="Read it in the source"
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
  const { verb, name } = relationWords(relation);
  const note = packageNote({ ...relation, type: "IMPORTS" });
  return (
    <>
      {verb}
      {name !== "" && (
        <>
          {" "}
          <bdi>{name}</bdi>
        </>
      )}
      {note !== "" && (verb === "" ? note : `, ${note}`)}
    </>
  );
}

/** One file or package. Its lines come out on a click, if there is more than one. */
function GroupRow({
  group: { file, name, relations },
  fileId,
  hrefOf,
  hueAt,
}: {
  group: Group;
  /** The file that the details are about. */
  fileId: string;
  hrefOf: HrefOf;
  hueAt: HueAt;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const isSelf = file?.id === fileId;
  const [first] = relations;
  const only = relations.length === 1 ? first : undefined;
  const folder = file && !isSelf ? folderOf(file.path) : "";
  const about = kindsText(relations);

  return (
    <li className={`dm-side-item ${file ? `hue-${hueAt(file.path)}` : "is-package"}`}>
      <div className="dm-side-row">
        <div className="min-w-0">
          {isSelf ? (
            <span className="dm-side-name">Within this file</span>
          ) : file ? (
            <Link
              aria-label={displayText(name)}
              className="dm-side-name"
              title={displayText(name)}
              to={hrefOf({
                within: folder,
                file: file.id,
                reach: false,
                around: undefined,
                source: undefined,
              })}
            >
              <bdi>{displayText(nameOf(name))}</bdi>
            </Link>
          ) : (
            <bdi className="dm-side-name">{displayText(name)}</bdi>
          )}
          <span className="dm-side-about">
            {folder !== "" && (
              <>
                <bdi>{displayText(folder)}</bdi>
                {about !== "" && " · "}
              </>
            )}
            {about}
          </span>
        </div>
        {only ? (
          <SourceLink file={only.evidence.fileId} hrefOf={hrefOf} lines={only.evidence} />
        ) : (
          <button
            aria-expanded={isOpen}
            aria-label={`${count(relations.length, "place")}, ${isSelf ? "within this file" : displayText(name)}`}
            className="dm-side-more"
            onClick={() => setIsOpen(!isOpen)}
            type="button"
          >
            {count(relations.length, "place")}
            <Icon name="down" />
          </button>
        )}
      </div>
      {isOpen && !only && (
        <ul className="dm-side-places">
          {relations.map((relation, index) => (
            <li key={index}>
              <SourceLink
                file={relation.evidence.fileId}
                hrefOf={hrefOf}
                lines={relation.evidence}
              />
              <span>
                <RelationText relation={relation} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

interface PartProps {
  run: AnalysisRun;
  file: AnalysisFile;
  hasTitle: boolean;
  loader: Loader;
  hrefOf: HrefOf;
  hueAt: HueAt;
}

const relationsUrl = (run: AnalysisRun, file: AnalysisFile) =>
  `/api/v1/analysis/${run.id}/relations?file=${file.id}`;

function UsedBy({ run, file, hasTitle, loader, hrefOf, hueAt }: PartProps) {
  return (
    <Section<AnalysisRelationsResponse>
      empty="Nothing found that uses this file"
      hasTitle={hasTitle}
      loader={loader}
      title="Used by"
      url={`${relationsUrl(run, file)}&direction=in`}
    >
      {({ relations, total }) => {
        // What it does within itself is no answer to this; it is under "Uses".
        const groups = grouped(relations, "in", file.id).filter(
          (group) => group.file?.id !== file.id,
        );
        return (
          <>
            {groups.length === 0 && (
              <p className="text-muted">
                {total <= PER_PAGE ? "Nothing found in other files" : "No other files on this page"}
              </p>
            )}
            <ul>
              {groups.map((group) => (
                <GroupRow
                  fileId={file.id}
                  group={group}
                  hrefOf={hrefOf}
                  hueAt={hueAt}
                  key={group.key}
                />
              ))}
            </ul>
          </>
        );
      }}
    </Section>
  );
}

function Uses({ run, file, hasTitle, loader, hrefOf, hueAt }: PartProps) {
  const unresolved = unresolvedLines(file.referenceCounts ?? {});
  return (
    <>
      <Section<AnalysisRelationsResponse>
        empty="It uses no other file or package, as far as DevMirror can see"
        hasTitle={hasTitle}
        loader={loader}
        title="Uses"
        url={`${relationsUrl(run, file)}&direction=out&type=IMPORTS,RE_EXPORTS,CALLS,EXTENDS,IMPLEMENTS`}
      >
        {({ relations }) => {
          const groups = grouped(relations, "out", file.id);
          const row = (group: Group) => (
            <GroupRow
              fileId={file.id}
              group={group}
              hrefOf={hrefOf}
              hueAt={hueAt}
              key={group.key}
            />
          );
          const packages = groups.filter((group) => group.file === undefined);
          return (
            <>
              <ul>{groups.filter((group) => group.file !== undefined).map(row)}</ul>
              {packages.length > 0 && (
                <>
                  <h4>Packages from outside this project</h4>
                  <ul>{packages.map(row)}</ul>
                </>
              )}
            </>
          );
        }}
      </Section>
      {unresolved.length > 0 && (
        <section aria-label="Not resolved">
          <h4>Not resolved</h4>
          <p className="text-muted">
            DevMirror saw these in the file, but does not know where they lead:
          </p>
          <ul className="mt-1">
            {unresolved.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

const symbolsUrl = (run: AnalysisRun, file: AnalysisFile) =>
  `/api/v1/analysis/${run.id}/symbols?file=${file.id}`;

function Inside({ run, file, hasTitle, loader, hrefOf }: PartProps) {
  return (
    <>
      <Section<AnalysisRoutesResponse>
        empty={undefined}
        loader={loader}
        title="Routes"
        url={`/api/v1/analysis/${run.id}/routes?file=${file.id}`}
      >
        {({ routes }) => (
          <ul>
            {routes.map((route) => (
              <li className="dm-side-item" key={route.id}>
                <div className="dm-side-row">
                  <div className="min-w-0">
                    <span className="dm-side-code">
                      <b>{route.method}</b>{" "}
                      <bdi>
                        {route.complete ? "" : "..."}
                        {displayText(route.path)}
                      </bdi>
                    </span>
                    <span className="dm-side-about">
                      {[
                        ...(route.complete ? [] : ["more may stand before this path"]),
                        ...(route.handlers.length === 0 ? ["handler not found"] : []),
                      ].join(", ")}
                      {route.handlers.map((handler, index) => (
                        <span key={index}>
                          {index > 0 || !route.complete ? ", handled in " : "handled in "}
                          <bdi>{displayText(handler.path)}</bdi>
                          {handler.symbol && (
                            <>
                              {" by "}
                              <bdi>{displayText(handler.symbol.qualifiedName)}</bdi>
                            </>
                          )}
                          {handler.confidence !== "detected" && ` (${handler.confidence})`}
                        </span>
                      ))}
                    </span>
                  </div>
                  <SourceLink file={route.fileId} hrefOf={hrefOf} lines={route.evidence} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section<AnalysisRelationsResponse>
        empty={undefined}
        loader={loader}
        title="Handles routes"
        url={`${relationsUrl(run, file)}&direction=out&type=HANDLES`}
      >
        {(handled) => (
          <ul>
            {handled.relations.map((relation, index) => {
              const { name } = relationWords(relation);
              const note = packageNote({ ...relation, type: "IMPORTS" });
              return (
                <li className="dm-side-item" key={index}>
                  <div className="dm-side-row">
                    <div className="min-w-0">
                      <bdi className="dm-side-code">{name}</bdi>
                      <span className="dm-side-about">
                        {relation.source.symbol && (
                          <>
                            {"by "}
                            <bdi>{displayText(relation.source.symbol.qualifiedName)}</bdi>
                          </>
                        )}
                        {relation.evidence.fileId !== file.id && (
                          <>
                            {relation.source.symbol ? ", " : ""}
                            {"written in "}
                            <bdi>{displayText(relation.evidence.path)}</bdi>
                          </>
                        )}
                        {note !== "" && `, ${note}`}
                      </span>
                    </div>
                    <SourceLink
                      file={relation.evidence.fileId}
                      hrefOf={hrefOf}
                      lines={relation.evidence}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Section>
      {mayHaveSymbols(file) && (
        <Section<AnalysisSymbolsResponse>
          empty="No functions, types or variables detected"
          hasTitle={hasTitle}
          loader={loader}
          title="Inside"
          url={symbolsUrl(run, file)}
        >
          {({ symbols }) => (
            <ul>
              {symbols.map((symbol) => (
                <li className="dm-side-item" key={symbol.id}>
                  <div className="dm-side-row">
                    <div className="min-w-0">
                      <bdi className="dm-side-code">{displayText(symbol.qualifiedName)}</bdi>
                      <span className="dm-side-about">
                        {symbol.kind.replace("_", " ")}
                        {symbol.exported && ", other files can use it"}
                      </span>
                    </div>
                    <SourceLink file={file.id} hrefOf={hrefOf} lines={symbol} />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}
    </>
  );
}

/** What the file is, in one sentence: from its name if that is usual, or from its links. */
function About({
  file,
  run,
  isTooMuch,
  ends,
}: {
  file: AnalysisFile;
  run: AnalysisRun;
  /** There are more links in the project than can be loaded. */
  isTooMuch: boolean;
  /** Undefined: they cannot be counted. */
  ends: Ends | undefined;
}) {
  const known = knownFile(file.path);
  const isCode = file.parseStatus !== null;
  const used = ends?.usedBy.length;
  const uses = ends?.uses.length;
  // What went wrong while it was read, or what an old result does not have.
  const problem = (isCode ? file.parseStatus !== "parsed" : run.summary?.parse === undefined)
    ? parseText(file, run)
    : undefined;
  const links =
    used === undefined || uses === undefined
      ? isCode && isTooMuch
        ? "This project has too many links to count them here."
        : undefined
      : used > 0
        ? `${count(used, "file")} ${used === 1 ? "uses" : "use"} it${uses > 0 ? `, and it uses ${uses.toLocaleString()} ${uses === 1 ? "other" : "others"}` : ""}.`
        : uses > 0
          ? `It uses ${count(uses, "other file")}. No file was found that uses it: it may be a starting point.`
          : isCode
            ? "No links to other files were found."
            : undefined;

  return (
    <div className="dm-side-words">
      {known && (
        <p>
          {known} <span className="dm-side-tag">By its name</span>
        </p>
      )}
      {links && <p className={known ? "text-muted" : ""}>{links}</p>}
      {!isCode && run.summary?.parse !== undefined && (
        <p className="text-muted">
          DevMirror follows links in JavaScript and TypeScript only, so{" "}
          {used ? "what this file uses is not known." : "no links from this file are shown."}
        </p>
      )}
      {problem && <p className="text-muted">{problem}</p>}
    </div>
  );
}

const TABS = { in: "Used by", out: "Uses", inside: "Inside" } as const;
type Tab = keyof typeof TABS;

function Contents({
  isMap,
  ends,
  ...part
}: Omit<PartProps, "hasTitle"> & { isMap: boolean; ends: Ends | undefined }) {
  const { file, run, loader } = part;
  const isCode = file.referenceStatus !== null;
  const hasInside = isCode || mayHaveSymbols(file);
  const [symbols] = useLoaded<AnalysisSymbolsResponse>(
    loader,
    isMap && mayHaveSymbols(file) ? `${symbolsUrl(run, file)}&page=1` : undefined,
  );
  const counts: Record<Tab, number | undefined> = {
    in: ends?.usedBy.length,
    out: ends?.uses.length,
    inside: symbols?.kind === "ok" ? symbols.value.total : undefined,
  };
  const tabs = (["in", "out", "inside"] as const).filter((one) =>
    one === "in" ? isCode || counts.in !== 0 : one === "out" ? isCode : hasInside,
  );
  const [chosen, setChosen] = useState<Tab>();
  // What it is connected with says the most; a file on its own has only what is in it.
  const tab = chosen ?? tabs.find((one) => counts[one] !== 0) ?? tabs[0];

  if (!isMap) {
    return (
      <>
        <UsedBy {...part} hasTitle />
        {isCode && <Uses {...part} hasTitle />}
        {hasInside && <Inside {...part} hasTitle />}
      </>
    );
  }
  if (tab === undefined) return null;

  const Part = { in: UsedBy, out: Uses, inside: Inside }[tab];
  return (
    <>
      {tabs.length > 1 && (
        <Glide aria-label="Details of the file" className="dp-switch dm-side-tabs" role="group">
          {tabs.map((one) => (
            <button
              aria-pressed={one === tab}
              key={one}
              onClick={() => setChosen(one)}
              type="button"
            >
              {TABS[one]}
              {counts[one] !== undefined && <span>{counts[one].toLocaleString()}</span>}
            </button>
          ))}
        </Glide>
      )}
      <div className="dm-side-list" key={tab}>
        <Part {...part} hasTitle={tabs.length === 1} />
      </div>
    </>
  );
}

/** The key that does the same. */
const Key = ({ children }: { children: string }) => <kbd aria-hidden="true">{children}</kbd>;

/** What is known about one file, each statement with the line that shows it. */
export function FileDetails({
  run,
  fileId,
  isAround,
  isMap,
  ends,
  isTooMuch,
  loader,
  hrefOf,
  hueAt,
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
  /** There are more links in the project than can be loaded, so they are not counted. */
  isTooMuch: boolean;
  loader: Loader;
  hrefOf: HrefOf;
  /** The color of a file on the map. */
  hueAt: HueAt;
  onClose: () => void;
}) {
  const [answer, retry] = useLoaded<AnalysisFilesResponse>(
    loader,
    `/api/v1/analysis/${run.id}/files?file=${fileId}`,
  );
  const file = answer?.kind === "ok" ? answer.value.files[0] : undefined;
  const folder = file ? folderOf(file.path) : "";
  const isUsed = ends?.usedBy.length !== 0;
  const isLinked = isUsed || ends?.uses.length !== 0;

  return (
    <div className="dm-side">
      <CardHead
        closeLabel="Close the details of this file"
        note={
          file && (
            <>
              {folder !== "" && (
                <>
                  <bdi>{displayText(folder)}</bdi>
                  {" · "}
                </>
              )}
              {count(file.lineCount, "line")}
              {file.generated && " · generated"}
            </>
          )
        }
        onClose={onClose}
      >
        <bdi>{file ? displayText(nameOf(file.path)) : "File"}</bdi>
      </CardHead>
      <div className="dm-side-body">
        {answer === undefined && <p className="text-muted">Loading...</p>}
        {answer?.kind === "error" && (
          <p className="text-muted" role="alert">
            {answer.code === "NOT_FOUND" ? (
              "This file is not part of this analysis."
            ) : (
              <Again onRetry={retry} />
            )}
          </p>
        )}
        {file && (
          <>
            <About ends={ends} file={file} isTooMuch={isTooMuch} run={run} />
            <Contents
              ends={ends}
              file={file}
              hrefOf={hrefOf}
              hueAt={hueAt}
              isMap={isMap}
              loader={loader}
              run={run}
            />
          </>
        )}
      </div>
      {file && (
        <div className="dm-side-foot">
          <Link
            className="dp-button dp-strong"
            how={overTheMap}
            to={hrefOf({ source: { file: fileId, lines: undefined } })}
          >
            Read the source
            {isMap && <Key>Enter</Key>}
          </Link>
          {isMap && isUsed && (
            <Link
              className="dp-button"
              to={hrefOf({ around: undefined, reach: true, source: undefined })}
            >
              See what a change reaches
              <Key>R</Key>
            </Link>
          )}
          {!isAround && isLinked && (
            <Link
              className="dp-button"
              to={hrefOf({ around: { file: fileId, steps: 1 }, reach: false, source: undefined })}
            >
              Show neighbors
            </Link>
          )}
        </div>
      )}
    </div>
  );
}
