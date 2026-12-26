import type { AnalysisGraphResponse, AnalysisRun } from "@devmirror/shared";
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { count, displayText, isActive } from "../analysis-text";
import { Link } from "../Link";
import { HOME_PATH, navigate, useSearch } from "../navigation";
import { type MapAddress, formatAddress, parseAddress } from "./address";
import { Filters } from "./Filters";
import { FolderPanel } from "./FolderPanel";
import { GraphView } from "./GraphView";
import { Icon } from "./icons";
import { drawnPart } from "./layout";
import { ListView } from "./ListView";
import { type Loaded, type Loader, createLoader, useLoaded } from "./loader";
import {
  EVERYTHING,
  type Filter,
  LOADED_EDGES,
  LOADED_NODES,
  type MapNode,
  wasCut,
  onlyFolder,
  toArrows,
  toNodes,
} from "./model";
import { loadErrorText } from "./words";

/** Below this width there is no room for boxes and arrows: the list takes their place. */
export const MAP_MIN_WIDTH = "(min-width: 900px)";

function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);

  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);

  return matches;
}

const graphUrl = (runId: string, within: string) =>
  `/api/v1/analysis/${runId}/graph?${new URLSearchParams({ level: "folder", within })}`;

/** The first folder, from the top, in which there is something to choose. */
async function startFolder(loader: Loader, runId: string): Promise<Loaded<string>> {
  let within = "";

  for (;;) {
    const answer = await loader<AnalysisGraphResponse>(graphUrl(runId, within));

    if (answer.kind === "error") {
      return answer;
    }

    const next = onlyFolder(answer.value);

    if (next === undefined) {
      return { kind: "ok", value: within };
    }

    within = next;
  }
}

/** A message in the place of the map. */
function Message({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="grid h-full place-items-center p-6">
      <div className="max-w-md text-center">
        <h2 className="text-lg font-semibold">{title}</h2>
        <div className="mt-2 text-sm text-muted">{children}</div>
      </div>
    </div>
  );
}

const actionClass =
  "mt-4 inline-block rounded-lg bg-accent px-4 py-2 text-sm font-medium text-on-accent outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-canvas";

function Failure({
  answer,
  onRetry,
}: {
  answer: { code: string | undefined };
  onRetry: () => void;
}) {
  const gone = answer.code === "NOT_FOUND";

  return (
    <Message title={gone ? "Not found" : "The map could not be loaded"}>
      <p role="alert">{loadErrorText(answer.code)}</p>
      {gone ? (
        <Link className={actionClass} to={HOME_PATH}>
          Back to your analyses
        </Link>
      ) : (
        <button className={actionClass} onClick={onRetry} type="button">
          Try again
        </button>
      )}
    </Message>
  );
}

function Loading({ children }: { children: ReactNode }) {
  return (
    <div className="grid h-full place-items-center p-6">
      <p className="text-sm text-muted motion-safe:animate-pulse" role="status">
        {children}
      </p>
    </div>
  );
}

