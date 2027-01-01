import {
  type ReactNode,
  type Ref,
  type RefObject,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { displayText } from "../analysis-text";
import { useMedia } from "../map/media";
import { navigate, useSearch } from "../navigation";
import { OverviewList } from "./OverviewList";
import { OverviewMap } from "./OverviewMap";
import { TABS, type Tab, flowAddress, flowSearch, tabOf } from "./address";
import { isEnd } from "./closed";
import { siteOf, siteOfRequest } from "./flow-choices";
import { NoActions } from "./FlowStart";
import { AboutProject } from "./AboutProject";
import type { Wanted } from "./FlowPanel";
import { FlowTab } from "./FlowTab";
import { Glide } from "./Glide";
import { Icon } from "./icons";
import { Inventory } from "./Inventory";
import { Menu } from "./Menu";
import { LoadFailure, Name, Notice } from "./Notice";
import { QuizButton } from "./QuizCard";
import { type Item, flowsOf, itemFor } from "./model";
import { move, slide } from "./motion";
import { LooseEnds, SiteSwitch, Toolbar } from "./parts";
import { type Personal, toPersonal } from "./personal";
import { type ProjectData, type ProjectSource, SourceError } from "./source";
import { useFlows } from "./use-flows";
import { useOverview } from "./use-overview";
import { useTexts } from "./use-texts";
import { ReportsContext, useOwnReports, withoutHidden } from "./reports";
import "./project.css";

/** Six territories next to each other need this much. Below it, the list takes their place. */
const ROOMY = "(min-width: 1024px)";

/** For somebody outside of the page, who wants a part of it to be shown. */
export interface ProjectHandle {
  /** What it is for, or what could break with it. */
  show: (of: Wanted, what: "about" | "breaks") => void;
}

type Loaded =
  | { kind: "loading" }
  | { kind: "failed"; error: SourceError }
  | { kind: "ready"; data: ProjectData; saved: Personal; version: number };

/** What a project consists of, and how it works together. */
export default function ProjectPage({
  source,
  folderMap,
  menu,
  ref,
}: {
  source: ProjectSource;
  ref?: Ref<ProjectHandle>;
  /** What to show instead for a project that cannot be traced. */
  folderMap?: ReactNode;
  /** The ways to other pages. */
  menu?: ReactNode;
}) {
  const [loaded, setLoaded] = useState<Loaded>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let isOld = false;
    Promise.all([source.load(), source.loadPersonal()]).then(
      ([data, { items, version }]) => {
        if (isOld) return;
        setLoaded({ kind: "ready", data, saved: toPersonal(items), version });
      },
      (reason: unknown) => {
        if (isOld) return;
        const error = reason instanceof SourceError ? reason : new SourceError();
        setLoaded({ kind: "failed", error });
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
        <LoadFailure
          error={loaded.error}
          menu={menu}
          name={source.name}
          onRetry={() => {
            setLoaded({ kind: "loading" });
            setAttempt(attempt + 1);
          }}
        />
      )}
      {loaded.kind === "ready" &&
        (loaded.data.overview.state === "unsupported" || loaded.data.overview.state === "empty" ? (
          <NotTraced data={loaded.data} folderMap={folderMap} menu={menu} name={source.name} />
        ) : (
          <Project
            data={loaded.data}
            menu={menu}
            saved={loaded.saved}
            source={source}
            version={loaded.version}
            ref={ref}
          />
        ))}
    </div>
  );
}

/** Nothing to trace: the page says why, and the folder map stays. */
function NotTraced({
  data: { overview },
  name,
  folderMap,
  menu,
}: {
  data: ProjectData;
  name: string;
  folderMap: ReactNode;
  menu: ReactNode;
}) {
  const reasons = overview.reasons.filter(({ sentence }) => sentence !== overview.sentence);
  return (
    <Notice menu={menu} name={name} title={overview.sentence}>
      {reasons.map(({ code, sentence }) => (
        <p className="text-muted" key={code + sentence}>
          {displayText(sentence)}
        </p>
      ))}
      {folderMap}
    </Notice>
  );
}

