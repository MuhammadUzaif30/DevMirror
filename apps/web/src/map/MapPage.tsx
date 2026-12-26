import type { AnalysisGraphResponse, AnalysisRun } from "@devmirror/shared";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { displayText, isActive } from "../analysis-text";
import { Link } from "../Link";
import { HOME_PATH, navigate, useSearch } from "../navigation";
import { type MapAddress, formatAddress, parseAddress } from "./address";
import { Icon } from "./icons";
import { type Loaded, type Loader, createLoader, useLoaded } from "./loader";
import { Failure, Loading, Message } from "./messages";
import { MAP_MIN_WIDTH, useMedia } from "./media";
import { graphUrl, onlyFolder } from "./model";
import { actionClass } from "./words";
import { Workspace } from "./Workspace";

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

/** The architecture of one finished analysis (/map/<analysis ID>). */
export default function MapPage({ runId, account }: { runId: string; account: ReactNode }) {
  const [loader] = useState(createLoader);
  const address = parseAddress(useSearch());
  const wide = useMedia(MAP_MIN_WIDTH);
  const [announcement, setAnnouncement] = useState("");
  const [answer, retryRun] = useLoaded<AnalysisRun>(loader, `/api/v1/analysis/${runId}`);
  const run = answer?.kind === "ok" ? answer.value : undefined;
  const readable = run?.status === "COMPLETED" && run.summary?.relations !== undefined;

  // On a narrow screen the source covers the page, header included.
  const covered = !wide && readable && address.source !== undefined;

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
        loader={loader}
        onShown={setAnnouncement}
        run={run}
        wide={wide}
      />
    );
  }

  return (
    <main className="flex min-h-dvh flex-col bg-canvas text-ink min-[900px]:h-dvh">
      <header
        className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-line bg-surface px-4 py-2.5"
        inert={covered}
      >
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
              hrefOf={(within) =>
                formatAddress(runId, {
                  within,
                  view: address.view,
                  file: undefined,
                  around: undefined,
                  source: undefined,
                })
              }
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
