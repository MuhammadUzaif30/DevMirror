import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { displayText } from "../analysis-text";
import { useMedia } from "../map/media";
import { placeId } from "./flow-choices";
import { ChoiceRow, TargetList } from "./FlowChoices";
import type { CameraState, Point } from "./flow-stage";
import { ONLY_POSSIBLE, placeWords } from "./flow-text";
import { FlowPanel, type Wanted } from "./FlowPanel";
import { FlowScene, type SceneHandle } from "./FlowScene";
import { ActionList, Preview } from "./FlowStart";
import type { Entry } from "./flow-start";
import { colorOf, lookOf } from "./flow-look";
import { EndButtons } from "./EndButtons";
import { FlowStory } from "./FlowStory";
import { Glide } from "./Glide";
import { Icon } from "./icons";
import { namesOf } from "./naming";
import type { ProjectData, ProjectSource } from "./source";
import type { Requests } from "./use-flows";
import { type About, useStart } from "./use-start";
import { SPEEDS, type FlowState, useChoices, useFlow } from "./use-flow";
import "./flow.css";

const REDUCED = "(prefers-reduced-motion: reduce)";

/** The example on the homepage, with what surrounds it. */
const EXAMPLE = "[data-example]";

const isTyping = (target: Element | null) =>
  target?.closest("input, textarea, select, [contenteditable]") != null;