const TAB_NAMES: Record<Tab, string> = {
  overview: "Overview",
  flow: "Request flow",
};

const goTo = (search: string) => navigate(window.location.pathname + search);

const ARROWS: Record<string, number> = {
  ArrowDown: 1,
  ArrowRight: 1,
  ArrowUp: -1,
  ArrowLeft: -1,
};

/** Real tabs: arrows go from one to the next. */
function Tabs({ tab, onChoose }: { tab: Tab; onChoose: (tab: Tab) => void }) {
  return (
    <Glide
      aria-label="Views of the project"
      className="dp-tabs"
      onKeyDown={(event) => {
        const by = ARROWS[event.key] ?? 0;
        const next =
          event.key === "Home"
            ? TABS[0]
            : event.key === "End"
              ? TABS.at(-1)
              : by === 0
                ? undefined
                : TABS[(TABS.indexOf(tab) + by + TABS.length) % TABS.length];
        if (!next) return;
        event.preventDefault();
        onChoose(next);
        event.currentTarget.querySelector<HTMLElement>(`#tab-${next}`)?.focus();
      }}
      role="tablist"
    >
      {TABS.map((one) => (
        <button
          aria-controls={`panel-${one}`}
          aria-selected={one === tab}
          id={`tab-${one}`}
          key={one}
          onClick={() => onChoose(one)}
          role="tab"
          tabIndex={one === tab ? 0 : -1}
          type="button"
        >
          {TAB_NAMES[one]}
        </button>
      ))}
    </Glide>
  );
}

