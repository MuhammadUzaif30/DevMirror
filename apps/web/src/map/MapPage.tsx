import type { AnalysisFilesResponse, AnalysisRun } from "@devmirror/shared";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { count, displayText, isActive } from "../analysis-text";
import { Link } from "../Link";
import { HOME_PATH, type NavigateOptions, navigate, useSearch } from "../navigation";
import { type MapAddress, formatAddress, parseAddress } from "./address";
import { Find } from "./Find";
import { MapGuide } from "./MapGuide";
import { type Account, AccountLinks } from "../project/AccountLinks";
import { Icon } from "../project/icons";
import { Menu } from "../project/Menu";
import "../project/project.css";
import "./map.css";
import { createLoader, useLoaded } from "./loader";
import { Failure, Loading, Message } from "./messages";
import { MAP_MIN_WIDTH, TREE_MIN_WIDTH, useMedia } from "./media";
import { folderOf } from "./model";
import { startFolder } from "./more";
import { ViewSwitch } from "./ViewSwitch";
import { actionClass } from "./words";
import { Workspace } from "./Workspace";

const isWithin = (path: string, folder: string) => folder !== "" && path.startsWith(`${folder}/`);

function Breadcrumb({
  repository,
  within,
  file,
  hrefOf,
}: {
  repository: string;
  within: string;
  /** Path of the selected file. */
  file: string | undefined;
  hrefOf: (within: string) => string;
}) {
  const parts = within === "" ? [] : within.split("/");
  const crumbs = [
    { path: "", name: repository },
    ...parts.map((name, index) => ({ path: parts.slice(0, index + 1).join("/"), name })),
  ];

  return (
    <nav aria-label="Folder" className="dm-crumbs">
      <ol>
        {crumbs.map(({ path, name }, index) => (
          <li key={path}>
            {index === crumbs.length - 1 ? (
              <span aria-current="page" title={displayText(name)}>
                <bdi>{displayText(name)}</bdi>
              </span>
            ) : (
              <Link title={displayText(name)} to={hrefOf(path)}>
                <bdi>{displayText(name)}</bdi>
              </Link>
            )}
          </li>
        ))}
        {file !== undefined && (
          <li className="is-file">
            <bdi>{displayText(isWithin(file, within) ? file.slice(within.length + 1) : file)}</bdi>
          </li>
        )}
      </ol>
    </nav>
  );
}

/** The help comes by itself once. The browser may refuse to keep that: then it comes again. */
const GUIDE = "devmirror-map-guide";
const wasGuided = () => {
  try {
    return localStorage.getItem(GUIDE) !== null;
  } catch {
    return false;
  }
};

