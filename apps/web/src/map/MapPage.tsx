import type { AnalysisFilesResponse, AnalysisRun } from "@devmirror/shared";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { count, displayText, isActive } from "../analysis-text";
import { Link } from "../Link";
import { HOME_PATH, type NavigateOptions, navigate, useSearch } from "../navigation";
import { type MapAddress, formatAddress, parseAddress } from "./address";
import { Find } from "./Find";
import { Icon } from "./icons";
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
        {file !== undefined && (
          <li className="flex min-w-0 items-center gap-1">
            <span aria-hidden="true" className="text-muted">
              /
            </span>
            <bdi className="break-all">
              {displayText(isWithin(file, within) ? file.slice(within.length + 1) : file)}
            </bdi>
          </li>
        )}
      </ol>
    </nav>
  );
}

/** The architecture of one finished analysis (/map/<analysis ID>). */
export default function MapPage({ runId, account }: { runId: string; account: ReactNode }) {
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

    if (address.within === undefined) {
      return <Loading>Drawing the map...</Loading>;
    }

    return (
      <Workspace
        address={address}
        go={go}
        hasPanel={hasPanel}
        hasTree={hasTree}
        loader={loader}
        onShown={setAnnouncement}
        run={run}
        wide={wide}
      />
    );
  }

  return (
    <main className="relative flex min-h-dvh flex-col overflow-x-clip bg-canvas text-ink min-[900px]:h-dvh">
      <header
        className={
          isMap
            ? "pointer-events-none absolute inset-x-0 top-0 z-30 flex items-start justify-between gap-x-6 px-8 pt-5"
            : "flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-line px-4 py-3"
        }
        inert={covered}
      >
        <div className="pointer-events-auto min-w-0">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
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
                file={selected?.kind === "ok" ? selected.value.files[0]?.path : undefined}
                repository={run.name}
                within={address.within ?? ""}
              />
            )}
          </div>
          {run?.commitSha && (
            <p className="mt-1 text-xs text-muted">
              {run.summary &&
                `${count(run.summary.files, "file")}, ${count(run.summary.directories, "folder")}, `}
              <a
                className="rounded underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent"
                href={`https://github.com/${run.name}/tree/${run.commitSha}`}
                rel="noreferrer"
                target="_blank"
              >
                commit <code>{run.commitSha.slice(0, 12)}</code>
                <span className="sr-only"> on GitHub, opens in a new tab</span>
              </a>
            </p>
          )}
        </div>
        <div className="pointer-events-auto flex flex-wrap items-center justify-end gap-2">
          {readable && address.within !== undefined && (
            <>
              <button
                className="flex h-9 items-center gap-6 rounded-full border border-line-strong/60 bg-surface pr-3 pl-4 text-[13px] text-muted outline-none hover:border-line-strong hover:text-ink focus-visible:ring-2 focus-visible:ring-accent"
                onClick={() => setIsFinding(true)}
                type="button"
              >
                Find a file
                <kbd className="font-mono text-xs max-[899px]:hidden">Ctrl K</kbd>
              </button>
              {isMap && canHaveTree && (
                <button
                  aria-pressed={hasTree}
                  className={toolClass}
                  onClick={() => setHasTree(!hasTree)}
                  type="button"
                >
                  <Icon name="tree" />
                  Tree
                </button>
              )}
              {isMap && (
                <button
                  aria-pressed={hasPanel}
                  className={toolClass}
                  onClick={() => setHasPanel(!hasPanel)}
                  type="button"
                >
                  <Icon name="info" />
                  About this folder
                </button>
              )}
              {wide && (
                <ViewSwitch onView={(view) => go({ view, reach: false })} view={address.view} />
              )}
            </>
          )}
          {account}
        </div>
      </header>
      <div className="flex min-h-0 flex-1 flex-col">{content()}</div>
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

const toolClass =
  "flex h-9 items-center gap-2 rounded-full border border-line-strong/60 bg-surface px-3.5 text-[13px] text-muted outline-none hover:border-line-strong hover:text-ink focus-visible:ring-2 focus-visible:ring-accent aria-pressed:border-accent aria-pressed:text-ink";
