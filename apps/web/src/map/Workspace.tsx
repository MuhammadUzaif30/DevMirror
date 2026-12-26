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
import { type NavigateOptions, closeOverlay } from "../navigation";
import { MAX_STEPS, type MapAddress, formatAddress, parseAddress } from "./address";
import { type Ends, FileDetails } from "./FileDetails";
import { Filters } from "./Filters";
import { FolderPanel } from "./FolderPanel";
import { GraphView, type Inset } from "./GraphView";
import { type Hue, hueOf, pickHues } from "./hues";
import { MAX_DRAWN_NODES } from "./layout";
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
  folderOf,
  graphUrl,
  nameOf,
  toArrows,
  toNeighbors,
  toNodes,
  wasCut,
} from "./model";
import { useInside, useInsides, useReach, useTicks, useTop, wholeOf } from "./more";
import { ReachCard } from "./ReachCard";
import { aroundScene, folderScene, isCode, linesOf } from "./scene";
import { SourceView } from "./SourceView";
import { Tree } from "./Tree";

/** What is on the map: a folder, or the files around one file. */
type Content =
  | {
      kind: "folder";
      graph: AnalysisGraphResponse;
      /** What is in its folders; undefined while it is on its way. */
      insides: readonly AnalysisGraphResponse[] | undefined;
      /** Whether some of it could not be loaded. */
      failed: number;
      retry: () => void;
    }
  | { kind: "around"; graph: AnalysisNeighborsResponse };

/** The folder at the top, whose folders have the colors. */
interface Top {
  within: string;
  hues: ReadonlyMap<string, Hue>;
  /** By path. */
  nodes: ReadonlyMap<string, MapNode>;
}

/** What had the keyboard is gone, so it would start at the top of the page again. */
const hasLostFocus = () =>
  document.activeElement === null || document.activeElement === document.body;

/** What is under a dialog has no keys of its own. */
const hasDialog = () => document.querySelector("dialog[open]") !== null;

const floating = "rounded-xl border border-line-strong bg-surface shadow-float";