function Breadcrumb({
  repository,
  within,
  hrefOf,
}: {
  repository: string;
  within: string;
  hrefOf: (within: string) => string;
}) {
  const parts = within === "" ? [] : within.split("/");
  const crumbs = [
    { path: "", name: repository },
    ...parts.map((name, index) => ({ path: parts.slice(0, index + 1).join("/"), name })),
  ];

  return (
    <nav aria-label="Folder" className="min-w-0">
      <ol className="flex flex-wrap items-center gap-x-1 text-sm">
        {crumbs.map(({ path, name }, index) => (
          <li className="flex min-w-0 items-center gap-1" key={path}>
            {index > 0 && (
              <span aria-hidden="true" className="text-muted">
                /
              </span>
            )}
            {index === crumbs.length - 1 ? (
              <span aria-current="page" className="font-semibold break-all">
                <bdi>{displayText(name)}</bdi>
              </span>
            ) : (
              <Link
                className="rounded break-all text-accent underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent"
                to={hrefOf(path)}
              >
                <bdi>{displayText(name)}</bdi>
              </Link>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

function ViewSwitch({
  view,
  onView,
}: {
  view: MapAddress["view"];
  onView: (view: MapAddress["view"]) => void;
}) {
  return (
    <div
      aria-label="View"
      className="flex rounded-lg border border-line bg-raised p-0.5"
      role="group"
    >
      {(["map", "list"] as const).map((one) => (
        <button
          aria-pressed={view === one}
          className={`rounded-md px-3 py-1 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-accent ${view === one ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink"}`}
          key={one}
          onClick={() => onView(one)}
          type="button"
        >
          {one === "map" ? "Map" : "List"}
        </button>
      ))}
    </div>
  );
}

/** One folder as a map or a list, with everything around it that changes with the folder. */
function Folder({
  run,
  graph,
  address,
  wide,
  region,
  filter,
  onFilter,
  onShown,
  go,
}: {
  run: AnalysisRun;
  graph: AnalysisGraphResponse;
  address: MapAddress;
  wide: boolean;
  region: RefObject<HTMLDivElement | null>;
  filter: Filter;
  onFilter: (filter: Filter) => void;
  /** Told what is shown now, to be announced. */
  onShown: (text: string) => void;
  go: (change: Partial<MapAddress>) => void;
}) {
  const nodes = useMemo(() => toNodes(graph), [graph]);
  const arrows = useMemo(() => toArrows(nodes, graph.edges, filter), [nodes, graph, filter]);
  const isMap = wide && address.view === "map";
  const selected = nodes.find(({ id }) => id !== undefined && id === address.file)?.key;
  const drawn = useMemo(() => drawnPart({ nodes, arrows }, selected), [nodes, arrows, selected]);
  const place = graph.within === "" ? run.name : displayText(graph.within);
  const label = `${isMap ? "Map" : "List"} of ${place}`;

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

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-line px-4 py-2">
        <Filters
          filter={filter}
          onFilter={onFilter}
          onReset={() => {
            onFilter(EVERYTHING);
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
      {(graph.truncated || isCut) && (
        <p className="border-b border-notice-line bg-notice px-4 py-2 text-xs" role="note">
          {cut.nodes &&
            `This folder has more than can be shown here: the first ${LOADED_NODES} entries were loaded. All files are under "Show files" in your analyses. `}
          {cut.edges &&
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
      <div className="flex min-h-0 flex-1 flex-col min-[900px]:flex-row">
        <div
          aria-label={label}
          className={`min-h-0 min-w-0 flex-1 outline-none ${isMap ? "" : "overflow-y-auto"}`}
          ref={region}
          role="region"
          tabIndex={-1}
        >
          {isMap ? (
            <GraphView
              drawn={drawn}
              key={graph.within}
              label={label}
              onOpen={onOpen}
              selected={selected}
            />
          ) : (
            <ListView
              label={`Folders and files in ${place}`}
              model={{ nodes, arrows }}
              onOpen={onOpen}
              selected={selected}
            />
          )}
        </div>
        <aside
          aria-label="Details"
          className="border-line bg-surface max-[899px]:border-t min-[900px]:w-80 min-[900px]:overflow-y-auto min-[900px]:border-l"
        >
          <FolderPanel
            filter={filter}
            graph={graph}
            hrefOf={(within, file) => formatAddress(run.id, { ...address, within, file })}
            nodes={nodes}
          />
        </aside>
      </div>
    </>
  );
}

/** The architecture of one finished analysis (/map/<analysis ID>). */
export default function MapPage({ runId, account }: { runId: string; account: ReactNode }) {
  const [loader] = useState(createLoader);
  const address = parseAddress(useSearch());
  const wide = useMedia(MAP_MIN_WIDTH);
  // Both outlive the change to another folder.
  const [filter, setFilter] = useState(EVERYTHING);
  const [announcement, setAnnouncement] = useState("");
  const [answer, retryRun] = useLoaded<AnalysisRun>(loader, `/api/v1/analysis/${runId}`);
  const run = answer?.kind === "ok" ? answer.value : undefined;
  const readable = run?.status === "COMPLETED" && run.summary?.relations !== undefined;

  const go = useCallback(
    (change: Partial<MapAddress>) =>
      navigate(formatAddress(runId, { ...parseAddress(window.location.search), ...change })),
    [runId],
  );

  // An address without a folder: find the first one worth showing.
  const [startProblem, setStartProblem] = useState<{ code: string | undefined }>();
  const [attempt, setAttempt] = useState(0);
  const undecided = readable && address.within === undefined;

  useEffect(() => {
    if (!undecided) {
      return;
    }

    let current = true;
    void startFolder(loader, runId).then((start) => {
      if (!current) return;

      if (start.kind === "error") {
        setStartProblem(start);
      } else {
        const here = parseAddress(window.location.search);
        navigate(formatAddress(runId, { ...here, within: start.value }), { replace: true });
      }
    });

    return () => {
      current = false;
    };
  }, [undecided, loader, runId, attempt]);

  const [graph, retryGraph] = useLoaded<AnalysisGraphResponse>(
    loader,
    readable && address.within !== undefined ? graphUrl(runId, address.within) : undefined,
  );

  // Once another folder is shown, the box that was opened is gone: the keyboard goes on here.
  const region = useRef<HTMLDivElement>(null);
  const shown = useRef<string>(undefined);

  useEffect(() => {
    if (graph?.kind === "ok") {
      if (shown.current !== undefined && shown.current !== graph.value.within) {
        region.current?.focus();
      }

      shown.current = graph.value.within;
    }
  }, [graph]);

  const name = run?.name;
  const folder = address.within;

  useEffect(() => {
    if (name !== undefined) {
      document.title = `${folder ? `${displayText(folder)} · ` : ""}${name} · DevMirror`;
    }

    return () => {
      document.title = "DevMirror";
    };
  }, [name, folder]);

  function content(): ReactNode {
    if (answer?.kind === "error") {
      return <Failure answer={answer} onRetry={retryRun} />;
    }

    if (!run) {
      return <Loading>Loading the analysis...</Loading>;
    }

    if (run.status !== "COMPLETED") {
      return (
        <Message title="This analysis has no map">
          <p>
            {isActive(run)
              ? "It is not finished yet. Come back once it is complete."
              : "It did not complete. Your analyses say why."}
          </p>
          <Link className={actionClass} to={HOME_PATH}>
            Back to your analyses
          </Link>
        </Message>
      );
    }

    if (!readable) {
      return (
        <Message title="This result has no map yet">
          <p>
            It was analyzed before DevMirror could find relationships. Submit {run.name} again to
            get a map. This result stays readable in your analyses.
          </p>
          <Link className={actionClass} to={HOME_PATH}>
            Back to your analyses
          </Link>
        </Message>
      );
    }

    if (startProblem) {
      return (
        <Failure
          answer={startProblem}
          onRetry={() => {
            setStartProblem(undefined);
            setAttempt((value) => value + 1);
          }}
        />
      );
    }

    if (graph?.kind === "error") {
      return <Failure answer={graph} onRetry={retryGraph} />;
    }

    if (!graph) {
      return <Loading>Drawing the map...</Loading>;
    }

    if (graph.value.nodes.length === 0) {
      return (
        <Message title="Nothing to show">
          <p>DevMirror found no files that it can read in this repository.</p>
        </Message>
      );
    }

    return (
      <Folder
        address={address}
        filter={filter}
        go={go}
        graph={graph.value}
        onFilter={setFilter}
        onShown={setAnnouncement}
        region={region}
        run={run}
        wide={wide}
      />
    );
  }

  return (
    <main className="flex min-h-dvh flex-col bg-canvas text-ink min-[900px]:h-dvh">
      <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-line bg-surface px-4 py-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
          <Link
            className="flex items-center gap-1 rounded text-sm text-muted outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-accent"
            to={HOME_PATH}
          >
            <Icon name="back" />
            Analyses
          </Link>
          <h1 className="sr-only">Map of {name ?? "a repository"}</h1>
          {run && (
            <Breadcrumb
              hrefOf={(within) => formatAddress(runId, { ...address, within, file: undefined })}
              repository={run.name}
              within={address.within ?? ""}
            />
          )}
          {run?.commitSha && (
            <a
              className="rounded text-xs text-muted underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent"
              href={`https://github.com/${run.name}/tree/${run.commitSha}`}
              rel="noreferrer"
              target="_blank"
            >
              commit <code>{run.commitSha.slice(0, 12)}</code>
              <span className="sr-only"> on GitHub, opens in a new tab</span>
            </a>
          )}
        </div>
        {account}
      </header>
      <div className="flex min-h-0 flex-1 flex-col">{content()}</div>
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
    </main>
  );
}
