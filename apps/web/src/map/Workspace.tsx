import type {
  AnalysisGraphResponse,
  AnalysisNeighborsResponse,
  AnalysisRun,
} from "@devmirror/shared";
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { count, displayText } from "../analysis-text";
import { Link } from "../Link";
import { closeOverlay } from "../navigation";
import { MAX_STEPS, type MapAddress, formatAddress, parseAddress } from "./address";
import { FileDetails } from "./FileDetails";
import { Filters } from "./Filters";
import { FolderPanel } from "./FolderPanel";
import { GraphView } from "./GraphView";
import { drawnPart } from "./layout";
import { ListView } from "./ListView";
import { type Loader, useLoaded } from "./loader";
import { TREE_MIN_WIDTH, useMedia } from "./media";
import { Failure, Loading, Message } from "./messages";
import {
  EVERYTHING,
  type Filter,
  LOADED_EDGES,
  LOADED_NODES,
  type MapNode,
  graphUrl,
  nameOf,
  toArrows,
  toNeighbors,
  toNodes,
  wasCut,
} from "./model";
import { SourceView } from "./SourceView";
import { Tree } from "./Tree";
import { ViewSwitch } from "./ViewSwitch";

/** What is on the map: a folder, or the files around one file. */
type Content =
  | { kind: "folder"; graph: AnalysisGraphResponse }
  | { kind: "around"; graph: AnalysisNeighborsResponse };

/** What had the keyboard is gone, so it would start at the top of the page again. */
const hasLostFocus = () =>
  document.activeElement === null || document.activeElement === document.body;

/** The boxes and arrows of one folder or neighborhood, as a map or a list. */
function Board({
  content,
  place,
  isMap,
  file,
  region,
  filter,
  onShown,
  go,
}: {
  content: Content;
  place: string;
  isMap: boolean;
  /** The selected file. */
  file: string | undefined;
  region: RefObject<HTMLDivElement | null>;
  filter: Filter;
  /** Told what is shown now, to be announced. */
  onShown: (text: string) => void;
  go: (change: Partial<MapAddress>) => void;
}) {
  const { graph } = content;
  const nodes = useMemo(
    () => (content.kind === "folder" ? toNodes(content.graph) : toNeighbors(content.graph)),
    [content],
  );
  const arrows = useMemo(() => toArrows(nodes, graph.edges, filter), [nodes, graph, filter]);
  const selected = nodes.find(({ id }) => id !== undefined && id === file)?.key;
  const start = nodes.find(({ steps }) => steps === 0)?.key;
  const drawn = useMemo(
    () => drawnPart({ nodes, arrows }, [selected, start]),
    [nodes, arrows, selected, start],
  );

  const onOpen = useCallback(
    (node: MapNode) =>
      go(node.kind === "folder" ? { within: node.path, file: undefined } : { file: node.id }),
    [go],
  );

  const shown = isMap ? drawn : { nodes, arrows };
  const entries = shown.nodes.length;
  const announcement = `${place}: ${entries === 1 ? "1 entry" : `${entries.toLocaleString()} entries`}, ${count(shown.arrows.length, "arrow")} shown.`;

  useEffect(() => onShown(announcement), [onShown, announcement]);

  const cut = wasCut(graph);
  const isCut = isMap && drawn.nodesLeftOut + drawn.arrowsLeftOut > 0;
  const label = `${isMap ? "Map" : "List"} of ${place}`;

  return (
    <>
      {(graph.truncated || isCut) && (
        <p className="border-b border-notice-line bg-notice px-4 py-2 text-xs" role="note">
          {content.kind === "around"
            ? graph.truncated &&
              "There are more neighbors than can be shown here: the nearest were loaded. "
            : cut.nodes &&
              `This folder has more than can be shown here: the first ${LOADED_NODES} entries were loaded. All files are under "Show files" in your analyses. `}
          {content.kind === "folder" &&
            cut.edges &&
            `There are more links than can be shown here: the ${LOADED_EDGES.toLocaleString()} strongest were loaded. Open a folder to see more of its own. `}
          {isCut && (
            <>
              To stay readable, the map leaves out{" "}
              {[
                ...(drawn.nodesLeftOut > 0
                  ? [`the ${drawn.nodesLeftOut.toLocaleString()} least connected boxes`]
                  : []),
                ...(drawn.arrowsLeftOut > 0
                  ? [`the ${drawn.arrowsLeftOut.toLocaleString()} weakest arrows`]
                  : []),
              ].join(" and ")}
              {". "}
              <button
                className="font-medium text-accent underline underline-offset-4"
                onClick={() => {
                  go({ view: "list" });
                  region.current?.focus();
                }}
                type="button"
              >
                {graph.truncated ? "The list has all that was loaded" : "The list has everything"}
              </button>
            </>
          )}
        </p>
      )}
      <div
        aria-label={label}
        className={`min-h-0 min-w-0 flex-1 outline-none ${isMap ? "" : "overflow-y-auto"}`}
        ref={region}
        role="region"
        tabIndex={-1}
      >
        {isMap ? (
          <GraphView drawn={drawn} key={place} label={label} onOpen={onOpen} selected={selected} />
        ) : (
          <ListView
            label={`Folders and files in ${place}`}
            model={{ nodes, arrows }}
            onOpen={onOpen}
            selected={selected}
          />
        )}
      </div>
    </>
  );
}