/** The boxes and arrows of one folder or neighborhood, as a map or a list. */
function Board({
  content,
  place,
  isMap,
  file,
  region,
  filter,
  top,
  loader,
  runId,
  reach,
  inset,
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
  /** Undefined while it is on its way. */
  top: Top | undefined;
  loader: Loader;
  runId: string;
  reach: ReadonlyMap<string, number> | undefined;
  inset: Inset;
  /** Told what is shown now, to be announced. */
  onShown: (text: string) => void;
  go: (change: Partial<MapAddress>, options?: NavigateOptions) => void;
}) {
  const { graph } = content;
  const nodes = useMemo(
    () => (content.kind === "folder" ? toNodes(content.graph) : toNeighbors(content.graph)),
    [content],
  );
  const arrows = useMemo(() => toArrows(nodes, graph.edges, filter), [nodes, graph, filter]);
  const direct = nodes.find(({ id }) => id !== undefined && id === file)?.key;
  const start = nodes.find(({ steps }) => steps === 0)?.key;

  const isWaiting = content.kind === "folder" && content.insides === undefined;
  const sceneWith = useCallback(
    (keep: string | undefined) => {
      if (!isMap || isWaiting || !top) return undefined;
      return content.kind === "folder"
        ? folderScene({
            graph: content.graph,
            insides: content.insides ?? [],
            top: top.within,
            hues: top.hues,
            keep: [keep],
            tops: top.nodes,
          })
        : aroundScene(
            toNeighbors(content.graph),
            content.graph.edges,
            top.hues,
            top.within,
            [keep, start],
            content.graph.truncated,
          );
    },
    [isMap, isWaiting, content, top, start],
  );
  const usual = useMemo(() => sceneWith(undefined), [sceneWith]);
  // A selected box is never left out. Only then the scene depends on it: everything
  // has to find its place again.
  const missing =
    nodes.length > MAX_DRAWN_NODES && direct !== undefined && !usual?.boxes.has(direct)
      ? direct
      : undefined;
  const scene = useMemo(
    () => (missing === undefined ? usual : sceneWith(missing)),
    [usual, sceneWith, missing],
  );
  const lines = useMemo(() => scene && linesOf(scene, filter), [scene, filter]);
  const selected = useMemo(
    () =>
      scene
        ? [...scene.boxes.values()].find(({ node }) => node.id !== undefined && node.id === file)
            ?.key
        : direct,
    [scene, file, direct],
  );
  const ticks = useTicks(loader, runId, scene);
  const inside = useInside(
    loader,
    runId,
    isMap && selected !== undefined && isCode(selected) ? file : undefined,
  );

  const onOpen = useCallback(
    (node: MapNode) =>
      go(
        node.kind === "folder"
          ? { within: node.path, file: undefined, reach: false }
          : { file: node.id, reach: false },
      ),
    [go],
  );
  const openSource = useCallback(
    (id: string | undefined, lines?: { startLine: number; endLine: number }) => {
      if (id === undefined) return;
      go(
        {
          source: {
            file: id,
            lines: lines && { startLine: lines.startLine, endLine: lines.endLine },
          },
        },
        { overlay: true },
      );
    },
    [go],
  );

  const shownNodes = scene ? scene.own.nodes.length : nodes.length;
  const shownArrows = scene && lines ? arrows.length - lines.leftOut : arrows.length;
  const announcement =
    isMap && !scene
      ? ""
      : `${place}: ${shownNodes === 1 ? "1 entry" : `${shownNodes.toLocaleString()} entries`}, ${count(shownArrows, "arrow")} shown.`;

  useEffect(() => onShown(announcement), [onShown, announcement]);

  const cut = wasCut(graph);
  const nodesLeftOut = scene?.nodesLeftOut ?? 0;
  const arrowsLeftOut = lines?.leftOut ?? 0;
  const insideLeftOut = lines?.insideLeftOut ?? 0;
  const outsideLeftOut = (scene?.outsideLeftOut ?? 0) + (lines?.outsideLeftOut ?? 0);
  const outsideNotLoaded = scene?.outsideNotLoaded ?? 0;
  const failed = scene && content.kind === "folder" && content.failed > 0 ? content : undefined;
  const hasNote =
    graph.truncated ||
    nodesLeftOut + arrowsLeftOut + insideLeftOut + outsideLeftOut + outsideNotLoaded > 0 ||
    failed !== undefined ||
    scene?.isInsideCut === true;
  const isCut = nodesLeftOut + arrowsLeftOut > 0;
  const label = `${isMap ? "Map" : "List"} of ${place}`;

  return (
    <>
      {/* On the map only once it is there: before, it is not known what it leaves out. */}
      {(!isMap || scene) && hasNote && (
        <p
          className={
            isMap
              ? "absolute top-[84px] left-1/2 z-10 w-max max-w-[min(38rem,46vw)] -translate-x-1/2 rounded-lg border border-notice-line bg-notice px-3 py-1.5 text-xs"
              : "border-b border-notice-line bg-notice px-4 py-2 text-xs"
          }
          role="note"
        >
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
                ...(nodesLeftOut > 0
                  ? [`the ${nodesLeftOut.toLocaleString()} least connected boxes`]
                  : []),
                ...(arrowsLeftOut > 0
                  ? [`the ${arrowsLeftOut.toLocaleString()} weakest arrows`]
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
              {". "}
            </>
          )}
          {insideLeftOut > 0 &&
            `${count(insideLeftOut, "weaker link")} inside of folders ${insideLeftOut === 1 ? "is" : "are"} not drawn: open a folder to see all of its own. `}
          {outsideLeftOut > 0 &&
            `${count(outsideLeftOut, "weaker connection")} to the outside ${outsideLeftOut === 1 ? "is" : "are"} not drawn: "About this folder" names the most frequent. `}
          {outsideNotLoaded > 0 &&
            `${count(outsideNotLoaded, "less frequent relationship")} with the outside ${outsideNotLoaded === 1 ? "is" : "are"} missing here: only the most frequent can be loaded. `}
          {scene?.isInsideCut &&
            !(content.kind === "folder" && cut.edges) &&
            "There is more between the files in these folders than can be loaded at once: open a folder to see all of its own. "}
          {failed && (
            <>
              What is in some folders could not be loaded.{" "}
              <button
                className="font-medium text-accent underline underline-offset-4"
                onClick={() => {
                  failed.retry();
                  region.current?.focus();
                }}
                type="button"
              >
                Try again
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
        {!isMap ? (
          <ListView
            label={`Folders and files in ${place}`}
            model={{ nodes, arrows }}
            onOpen={onOpen}
            selected={selected}
          />
        ) : scene && lines ? (
          <>
            <p className="sr-only">
              Tab goes from folder to folder. Arrow keys go to the nearest folder or file, also into
              a folder. Enter opens or selects.
            </p>
            <GraphView
              file={file}
              filter={filter}
              inset={inset}
              inside={inside}
              key={`${content.kind} ${place}`}
              label={label}
              lines={lines}
              onLines={(lines) => openSource(file, lines)}
              onOpen={onOpen}
              onSource={(node) => openSource(node.id)}
              reach={reach}
              scene={scene}
              selected={selected}
              ticks={ticks}
            />
          </>
        ) : (
          <Loading>Drawing the map...</Loading>
        )}
      </div>
    </>
  );
}

function Steps({
  steps,
  name,
  folder,
  isMap,
  hrefOf,
  onSteps,
}: {
  isMap: boolean;
  steps: number;
  name: string;
  folder: string;
  hrefOf: (change: Partial<MapAddress>) => string;
  onSteps: (steps: number) => void;
}) {
  return (
    <div
      className={`flex flex-wrap items-center gap-x-4 gap-y-1 text-sm ${isMap ? `absolute top-[84px] left-8 z-10 px-3 py-1.5 ${floating}` : "border-b border-line bg-surface px-4 py-2"}`}
    >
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
  hasTree: isTreeOpen,
  hasPanel,
  onShown,
  go,
}: {
  run: AnalysisRun;
  address: MapAddress;
  wide: boolean;
  /** Next to the map only if the reader wants them; the list has room for both. */
  hasTree: boolean;
  hasPanel: boolean;
  loader: Loader;
  onShown: (text: string) => void;
  go: (change: Partial<MapAddress>, options?: NavigateOptions) => void;
}) {
  const { within = "", file, around, source } = address;
  const [filter, setFilter] = useState(EVERYTHING);
  const [isTall, setIsTall] = useState(false);
  const [graph, retryGraph] = useLoaded<AnalysisGraphResponse>(loader, graphUrl(run.id, within));
  const [near, retryNear] = useLoaded<AnalysisNeighborsResponse>(
    loader,
    around && `/api/v1/analysis/${run.id}/neighbors?file=${around.file}&depth=${around.steps}`,
  );
  const answer = around ? near : graph;
  const isMap = wide && address.view === "map";
  const hasTree = useMedia(TREE_MIN_WIDTH) && (!isMap || isTreeOpen);
  const { insides, failed, retry } = useInsides(
    loader,
    run,
    isMap && graph?.kind === "ok" ? graph.value : undefined,
  );
  const topGraph = useTop(loader, run.id, isMap);
  const top = useMemo(
    (): Top | undefined =>
      topGraph === undefined
        ? undefined
        : {
            within: topGraph?.within ?? within,
            hues: pickHues(topGraph ? toNodes(topGraph) : []),
            nodes: new Map(topGraph ? toNodes(topGraph).map((node) => [node.path, node]) : []),
          },
    [topGraph, within],
  );
  const whole = wholeOf(insides);
  const isReach = isMap && address.reach;
  const reached = useReach(
    loader,
    run.id,
    whole,
    isReach ? file : undefined,
    insides === undefined,
  );
  const folderContent = useMemo(
    (): Content | undefined =>
      graph?.kind === "ok"
        ? { kind: "folder", graph: graph.value, insides, failed, retry }
        : undefined,
    [graph, insides, failed, retry],
  );
  const aroundContent = useMemo(
    (): Content | undefined =>
      near?.kind === "ok" ? { kind: "around", graph: near.value } : undefined,
    [near],
  );
  const hasCard = file !== undefined || hasPanel;
  const inset = useMemo(
    (): Inset => ({
      top: 92,
      right: 48,
      bottom: 104,
      left: (hasTree ? 288 : 40) + (hasCard ? 356 : 0),
    }),
    [hasTree, hasCard],
  );
  const hrefOf = (change: Partial<MapAddress>) => formatAddress(run.id, { ...address, ...change });
  const folderName = within === "" ? run.name : displayText(within);
  const startPath =
    near?.kind === "ok" ? near.value.nodes.find(({ depth }) => depth === 0)?.path : undefined;
  const startName = startPath === undefined ? "a file" : displayText(nameOf(startPath));
  const place = around ? `files around ${startName}, ${count(around.steps, "step")}` : folderName;

  const level = file !== undefined ? "File" : within === (top?.within ?? "") ? "Project" : "Folder";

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

  // The link that showed the reach is gone with the details, and the other way round.
  const isReaching = isReach === true;
  const wasReaching = useRef(isReaching);
  useEffect(() => {
    if (wasReaching.current !== isReaching && hasLostFocus()) details.current?.focus();
    wasReaching.current = isReaching;
  }, [isReaching]);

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
    go({ file: undefined, reach: false });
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
      if (event.key !== "Escape" || event.defaultPrevented || hasDialog()) return;

      if (isOpen) closeSource();
      else if (isReach) go({ reach: false });
      else if (file !== undefined) closeDetails();
    };

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, isReach, file, closeSource, closeDetails, go]);

  // R: what a change to the selected file reaches.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const isTyping =
        event.target instanceof HTMLElement &&
        event.target.closest("input:not([type=checkbox]), textarea, [contenteditable]");
      if (event.key.toLowerCase() !== "r" || event.ctrlKey || event.metaKey || event.altKey) return;
      if (isTyping || event.repeat || hasDialog() || !isMap || isOpen || file === undefined) return;
      event.preventDefault();
      go({ reach: !isReach });
    };

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isMap, isOpen, isReach, file, go]);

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

    const content = around ? aroundContent : folderContent;

    return (
      content && (
        <Board
          content={content}
          file={file}
          filter={filter}
          go={go}
          inset={inset}
          isMap={isMap}
          loader={loader}
          onShown={onShown}
          place={place}
          reach={isReach ? reached.reach?.steps : undefined}
          region={region}
          runId={run.id}
          top={top}
        />
      )
    );
  }

  const covered = isOpen && !wide;
  const folderPanel = graph?.kind === "ok" && (
    <FolderPanel
      filter={filter}
      graph={graph.value}
      hrefOf={(folder, id) => hrefOf({ within: folder, file: id, reach: false })}
      nodes={toNodes(graph.value)}
    />
  );
  const known = whole ?? (graph?.kind === "ok" ? graph.value : undefined);
  const unresolved =
    known?.nodes.find((node) => node.kind === "file" && node.id === file)?.unresolved ?? 0;
  const fileDetails = file !== undefined && (
    <FileDetails
      ends={whole && top && endsOf(whole, file, top)}
      fileId={file}
      hrefOf={hrefOf}
      isAround={around?.file === file}
      isMap={isMap}
      isTall={isTall}
      key={file}
      loader={loader}
      onClose={closeDetails}
      onTall={() => setIsTall(!isTall)}
      run={run}
      unresolved={unresolved}
    />
  );
  const card =
    isReach && file !== undefined ? (
      <ReachCard
        failed={reached.failed !== undefined}
        hues={top?.hues ?? new Map()}
        onClose={() => {
          go({ reach: false });
          details.current?.focus();
        }}
        onRetry={reached.retry}
        reach={reached.reach}
        top={top?.within ?? ""}
      />
    ) : (
      fileDetails || ((!isMap || hasPanel) && folderPanel)
    );

  return (
    <div
      className={isMap ? "absolute inset-0" : "flex min-h-0 flex-1 flex-col"}
      onFocusCapture={(event) => {
        if (!panel.current?.contains(event.target)) before.current = event.target;
      }}
    >
      <div
        className={
          isMap
            ? "pointer-events-none absolute inset-x-0 bottom-0 z-10 px-6 pb-4 *:pointer-events-auto *:w-fit"
            : "border-b border-line px-4 py-2"
        }
        inert={covered}
      >
        <p
          className={`text-xs text-muted ${isMap ? "mb-1 max-w-[calc(100vw-9rem)] px-2" : "mb-1.5"}`}
        >
          An arrow points from the code that uses something to the code it uses. DevMirror reads the
          code without running it: calls and routes can be missing here.
        </p>
        <Filters
          filter={filter}
          hasMarks={isMap}
          onFilter={setFilter}
          onReset={() => {
            setFilter(EVERYTHING);
            // The button is gone then: the keyboard goes on at what changed.
            region.current?.focus();
          }}
        />
      </div>
      <div className={isMap ? "size-full" : "flex min-h-0 flex-1"}>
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
          <div
            className={
              isMap
                ? `absolute top-[84px] bottom-[92px] left-6 z-20 w-64 overflow-y-auto ${floating}`
                : "w-60 shrink-0 overflow-y-auto border-r border-line"
            }
          >
            <Tree
              file={file}
              graphUrl={(folder) => graphUrl(run.id, folder)}
              hrefOf={hrefOf}
              loader={loader}
              within={within}
            />
          </div>
        )}
        <div
          className={isMap ? "size-full" : "relative flex min-w-0 flex-1 flex-col"}
          data-board=""
        >
          {!onlyDetails && (
            // Out of reach, whatever it shows, while the source is over it.
            <div
              className={isMap ? "flex size-full flex-col" : "flex min-h-0 flex-1 flex-col"}
              data-under=""
              inert={isOpen}
            >
              {around && (
                <Steps
                  folder={folderName}
                  hrefOf={hrefOf}
                  isMap={isMap}
                  name={startName}
                  onSteps={(steps) => go({ around: { ...around, steps } })}
                  steps={around.steps}
                />
              )}
              {board()}
            </div>
          )}
          <div
            className={
              isMap && isOpen
                ? `absolute top-[84px] right-6 bottom-[92px] z-20 overflow-hidden ${floating} ${hasTree ? (hasCard ? "left-[40rem]" : "left-[18.5rem]") : hasCard ? "left-[24rem]" : "left-6"}`
                : "contents"
            }
            ref={panel}
          >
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
              {folderPanel}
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
              {fileDetails}
            </aside>
          )}
        </div>
        {wide && card && (
          <aside
            aria-label="Details"
            className={
              isMap
                ? `absolute bottom-[92px] z-10 w-[340px] overflow-y-auto outline-none ${floating} ${hasTree ? "left-[18.5rem]" : "left-6"} ${isTall || !file ? "max-h-[calc(100%-176px)]" : "max-h-[min(calc(100%-176px),25rem)]"}`
                : "w-80 shrink-0 overflow-y-auto border-l border-line bg-surface outline-none min-[1200px]:w-96"
            }
            ref={details}
            tabIndex={-1}
          >
            {card}
          </aside>
        )}
        {isMap && (
          <p
            aria-hidden="true"
            className="pointer-events-none absolute right-16 bottom-5 z-10 flex items-center gap-2 text-xs text-muted max-[1100px]:hidden"
          >
            {(["Project", "Folder", "File"] as const).map((one, index) => (
              <span className="flex items-center gap-2" key={one}>
                {index > 0 && <span className="h-px w-4 bg-line" />}
                <span className={one === level ? "font-semibold text-ink" : ""}>{one}</span>
              </span>
            ))}
          </p>
        )}
      </div>
    </div>
  );
}

/** What a file uses and what uses it, by file, if all files are known. */
function endsOf(whole: AnalysisGraphResponse, file: string, top: Top): Ends | undefined {
  const index = whole.nodes.findIndex((node) => node.kind === "file" && node.id === file);
  if (index === -1) return undefined;
  const sides = { usedBy: new Set<string>(), uses: new Set<string>() };

  for (const { source, target } of whole.edges) {
    if (source === target) continue;
    if (target === index) sides.usedBy.add(whole.nodes[source]?.path ?? "");
    if (source === index) sides.uses.add(whole.nodes[target]?.path ?? "");
  }

  const named = (paths: ReadonlySet<string>) =>
    [...paths].map((path) => ({
      name: nameOf(path),
      path,
      hue: folderOf(path) === top.within ? ("hub" as const) : hueOf(top.hues, path, top.within),
    }));
  return { usedBy: named(sides.usedBy), uses: named(sides.uses), top: top.within };
}