/** The architecture of one finished analysis (/map/<analysis ID>). */
export default function MapPage({ runId, account }: { runId: string; account: Account }) {
  const [loader] = useState(createLoader);
  const address = parseAddress(useSearch());
  const wide = useMedia(MAP_MIN_WIDTH);
  const [announcement, setAnnouncement] = useState("");
  const [answer, retryRun] = useLoaded<AnalysisRun>(loader, `/api/v1/analysis/${runId}`);
  // The same answer as that of its details.
  const [selected] = useLoaded<AnalysisFilesResponse>(
    loader,
    answer?.kind === "ok" && address.view === "map" && address.file !== undefined
      ? `/api/v1/analysis/${runId}/files?file=${address.file}`
      : undefined,
  );
  const run = answer?.kind === "ok" ? answer.value : undefined;
  const readable = run?.status === "COMPLETED" && run.summary?.relations !== undefined;

  // On a narrow screen the source covers the page, header included.
  const covered = !wide && readable && address.source !== undefined;

  const go = useCallback(
    (change: Partial<MapAddress>, options?: NavigateOptions) =>
      navigate(
        formatAddress(runId, { ...parseAddress(window.location.search), ...change }),
        options,
      ),
    [runId],
  );

  const isMap = wide && readable && address.view === "map";
  const canHaveTree = useMedia(TREE_MIN_WIDTH);
  const [hasTree, setHasTree] = useState(false);
  const [hasPanel, setHasPanel] = useState(false);
  const [isFinding, setIsFinding] = useState(false);
  const [hasGuide, setHasGuide] = useState(() => !wasGuided());
  const showGuide = (isShown: boolean) => {
    setHasGuide(isShown);
    try {
      localStorage.setItem(GUIDE, "1");
    } catch {
      // See above.
    }
  };

  useEffect(() => {
    if (!readable) return;
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        // Also while it is held down: browsers have a use of their own for it.
        event.preventDefault();
        setIsFinding(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [readable]);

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
              : "It did not complete. Your projects say why."}
          </p>
          <Link className={actionClass} to={HOME_PATH}>
            Back to your projects
          </Link>
        </Message>
      );
    }

    if (!readable) {
      return (
        <Message title="This result has no map yet">
          <p>
            It was analyzed before DevMirror could find relationships. Submit {run.name} again to
            get a map. All its files stay readable in your projects.
          </p>
          <Link className={actionClass} to={HOME_PATH}>
            Back to your projects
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

    if (address.within === undefined) {
      return <Loading>Drawing the map...</Loading>;
    }

    return (
      <Workspace
        address={address}
        go={go}
        hasGuide={hasGuide}
        hasPanel={hasPanel}
        onClosePanel={() => setHasPanel(false)}
        hasTree={hasTree}
        loader={loader}
        onShown={setAnnouncement}
        run={run}
        wide={wide}
      />
    );
  }

  const isOnMap = isMap && address.within !== undefined;

  return (
    <main className="dm-project dm-page">
      <header className="dp-header" inert={covered}>
        <h1 className="sr-only">Map of {name ?? "a repository"}</h1>
        {run && (
          <Breadcrumb
            file={selected?.kind === "ok" ? selected.value.files[0]?.path : undefined}
            hrefOf={(within) =>
              formatAddress(runId, {
                within,
                view: address.view,
                file: undefined,
                reach: false,
                around: undefined,
                source: undefined,
              })
            }
            repository={run.name}
            within={address.within ?? ""}
          />
        )}
        <div className="dp-end">
          {readable && address.within !== undefined && (
            <>
              <button
                className="dp-button dm-find"
                onClick={() => setIsFinding(true)}
                type="button"
              >
                Find a file
                <span className="dp-keys max-[899px]:hidden">
                  <kbd>Ctrl</kbd> <kbd>K</kbd>
                </span>
              </button>
              {isMap && (
                <button
                  aria-label="Help"
                  aria-pressed={hasGuide}
                  className="dp-help"
                  onClick={() => showGuide(!hasGuide)}
                  title="How to read this map"
                  type="button"
                >
                  <Icon name="help" />
                </button>
              )}
              {wide && (
                <ViewSwitch onView={(view) => go({ view, reach: false })} view={address.view} />
              )}
            </>
          )}
          <Menu>
            {(close) => (
              <div aria-label="Tools" className="dp-toolbar" role="group">
                {isOnMap && canHaveTree && (
                  <button
                    aria-pressed={hasTree}
                    className="dp-button"
                    onClick={() => {
                      close();
                      setHasTree(!hasTree);
                    }}
                    type="button"
                  >
                    Tree
                  </button>
                )}
                {isOnMap && (
                  <button
                    aria-pressed={hasPanel}
                    className="dp-button"
                    onClick={() => {
                      close();
                      setHasPanel(!hasPanel);
                    }}
                    type="button"
                  >
                    About this folder
                  </button>
                )}
                {run?.commitSha && (
                  <a
                    className="dp-button"
                    href={`https://github.com/${run.name}/tree/${run.commitSha}`}
                    rel="noreferrer"
                    target="_blank"
                    title={
                      run.summary
                        ? `${count(run.summary.files, "file")}, ${count(run.summary.directories, "folder")}`
                        : undefined
                    }
                  >
                    Commit <code>{run.commitSha.slice(0, 7)}</code>
                    <span className="sr-only"> on GitHub, opens in a new tab</span>
                  </a>
                )}
                <AccountLinks {...account} />
              </div>
            )}
          </Menu>
        </div>
      </header>
      <div className="flex min-h-0 flex-1 flex-col">{content()}</div>
      {isOnMap && hasGuide && address.source === undefined && (
        <MapGuide onClose={() => showGuide(false)} />
      )}
      {isFinding && run && (
        <Find
          loader={loader}
          onChoose={({ id, path }) => {
            setIsFinding(false);
            go({
              within: folderOf(path),
              file: id,
              reach: false,
              around: undefined,
              source: undefined,
            });
          }}
          onClose={() => setIsFinding(false)}
          run={run}
        />
      )}
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
    </main>
  );
}
