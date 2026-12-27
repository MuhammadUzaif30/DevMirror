import { type ReactNode, useEffect, useState } from "react";
import { displayText } from "../analysis-text";
import { useMedia } from "../map/media";
import { OverviewList } from "./OverviewList";
import { OverviewMap } from "./OverviewMap";
import { LooseEnds, Toolbar } from "./parts";
import { type Personal, toPersonal } from "./personal";
import type { ProjectData, ProjectSource } from "./source";
import { useOverview } from "./use-overview";
import "./project.css";

/** Five territories next to each other need this much. Below it, the list takes their place. */
const ROOMY = "(min-width: 1024px)";

type Loaded =
  { kind: "loading" } | { kind: "failed" } | { kind: "ready"; data: ProjectData; saved: Personal };

/** What a project consists of, and how it works together. */
export default function ProjectPage({
  source,
  folderMap,
}: {
  source: ProjectSource;
  /** What to show instead for a project that cannot be traced. */
  folderMap?: ReactNode;
}) {
  const [loaded, setLoaded] = useState<Loaded>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let isOld = false;
    Promise.all([source.load(), source.loadPersonal()]).then(
      ([data, items]) => {
        if (isOld) return;
        const saved = items.map(({ path, role, position, size, color, hidden, note }) => ({
          path,
          role,
          position,
          size,
          color,
          hidden,
          note,
        }));
        setLoaded({ kind: "ready", data, saved: toPersonal(saved) });
      },
      () => {
        if (!isOld) setLoaded({ kind: "failed" });
      },
    );
    return () => {
      isOld = true;
    };
  }, [source, attempt]);

  return (
    <div className="dm-project">
      {loaded.kind === "loading" && (
        <p className="m-auto text-muted" role="status">
          Loading the project...
        </p>
      )}
      {loaded.kind === "failed" && (
        <div className="m-auto grid justify-items-center gap-3" role="alert">
          <p>The project could not be loaded.</p>
          <button
            className="dp-button dp-strong"
            onClick={() => {
              setLoaded({ kind: "loading" });
              setAttempt(attempt + 1);
            }}
            type="button"
          >
            Try again
          </button>
        </div>
      )}
      {loaded.kind === "ready" &&
        (loaded.data.overview.state === "unsupported" || loaded.data.overview.state === "empty" ? (
          <NotTraced data={loaded.data} folderMap={folderMap} name={source.name} />
        ) : (
          <Overview data={loaded.data} saved={loaded.saved} source={source} />
        ))}
    </div>
  );
}

/** Nothing to trace: the page says why, and the folder map stays. */
function NotTraced({
  data: { overview },
  name,
  folderMap,
}: {
  data: ProjectData;
  name: string;
  folderMap: ReactNode;
}) {
  const reasons = overview.reasons.filter(({ sentence }) => sentence !== overview.sentence);
  return (
    <>
      <header className="dp-header">
        <h1>{displayText(name)}</h1>
      </header>
      <main className="m-auto grid max-w-xl gap-3 p-6 text-center">
        <p className="text-lg font-semibold">{displayText(overview.sentence)}</p>
        {reasons.map(({ code, sentence }) => (
          <p className="text-muted" key={code + sentence}>
            {displayText(sentence)}
          </p>
        ))}
        {folderMap}
      </main>
    </>
  );
}

function Overview({
  source,
  data,
  saved,
}: {
  source: ProjectSource;
  data: ProjectData;
  saved: Personal;
}) {
  const state = useOverview(source, data, saved);
  const isWide = useMedia(ROOMY);
  const { overview } = data;
  const { undo, redo } = state;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if ((event.target as HTMLElement | null)?.closest?.("textarea, input")) return;
      const key = event.key.toLowerCase();
      if (key !== "z" && key !== "y") return;
      event.preventDefault();
      if (key === "y" || event.shiftKey) redo();
      else undo();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [undo, redo]);

  return (
    <>
      <header className="dp-header">
        <div className="min-w-0">
          <h1>{displayText(source.name)}</h1>
          <p className="truncate text-muted">{displayText(overview.sentence)}</p>
        </div>
        <LooseEnds state={state} />
      </header>
      <Toolbar state={state} />
      {overview.reasons.length > 0 && (
        <p className="dp-reasons">
          {overview.reasons.map(({ sentence }) => displayText(sentence)).join(" ")}
        </p>
      )}
      <main aria-label="Overview" className="dp-main">
        {isWide ? <OverviewMap state={state} /> : <OverviewList state={state} />}
      </main>
    </>
  );
}