/** Full screen, or at least the full window if the browser says no. */
function usePresenting(root: React.RefObject<HTMLElement | null>) {
  const [isPresenting, setIsPresenting] = useState(false);
  useEffect(() => {
    const onChange = () => {
      if (!document.fullscreenElement) setIsPresenting(false);
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  // The pointer hides when nobody moves it.
  useEffect(() => {
    const own = root.current;
    if (!isPresenting || !own) return;
    let timer = 0;
    const show = () => {
      own.classList.remove("is-pointerless");
      window.clearTimeout(timer);
      timer = window.setTimeout(() => own.classList.add("is-pointerless"), 3000);
    };
    show();
    own.addEventListener("pointermove", show);
    return () => {
      window.clearTimeout(timer);
      own.removeEventListener("pointermove", show);
      own.classList.remove("is-pointerless");
    };
  }, [isPresenting, root]);
  return {
    isPresenting,
    present: () => {
      setIsPresenting(true);
      root.current?.requestFullscreen?.().catch(() => undefined);
    },
    leave: () => {
      setIsPresenting(false);
      if (document.fullscreenElement) document.exitFullscreen().catch(() => undefined);
    },
  };
}

export function FlowTab({
  source,
  data,
  search,
  site,
  isShown,
  isWide,
  about,
  onForget,
  onSite,
  onOverview,
  requests,
}: {
  source: ProjectSource;
  data: ProjectData;
  search: string;
  site: string | undefined;
  isShown: boolean;
  isWide: boolean;
  about: About;
  onForget: () => void;
  /** The action that was found is on another website. */
  onSite: (site: string) => void;
  /** Shows a part of the project in the Overview. */
  onOverview: (wanted: Wanted) => void;
  requests: Requests;
}) {
  const isStill = useMedia(REDUCED);
  const isExample = source.example !== undefined;
  // A phone has no stage: nothing travels there.
  const state = useFlow(data, search, isShown, isStill || !isWide, requests);
  const choices = useChoices(data, site, state);
  const root = useRef<HTMLDivElement>(null);
  const scene = useRef<SceneHandle>(null);
  const [camera, setCamera] = useState<CameraState>({ isOwn: false, isClose: false });
  const [isMoved, setIsMoved] = useState(false);
  const { isPresenting, leave, present } = usePresenting(root);
  const { at, chosen, isPlaying, journey, moveTo, opened, way } = state;
  const isReady = isShown && isWide && journey !== null;
  const opening = chosen
    ? `${chosen.flow.id} ${(way?.start ?? chosen.flow.starts[0])?.id ?? ""}`
    : undefined;
  const beginning = useStart(data, site, about, opening);
  const tab = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLButtonElement>(null);
  const listId = useId();
  /** The flow over which the list was opened. Another flow closes it. */
  const [listOf, setListOf] = useState<string | null>(null);
  const isListOpen = opening === undefined || listOf === opening;
  const isOverStage = opening !== undefined && isListOpen;
  const origin = useRef<Point | null>(null);
  const takeOrigin = useCallback(() => {
    const from = origin.current;
    origin.current = null;
    return from;
  }, []);

  const watch = (entry: Entry) => {
    // The picture grows out of the button, if nothing has to be chosen first.
    const from = tab.current?.querySelector(".df-go")?.getBoundingClientRect();
    origin.current =
      from && entry.flow.targets.length === 1
        ? { x: from.left + from.width / 2, y: from.top + from.height / 2 }
        : null;
    setListOf(null);
    if (beginning.query !== "") beginning.search("");
    beginning.select(entry.key);
    // The list goes away: what follows is at Play.
    (document.activeElement as HTMLElement | null)?.blur();
    if (entry.site !== undefined && entry.site !== site) onSite(entry.site);
    state.start({ flow: entry.flow.id, start: entry.start.id });
  };
  const closeList = () => {
    setListOf(null);
    strip.current?.focus();
  };

  // Before anything has the focus, the arrows already belong to the list.
  const isBeginning = isShown && chosen === null && !isExample;
  useEffect(() => {
    if (!isBeginning) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (document.activeElement !== document.body) return;
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      tab.current?.querySelector<HTMLElement>("[data-current]")?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [isBeginning]);

  useEffect(() => {
    if (!isOverStage) return;
    tab.current?.querySelector<HTMLElement>("[data-current]")?.focus();
    const onDown = ({ target }: PointerEvent) => {
      if (!(target as Element | null)?.closest(".df-rail")) setListOf(null);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [isOverStage]);

  useEffect(() => {
    if (!isShown || journey === null) return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as Element | null;
      // Next to the example, the keys move the homepage.
      if (isExample && !target?.closest(EXAMPLE)) return;
      if (event.ctrlKey || event.metaKey || event.altKey || isTyping(target)) return;
      if (target?.closest(".dp-tabs, .dp-menu, .dp-inventory, .dp-popover, .df-drawer")) return;
      const last = (state.journey?.visits.length ?? 1) - 1;
      const stop = (to: number) => {
        state.pause();
        moveTo(Math.max(0, Math.min(last, to)));
      };
      switch (event.key) {
        case " ": {
          const button = target?.closest<HTMLElement>("button, a, [role=button]");
          // With the keyboard, Space presses what has the focus.
          if (button?.matches(":focus-visible") && !isPresenting) return;
          button?.blur();
          if (isPlaying) state.pause();
          else state.play();
          break;
        }
        case "ArrowRight":
          stop(at + 1);
          break;
        case "ArrowLeft":
          stop(at - 1);
          break;
        case "Home":
          stop(0);
          break;
        case "End":
          stop(last);
          break;
        case "s":
        case "S":
          state.setView(state.view === "simple" ? "detailed" : "simple");
          break;
        case "p":
        case "P":
          if (!isWide) return;
          if (isPresenting) leave();
          else {
            state.close();
            present();
          }
          break;
        case "Escape":
          if (isPresenting) leave();
          else if (opened) state.close();
          else return;
          break;
        default:
          return;
      }
      event.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  // Back to the step that was opened, when its panel closes.
  const from = useRef<string | undefined>(undefined);
  const openedPlace = opened?.place;
  useEffect(() => {
    if (openedPlace === undefined && from.current !== undefined) {
      const button = [...(root.current?.querySelectorAll<HTMLElement>("[data-step]") ?? [])].find(
        ({ dataset }) => dataset["step"] === from.current,
      );
      button?.focus({ preventScroll: true });
    }
    from.current = openedPlace;
  }, [openedPlace]);

  // Choosing takes the pressed button away: the keyboard goes on at Play.
  const isReadyToPlay = isShown && journey !== null;
  useEffect(() => {
    if (!isReadyToPlay || document.activeElement !== document.body) return;
    root.current
      ?.querySelector<HTMLElement>(".df-play, .df-controls button:not(:disabled)")
      ?.focus({ preventScroll: true });
  }, [isReadyToPlay, opening]);

  const start = way?.start ?? chosen?.flow.starts[0];
  const names = namesOf(data);
  const page = start ? names.page(placeId(start)) : "";
  const title = chosen && start ? names.action(chosen.flow.id, start.id) : "";

  const flow = chosen && (
    <div className={`df-flow ${isPresenting ? "is-presenting" : ""}`} data-flow="" ref={root}>
      {isPresenting ? (
        <h2 className="df-title">{displayText(title)}</h2>
      ) : (
        <div className="df-top">
          <ChoiceRow choices={choices} data={data} state={state} />
          <p className="df-basis">
            {way?.target.routeId != null && way.target.certainty === "possible"
              ? `${ONLY_POSSIBLE} `
              : ""}
            Read from the code. Nothing was run.
          </p>
          {isReady && !isPresenting && (
            <div className="df-camera" data-keep="">
              {isMoved && (
                <button className="dp-button" onClick={() => scene.current?.reset()} type="button">
                  Reset
                </button>
              )}
              {state.view === "detailed" && (
                <>
                  {camera.isOwn && (
                    <button
                      className="dp-button dp-strong"
                      onClick={() => scene.current?.follow()}
                      type="button"
                    >
                      Follow
                    </button>
                  )}
                  <button
                    aria-label="Zoom out"
                    className="dp-button dp-icon"
                    onClick={() => scene.current?.zoomBy(0.8)}
                    type="button"
                  >
                    <Icon name="minus" />
                  </button>
                  <button
                    aria-label="Zoom in"
                    className="dp-button dp-icon"
                    onClick={() => scene.current?.zoomBy(1.25)}
                    type="button"
                  >
                    <Icon name="plus" />
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      )}
      {way && journey ? (
        <>
          <div className="df-middle">
            {isWide ? (
              <FlowScene
                isInPage={isExample && !isPresenting}
                isLarge={isPresenting}
                isStill={isStill}
                onCamera={setCamera}
                onMoved={setIsMoved}
                page={page}
                ref={scene}
                state={state}
                takeOrigin={takeOrigin}
              />
            ) : (
              <FlowStory page={page} state={state} />
            )}
            {opened && !isPresenting && (
              <FlowPanel
                key={opened.place + (opened.step?.id ?? "")}
                onOverview={onOverview}
                source={source}
                state={state}
              />
            )}
          </div>
          <p aria-live="polite" className="sr-only">
            {isShown && !state.isMoving ? displayText(state.words) : ""}
          </p>
          <Controls
            isPresenting={isPresenting}
            isWide={isWide}
            onPresent={() => {
              state.close();
              present();
            }}
            state={state}
          />
        </>
      ) : (
        <div className="df-welcome df-targets">
          <h2>Which one?</h2>
          <p className="text-muted">
            The code allows both. Which of them it is depends on what the user chooses on the page.
          </p>
          <TargetList
            current={undefined}
            flow={chosen.flow}
            onChoose={(target) =>
              state.start({ flow: chosen.flow.id, start: state.address.start, target })
            }
          />
        </div>
      )}
    </div>
  );

  return (
    <div className="df-tab" data-is={chosen ? "open" : "start"} ref={tab}>
      <div
        className="df-rail"
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !isOverStage) return;
          event.preventDefault();
          closeList();
        }}
      >
        {chosen && (
          <button
            aria-controls={listId}
            aria-expanded={isListOpen}
            className="df-strip"
            onClick={() => setListOf(isListOpen ? null : (opening ?? null))}
            ref={strip}
            type="button"
          >
            <Icon name="list" />
            <span>All actions</span>
          </button>
        )}
        <div
          aria-hidden={isListOpen ? undefined : true}
          className="df-drawer"
          data-is={isListOpen ? "open" : "closed"}
          id={listId}
          inert={!isListOpen}
        >
          {isOverStage && (
            <button
              aria-label="Close the list"
              className="dp-button dp-icon df-shut"
              onClick={closeList}
              type="button"
            >
              <Icon name="close" />
            </button>
          )}
          <ActionList
            about={about}
            absence={state.absence}
            data={data}
            isWide={isWide}
            onForget={onForget}
            onOpen={watch}
            opened={opening}
            requests={requests}
            start={beginning}
          />
        </div>
      </div>
      {flow ??
        (isWide && beginning.entry && (
          <Preview data={data} entry={beginning.entry} isWide onOpen={watch} />
        ))}
    </div>
  );
}

/** One bar for everything that moves the message. */
function Controls({
  state,
  isWide,
  isPresenting,
  onPresent,
}: {
  state: FlowState;
  isWide: boolean;
  isPresenting: boolean;
  onPresent: () => void;
}) {
  const { at, isPlaying, landed, moveTo, speed, texts, view } = state;
  const journey = state.journey as NonNullable<FlowState["journey"]>;
  const last = journey.visits.length - 1;
  const stop = (to: number) => {
    state.pause();
    moveTo(to);
  };
  const isOver = landed === last;
  const names = useMemo(
    () =>
      journey.visits.map(({ place: key }) => {
        const place = journey.places.get(key);
        return place
          ? { name: placeWords(place, texts, journey.ending).name, color: colorOf(place) }
          : { name: "", color: "" };
      }),
    [journey, texts],
  );
  const marks = (
    <ol aria-label="Steps" className="df-marks">
      {journey.visits.map(({ key, place }, i) => (
        <li key={key}>
          <button
            aria-current={i === at ? "step" : undefined}
            aria-label={`Step ${i + 1}: ${displayText(names[i]?.name ?? "")}`}
            className="df-mark"
            data-is={
              i > landed
                ? "ahead"
                : lookOf(journey, landed, place) === "failed" && i >= journey.failsAt
                  ? "failed"
                  : i === landed
                    ? "now"
                    : "done"
            }
            onClick={() => stop(i)}
            title={displayText(names[i]?.name ?? "")}
            type="button"
          />
        </li>
      ))}
    </ol>
  );
  if (isPresenting) return <div className="df-controls">{marks}</div>;
  return (
    <div aria-label="Controls" className="df-controls" role="group">
      <button
        aria-label="Back"
        className="dp-button dp-icon"
        disabled={at === 0}
        onClick={() => stop(at - 1)}
        title="Back (←)"
        type="button"
      >
        <Icon name="back" />
      </button>
      {isWide && (
        <button
          className="dp-button df-play"
          onClick={() => (isPlaying ? state.pause() : state.play())}
          title={`${isPlaying ? "Pause" : "Play"} (Space)`}
          type="button"
        >
          <Icon name={isPlaying ? "pause" : isOver ? "undo" : "play"} />
          {isPlaying ? "Pause" : isOver ? "Replay" : "Play"}
        </button>
      )}
      <button
        aria-label="Next"
        className="dp-button dp-icon"
        disabled={at === last}
        onClick={() => stop(at + 1)}
        title="Next (→)"
        type="button"
      >
        <Icon className="rotate-180" name="back" />
      </button>
      {marks}
      {isWide && isOver && !isPlaying && <EndButtons state={state} />}
      <span className="df-count">
        {landed + 1} of {last + 1}
      </span>
      {isWide && (
        <Glide aria-label="Speed" className="dp-switch" role="group">
          {SPEEDS.map((one) => (
            <button
              aria-pressed={one === speed}
              key={one}
              onClick={() => state.setSpeed(one)}
              type="button"
            >
              {one}x
            </button>
          ))}
        </Glide>
      )}
      <Glide aria-label="How much is shown" className="dp-switch" role="group">
        {(["simple", "detailed"] as const).map((one) => (
          <button
            aria-pressed={one === view}
            key={one}
            onClick={() => state.setView(one)}
            title="S"
            type="button"
          >
            {one === "simple" ? "Simple" : "Detailed"}
          </button>
        ))}
      </Glide>
      {isWide && (
        <button className="dp-button" onClick={onPresent} title="Present (P)" type="button">
          Present
        </button>
      )}
    </div>
  );
}
