import {
  type CSSProperties,
  type Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { displayText } from "../analysis-text";
import { DETAILED, SIMPLE, columnsFor, edgesOf, layoutOf } from "./flow-layout";
import { FlowStage, AREA_COLOR, type CameraState, type Point } from "./flow-stage";
import { colorOf, fitting, lookOf } from "./flow-look";
import { areaWords, placeWords } from "./flow-text";
import { MessageCard, NoteBody, Shape, StepIcon } from "./FlowParts";
import type { FlowGroupKind } from "@devmirror/shared";
import { type Journey, ANSWER, SCREEN } from "./journey";
import type { FlowState } from "./use-flow";

const groupKey = (group: FlowGroupKind) =>
  group === "answer" ? ANSWER : group === "screen" ? SCREEN : `group:${group}`;

/** Out of which shape one grows when the view changes, and into which it goes back. */
function originIn(before: Journey, now: Journey) {
  return (key: string): string | undefined => {
    const place = now.places.get(key);
    if (!place) return undefined;
    return before.view === "simple"
      ? (place.group ?? undefined) && groupKey(place.group as FlowGroupKind)
      : place.box?.steps[0]?.id;
  };
}

export interface SceneHandle {
  zoomBy: (factor: number) => void;
  follow: () => void;
  reset: () => void;
}

export function FlowScene({
  state,
  isStill,
  isLarge,
  isInPage,
  onCamera,
  onMoved,
  page,
  takeOrigin,
  ref,
}: {
  state: FlowState;
  isStill: boolean;
  isLarge: boolean;
  /** The page around it scrolls. */
  isInPage: boolean;
  onCamera: (camera: CameraState) => void;
  onMoved: (isMoved: boolean) => void;
  /** What the page is called on which it starts. */
  page: string;
  /** Where it was opened in the window, once. The picture grows from there. */
  takeOrigin: () => Point | null;
  ref: Ref<SceneHandle>;
}) {
  const { at, isMoving, landed, message, note, screen, speed, texts, way } = state;
  const journey = state.journey as Journey;
  const { view } = journey;
  const [seen, setSeen] = useState({ w: window.innerWidth, h: window.innerHeight });
  useEffect(() => {
    const onResize = () => setSeen({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  // For the whole window: an open panel does not turn everything around.
  const layout = useMemo(
    () =>
      layoutOf(
        journey,
        view === "simple"
          ? SIMPLE
          : { ...DETAILED, columns: columnsFor(journey, seen.w - 40, seen.h - 375) },
      ),
    [journey, view, seen],
  );
  const edges = useMemo(() => edgesOf(journey, layout), [journey, layout]);
  const [stage] = useState(() => new FlowStage());
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const before = useRef<{ journey: Journey; route: string } | null>(null);
  const events = useRef({ onCamera, onMoved, onLanded: state.onLanded });
  useLayoutEffect(() => {
    events.current = { onCamera, onMoved, onLanded: state.onLanded };
  });

  useImperativeHandle(ref, () => ({
    zoomBy: (factor) => stage.zoomBy(factor),
    follow: () => stage.follow(),
    reset: () => stage.reset(),
  }));

  useLayoutEffect(() => {
    const [own, picture] = [root.current, canvas.current];
    if (!own || !picture) return;
    stage.mount(own, picture, {
      onCamera: (camera) => events.current.onCamera(camera),
      onMoved: (isMoved) => events.current.onMoved(isMoved),
    });
    const fit = () =>
      stage.resize(own.clientWidth, own.clientHeight, Math.min(2, window.devicePixelRatio || 1));
    fit();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(fit);
    observer?.observe(own);
    return () => {
      observer?.disconnect();
      stage.unmount();
    };
  }, [stage]);

  useLayoutEffect(() => stage.setStill(isStill), [stage, isStill]);
  useLayoutEffect(() => stage.setInPage(isInPage), [stage, isInPage]);

  const route = `${way?.flow.id} ${way?.start.id} ${way?.target.id}`;
  useLayoutEffect(() => {
    const old = before.current;
    before.current = { journey, route };
    const isSame = old?.route === route;
    stage.show(
      journey,
      layout,
      edges,
      view === "detailed",
      isSame ? originIn(old.journey, journey) : undefined,
    );
  }, [stage, journey, layout, edges, route, view]);

  const tone = message?.tone ?? "way";
  const isOpen = !isMoving;
  // The size of the texts first: the camera and the room for the note depend on it.
  useLayoutEffect(
    () => stage.measure(tone, isLarge),
    [stage, tone, message, note, isOpen, isLarge],
  );

  useLayoutEffect(() => {
    if (isMoving) stage.travel(at, speed, () => events.current.onLanded());
    else stage.jump(at);
    // The speed counts from the next step on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, journey, at, isMoving]);

  useLayoutEffect(() => {
    const from = takeOrigin();
    if (!from || !root.current) return;
    const { left, top } = root.current.getBoundingClientRect();
    // The message and its note wait until there is room for them.
    root.current.dataset["grows"] = "";
    stage.growFrom({ x: from.x - left, y: from.y - top });
  }, [stage, route, takeOrigin]);

  const chosen = state.opened?.place;
  useEffect(() => {
    if (chosen !== undefined) stage.reveal(chosen);
  }, [stage, chosen]);

  const attach = useCallback(
    (key: string) => (element: HTMLElement | null) => stage.attachStep(key, element),
    [stage],
  );

  const total = journey.visits.length;

  return (
    <div className={`df-stage ${isLarge ? "is-large" : ""}`} data-view={view} ref={root}>
      <canvas aria-hidden="true" className="absolute inset-0 size-full" ref={canvas} />
      <div className="df-world" ref={(element) => stage.attachWorld(element)}>
        {layout.areas.map(({ key, w, x }) => (
          <div
            className="df-area"
            key={key}
            style={{ left: x, width: w, "--own": AREA_COLOR[key] } as CSSProperties}
          >
            <h3>{displayText(areaWords(key, state.way?.flow, journey.closed).name)}</h3>
            <p>{displayText(areaWords(key, state.way?.flow, journey.closed).meaning)}</p>
          </div>
        ))}
        {[...journey.places.values()].map((place) => {
          const cell = layout.cells.get(place.key);
          if (!cell) return null;
          const look = lookOf(journey, landed, place.key);
          const words = placeWords(place, texts, journey.ending, page);
          const number = journey.visits.findIndex((visit) => visit.place === place.key);
          const detail = place.sometimes ? "only sometimes" : words.detail;
          const isBare = place.area === null;
          const room = cell.w - 54;
          return (
            <button
              aria-label={`${
                number === -1 ? "Not reached" : `Step ${number + 1} of ${total}`
              }: ${displayText(words.name)}${detail === "" ? "" : `, ${displayText(detail)}`}`}
              aria-pressed={state.opened?.place === place.key}
              className={`df-step ${place.sometimes ? "is-sometimes" : ""} ${isBare ? "is-bare" : ""}`}
              data-kind={place.kind}
              data-look={look}
              data-step={place.key}
              key={place.key}
              onClick={() => {
                if (!stage.tookClick()) state.open(place.key);
              }}
              onFocus={({ currentTarget }) => {
                if (currentTarget.matches(":focus-visible")) stage.reveal(place.key);
              }}
              ref={attach(place.key)}
              style={
                {
                  width: cell.w,
                  height: cell.h,
                  "--own": colorOf(place),
                } as CSSProperties
              }
              title={displayText(detail === "" ? words.name : `${words.name}, ${detail}`)}
              type="button"
            >
              <span className="df-push">
                {!isBare && <Shape h={cell.h} kind={place.kind} w={cell.w} />}
                {place.kind !== "lost" && <StepIcon kind={place.kind} />}
                {!isBare && (
                  <span className="df-step-text">
                    <b style={{ fontSize: fitting(words.name, room, view === "simple" ? 16 : 14) }}>
                      {displayText(words.name)}
                    </b>{" "}
                    {detail !== "" && <small>{displayText(detail)}</small>}
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>
      <div className="df-message" ref={(element) => stage.attachMessage(element)}>
        {message && (
          <MessageCard
            isBroken={!isMoving && journey.visits[landed]?.fate === "lost"}
            key={message.tone}
            message={message}
          />
        )}
      </div>
      <div
        className={`df-note is-${note?.tone ?? "plain"} ${isOpen ? "is-open" : ""} ${screen ? "is-screen" : ""}`}
        data-keep=""
        ref={(element) => stage.attachNote(element)}
      >
        {note && (
          <div key={landed}>
            <NoteBody note={note} page={page} screen={screen} state={state} />
          </div>
        )}
      </div>
    </div>
  );
}