function Project({
  source,
  data: base,
  menu,
  saved,
  version,
  ref,
}: {
  source: ProjectSource;
  ref: Ref<ProjectHandle> | undefined;
  data: ProjectData;
  menu: ReactNode;
  saved: Personal;
  /** Of what was saved. */
  version: number;
}) {
  const search = useSearch();
  const tab = tabOf(search);
  // Every tab stays as it was left: the address of each is kept.
  const [kept, setKept] = useState<Record<Tab, string>>(() => ({
    overview: "?tab=overview",
    flow: "?tab=flow",
    [tab]: search,
  }));
  if (kept[tab] !== search) setKept({ ...kept, [tab]: search });
  const [visited, setVisited] = useState<ReadonlySet<Tab>>(new Set([tab]));
  if (!visited.has(tab)) setVisited(new Set([...visited, tab]));
  const { data: traced, requests } = useFlows(source, base, flowAddress(kept.flow).flow);
  /** What somebody has in front of them. While it is the same, no text of it changes. */
  const [reading, setReading] = useState("");
  const written = useTexts(source, base, reading);
  const { canReport, ...own } = useOwnReports(source, written.reports);
  const texts = useMemo(
    () => withoutHidden(written.texts, own.hidden),
    [written.texts, own.hidden],
  );
  const data = useMemo(() => ({ ...traced, ...texts }), [traced, texts]);
  const full = useMemo(() => ({ ...traced, ...written.texts }), [traced, written.texts]);
  /** "See what happens" of something that takes part in several requests. */
  const [about, setAbout] = useState<{ name: string; flows: ReadonlySet<string> } | null>(null);

  const { example } = source;
  /** The example has only some of the requests step by step. */
  const watched = useMemo(
    () =>
      example ? { ...data, flows: data.flows.filter(({ id }) => example.watched.has(id)) } : data,
    [data, example],
  );

  const siteOfFlow = (id: string | undefined) =>
    siteOf(data, data.flows.find((flow) => flow.id === id)?.starts[0]) ?? siteOfRequest(data, id);
  const flowSite = siteOfFlow(flowAddress(kept.flow).flow);

  const openFlow = (id: string) => {
    setAbout(null);
    // Its own page, if the request also starts on the website that is shown.
    const flow = data.flows.find((one) => one.id === id);
    const start =
      flow?.starts.find((one) => siteOf(data, one) === state.map.site) ?? flow?.starts[0];
    const site = start ? siteOf(data, start) : siteOfRequest(data, id);
    if (site !== undefined && site !== state.map.site) state.chooseSite(site);
    goTo(flowSearch({ ...flowAddress(""), flow: id, start: start?.id }));
  };

  const canWatch = (id: string) => !example || example.watched.has(id);

  const state = useOverview(
    source,
    data,
    { items: saved, version },
    {
      site: flowSite,
      requests,
      onFlows: (item) => {
        const flows = new Set([...flowsOf(item)].filter(canWatch));
        const [only, ...others] = flows;
        if (only !== undefined && others.length === 0) return openFlow(only);
        setAbout({ name: item.name, flows });
        goTo("?tab=flow");
      },
      onFlow: openFlow,
      canWatch,
    },
  );
  const { flow: openedFlow, start: openedStart } = flowAddress(kept.flow);
  const inFront = JSON.stringify(
    tab === "flow"
      ? [tab, openedFlow, openedStart]
      : [tab, state.map.site, state.open, state.selected, state.tourAt, state.quiz?.at],
  );
  if (inFront !== reading) setReading(inFront);

  /** Open, and maybe at one file. */
  const [inventory, setInventory] = useState<{ path?: string | undefined } | null>(null);
  const closeInventory = () => {
    setInventory(null);
    document.querySelector<HTMLElement>(".dp-dots")?.focus({ preventScroll: true });
  };
  const choose = (one: Tab) => {
    setInventory(null);
    goTo(kept[one]);
  };
  const isWide = useMedia(ROOMY);
  // The server that cannot be read stands on the map and at the end of every request.
  // Pages that ask for nothing have no lines: that needs a word, too.
  const { closed, isAsked } = state.map;
  const hasFlows = data.overview.flows.length > 0;
  const isSilent = isAsked && !hasFlows && data.overview.pages.length > 0;
  const reasons = [
    ...data.overview.reasons
      .filter((reason) => !((closed || isSilent) && isEnd(reason)))
      .map(({ sentence }) => sentence),
    ...(isSilent
      ? [
          closed
            ? `No request from these pages to the ${closed.name} was found.`
            : "These pages send no request that was found, and this repository has no server.",
        ]
      : []),
  ];
  const { undo, redo } = state;
  const isOverview = tab === "overview";

  useEffect(() => {
    if (!isOverview) return;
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
  }, [undo, redo, isOverview]);

  // The tabs are neighbors in one row, and so are the websites.
  const row = useRef<HTMLElement>(null);
  const site = state.map.site;
  const shown = useRef({ tab, site });
  useLayoutEffect(() => {
    const was = shown.current;
    shown.current = { tab, site };
    const own = row.current;
    if (!own) return;
    const find = (one: Tab) => own.querySelector<HTMLElement>(`#panel-${one}`);
    if (was.tab !== tab) {
      const way = TABS.indexOf(tab) > TABS.indexOf(was.tab) ? 1 : -1;
      return slide(own, find(was.tab), find(tab), way);
    }
    // The map of the Overview moves its shapes itself.
    if (was.site === site || tab === "overview") return;
    const at = (id: string | undefined) => data.overview.apps.findIndex((app) => app.id === id);
    const from = at(site) > at(was.site) ? 90 : -90;
    move(
      find(tab),
      [
        { opacity: 0, transform: `translateX(${from}px)` },
        { opacity: 1, transform: "none" },
      ],
      460,
    );
  }, [tab, site, data]);

  const showItem = (item: Item) => {
    state.heal();
    state.select(item);
    goTo(kept.overview);
  };
  useImperativeHandle(ref, () => ({
    show: (of, what) => {
      const item = itemFor(state.map, of);
      if (!item) return;
      setInventory(null);
      showItem(item);
      if (what === "about") return;
      if (isWide) {
        // The whole map shows best how far it goes.
        state.select(undefined);
        state.close();
      }
      void state.breakIt(item, null);
    },
  }));
  // The homepage has its own.
  const Main = example ? "div" : "main";
  const panel = (one: Tab) => ({
    "aria-labelledby": `tab-${one}`,
    className: "dp-panel",
    id: `panel-${one}`,
    role: "tabpanel",
    ...(one === tab ? {} : { "data-behind": "" }),
  });

  return (
    <ReportsContext value={canReport ? { ...own, full } : null}>
      <header className="dp-header">
        <Name as={example ? "h2" : "h1"} name={source.name} />
        <Tabs onChoose={choose} tab={tab} />
        <div className="dp-end">
          {/* It keeps its room next to a request, so that nothing else moves. */}
          <button
            aria-label="Help"
            aria-pressed={state.isGuideOpen}
            className={`dp-help ${isOverview ? "" : "invisible"}`}
            onClick={state.isGuideOpen ? state.closeGuide : state.openGuide}
            title="How to read this map"
            type="button"
          >
            <Icon name="help" />
          </button>
          <SiteSwitch
            map={state.map}
            onChoose={(site) => {
              if (site === state.map.site) return;
              state.chooseSite(site);
              setAbout(null);
              // A request of the other website is not here.
              if (flowSite !== undefined && flowSite !== site) {
                if (tab === "flow") goTo("?tab=flow");
                else setKept({ ...kept, flow: "?tab=flow" });
              }
            }}
            site={state.map.site}
          />
          <Menu>
            {(close) => (
              <Toolbar
                close={close}
                isOverview={isOverview}
                more={menu}
                onInventory={() => setInventory({})}
                state={state}
                texts={written}
              />
            )}
          </Menu>
        </div>
      </header>
      {reasons.length > 0 && (hasFlows || tab !== "flow") && (
        <p className="dp-reasons">{reasons.map(displayText).join(" ")}</p>
      )}
      <Main className="dp-panels" ref={row as RefObject<HTMLDivElement | null>}>
        {visited.has("overview") && (
          <div {...panel("overview")}>
            {isWide ? (
              <AboutProject data={data}>
                <div className="dp-project-end">
                  <LooseEnds state={state} />
                  <QuizButton state={state} />
                </div>
              </AboutProject>
            ) : (
              <LooseEnds state={state} />
            )}
            <div aria-label="Overview" className="dp-main" role="group">
              {isWide ? (
                <OverviewMap isNarrow={inventory !== null} state={state} texts={written} />
              ) : (
                <OverviewList state={state} texts={written}>
                  <AboutProject data={data}>
                    <QuizButton state={state} />
                  </AboutProject>
                </OverviewList>
              )}
            </div>
          </div>
        )}
        {visited.has("flow") && (
          <div {...panel("flow")}>
            {hasFlows ? (
              <FlowTab
                about={about}
                data={watched}
                isShown={tab === "flow"}
                isWide={isWide}
                onForget={() => setAbout(null)}
                requests={requests}
                onSite={state.chooseSite}
                onOverview={(wanted) => {
                  const item = itemFor(state.map, wanted);
                  if (item) return showItem(item);
                  // It has no dot: then it is at least one of the other files.
                  if (state.map.others.some(({ path }) => path === wanted.path)) {
                    goTo(kept.overview);
                    setInventory({ path: wanted.path });
                  }
                }}
                search={kept.flow}
                site={state.map.site}
                source={source}
              />
            ) : (
              <NoActions
                onOverview={() => goTo(kept.overview)}
                why={
                  data.overview.pages.length === 0
                    ? "This project has no pages, and only a page starts a request here. The Overview shows how the server is built."
                    : reasons.join(" ") || "These pages send no request that was found."
                }
              />
            )}
          </div>
        )}
        {inventory && (
          <Inventory
            key={inventory.path ?? ""}
            onClose={closeInventory}
            path={inventory.path}
            state={state}
          />
        )}
      </Main>
    </ReportsContext>
  );
}