function Steps({
  steps,
  name,
  folder,
  hrefOf,
  onSteps,
}: {
  steps: number;
  name: string;
  folder: string;
  hrefOf: (change: Partial<MapAddress>) => string;
  onSteps: (steps: number) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line bg-surface px-4 py-2 text-sm">
      <p>
        Files around <bdi className="font-semibold break-all">{name}</bdi>
      </p>
      <div aria-label="Steps" className="flex items-center gap-1" role="group">
        {Array.from({ length: MAX_STEPS }, (_, index) => index + 1).map((one) => (
          <button
            aria-label={count(one, "step")}
            aria-pressed={one === steps}
            className={`size-7 rounded-md border text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-accent ${one === steps ? "border-accent bg-accent text-on-accent" : "border-line-strong hover:border-accent"}`}
            key={one}
            onClick={() => onSteps(one)}
            type="button"
          >
            {one}
          </button>
        ))}
        <span className="ml-1 text-xs text-muted">{steps === 1 ? "step" : "steps"} away</span>
      </div>
      <Link
        className="rounded text-accent underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent"
        to={hrefOf({ around: undefined })}
      >
        Back to <bdi>{folder}</bdi>
      </Link>
    </div>
  );
}

/** Tree, map or list, and details of a finished analysis; source opens over the map. */
export function Workspace({
  run,
  address,
  wide,
  loader,
  onShown,
  go,
}: {
  run: AnalysisRun;
  address: MapAddress;
  wide: boolean;
  loader: Loader;
  onShown: (text: string) => void;
  go: (change: Partial<MapAddress>) => void;
}) {
  const { within = "", file, around, source } = address;
  const [filter, setFilter] = useState(EVERYTHING);
  const [graph, retryGraph] = useLoaded<AnalysisGraphResponse>(loader, graphUrl(run.id, within));
  const [near, retryNear] = useLoaded<AnalysisNeighborsResponse>(
    loader,
    around && `/api/v1/analysis/${run.id}/neighbors?file=${around.file}&depth=${around.steps}`,
  );
  const answer = around ? near : graph;
  const hasTree = useMedia(TREE_MIN_WIDTH);
  const isMap = wide && address.view === "map";
  const hrefOf = (change: Partial<MapAddress>) => formatAddress(run.id, { ...address, ...change });
  const folderName = within === "" ? run.name : displayText(within);
  const startPath =
    near?.kind === "ok" ? near.value.nodes.find(({ depth }) => depth === 0)?.path : undefined;
  const startName = startPath === undefined ? "a file" : displayText(nameOf(startPath));
  const place = around ? `files around ${startName}, ${count(around.steps, "step")}` : folderName;

  const region = useRef<HTMLDivElement>(null);
  const details = useRef<HTMLElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  /** Where the keyboard was before the source was opened. */
  const before = useRef<HTMLElement>(undefined);
  const lastFile = useRef(file);

  // On a narrow screen the details take the place of the list, and give it back.
  const onlyDetails = !wide && file !== undefined;
  const wasOnlyDetails = useRef(onlyDetails);

  const focusEntry = useCallback((id: string | undefined) => {
    const entry = [...document.querySelectorAll<HTMLElement>("[data-file]")].find(
      (one) => one.dataset.file === id,
    );
    (entry ?? region.current)?.focus();
  }, []);

  useEffect(() => {
    if (onlyDetails && !wasOnlyDetails.current) {
      details.current?.focus();
    } else if (!onlyDetails && wasOnlyDetails.current) {
      focusEntry(lastFile.current);
    } else if (file !== lastFile.current && hasLostFocus()) {
      // The link to this file was in the details of another one.
      (file === undefined ? region : details).current?.focus();
    }

    wasOnlyDetails.current = onlyDetails;
    lastFile.current = file;
  }, [onlyDetails, file, focusEntry]);

  // Once something else is on the map, the box that was opened is gone: the
  // keyboard goes on at the map. A link that is still there keeps it.
  const placeKey = around ? `around ${around.file}` : `folder ${within}`;
  const shownPlace = useRef<string>(undefined);

  useEffect(() => {
    if (answer?.kind === "ok") {
      if (shownPlace.current !== undefined && shownPlace.current !== placeKey && hasLostFocus()) {
        region.current?.focus();
      }

      shownPlace.current = placeKey;
    }
  }, [answer, placeKey]);

  // The source has gone, by whatever way: back to the reference that opened it.
  const isOpen = source !== undefined;
  const wasOpen = useRef(isOpen);

  useEffect(() => {
    if (wasOpen.current && !isOpen) {
      (before.current?.isConnected ? before.current : (details.current ?? region.current))?.focus();
    }

    wasOpen.current = isOpen;
  }, [isOpen]);

  const closeDetails = useCallback(() => {
    const id = file;
    go({ file: undefined });
    // The map cannot have the keyboard while the source is over it. The list of a
    // narrow screen comes back first; see above.
    if (isOpen) panel.current?.querySelector("section")?.focus();
    else if (wide) focusEntry(id);
  }, [file, go, wide, isOpen, focusEntry]);

  const closeSource = useCallback(
    () =>
      closeOverlay(
        formatAddress(run.id, { ...parseAddress(window.location.search), source: undefined }),
      ),
    [run.id],
  );

  // Escape closes what was opened last.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;

      if (isOpen) closeSource();
      else if (file !== undefined) closeDetails();
    };

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, file, closeSource, closeDetails]);

  function board(): ReactNode {
    if (answer?.kind === "error") {
      return <Failure answer={answer} onRetry={around ? retryNear : retryGraph} />;
    }

    if (!answer) {
      return <Loading>Drawing the map...</Loading>;
    }

    if (answer.value.nodes.length === 0) {
      return (
        <Message title="Nothing to show">
          <p>DevMirror found no files that it can read in this repository.</p>
        </Message>
      );
    }

    return (
      <Board
        content={
          "within" in answer.value
            ? { kind: "folder", graph: answer.value }
            : { kind: "around", graph: answer.value }
        }
        file={file}
        filter={filter}
        go={go}
        isMap={isMap}
        onShown={onShown}
        place={place}
        region={region}
      />
    );
  }

  const covered = isOpen && !wide;

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onFocusCapture={(event) => {
        if (!panel.current?.contains(event.target)) before.current = event.target;
      }}
    >
      <div
        className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-line px-4 py-2"
        inert={covered}
      >
        <Filters
          filter={filter}
          onFilter={setFilter}
          onReset={() => {
            setFilter(EVERYTHING);
            // The button is gone then: the keyboard goes on at what changed.
            region.current?.focus();
          }}
        />
        {wide && <ViewSwitch onView={(view) => go({ view })} view={address.view} />}
      </div>
      <p className="border-b border-line px-4 py-2 text-xs text-muted">
        An arrow points from the code that uses something to the code it uses. DevMirror reads the
        code without running it: calls and routes can be missing here.
      </p>
      <div className="flex min-h-0 flex-1">
        {hasTree && (
          <button
            className="sr-only z-30 rounded-lg bg-accent text-sm font-medium text-on-accent outline-none focus:not-sr-only focus:absolute focus:m-2 focus:px-4 focus:py-2 focus:ring-2 focus:ring-accent focus:ring-offset-2 focus:ring-offset-surface"
            onClick={() =>
              (isOpen ? panel.current?.querySelector("section") : region.current)?.focus()
            }
            type="button"
          >
            Skip the tree
          </button>
        )}
        {hasTree && (
          <div className="w-60 shrink-0 overflow-y-auto border-r border-line bg-surface">
            <Tree
              file={file}
              graphUrl={(folder) => graphUrl(run.id, folder)}
              hrefOf={hrefOf}
              loader={loader}
              within={within}
            />
          </div>
        )}
        <div className="relative flex min-w-0 flex-1 flex-col" data-board="">
          {!onlyDetails && (
            // Out of reach, whatever it shows, while the source is over it.
            <div className="flex min-h-0 flex-1 flex-col" data-under="" inert={isOpen}>
              {around && (
                <Steps
                  folder={folderName}
                  hrefOf={hrefOf}
                  name={startName}
                  onSteps={(steps) => go({ around: { ...around, steps } })}
                  steps={around.steps}
                />
              )}
              {board()}
            </div>
          )}
          <div className="contents" ref={panel}>
            {source && run.commitSha && (
              <SourceView
                commitSha={run.commitSha}
                fileId={source.file}
                loader={loader}
                marked={source.lines}
                onClose={closeSource}
                repository={run.name}
                runId={run.id}
              />
            )}
          </div>
          {!wide && !onlyDetails && graph?.kind === "ok" && !around && (
            <div className="border-t border-line bg-surface" inert={covered}>
              <FolderPanel
                filter={filter}
                graph={graph.value}
                hrefOf={(folder, id) => hrefOf({ within: folder, file: id })}
                nodes={toNodes(graph.value)}
              />
            </div>
          )}
          {onlyDetails && (
            <aside
              aria-label="Details"
              className="bg-surface outline-none"
              inert={covered}
              ref={details}
              tabIndex={-1}
            >
              <FileDetails
                fileId={file}
                hrefOf={hrefOf}
                isAround={around?.file === file}
                key={file}
                loader={loader}
                onClose={closeDetails}
                run={run}
              />
            </aside>
          )}
        </div>
        {wide && (
          <aside
            aria-label="Details"
            className="w-80 shrink-0 overflow-y-auto border-l border-line bg-surface outline-none min-[1200px]:w-96"
            ref={details}
            tabIndex={-1}
          >
            {file !== undefined ? (
              <FileDetails
                fileId={file}
                hrefOf={hrefOf}
                isAround={around?.file === file}
                key={file}
                loader={loader}
                onClose={closeDetails}
                run={run}
              />
            ) : (
              graph?.kind === "ok" && (
                <FolderPanel
                  filter={filter}
                  graph={graph.value}
                  hrefOf={(folder, id) => hrefOf({ within: folder, file: id })}
                  nodes={toNodes(graph.value)}
                />
              )
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
