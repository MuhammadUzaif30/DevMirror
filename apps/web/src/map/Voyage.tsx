import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { displayText } from "../analysis-text";
import {
  FLIGHT_MS,
  type Flight,
  type Round,
  STILL,
  flightTo,
  framesOf,
  onTheWay,
  shifted,
} from "./flight";
import { GraphView, type GraphViewProps, type Inset, type MapHandle } from "./GraphView";
import { Loading } from "./messages";
import { nameOf } from "./model";

/** A map that is ready to be drawn. */
export interface MapView {
  /** Another one: another place. The same: the same place with other lines, or a file selected. */
  id: string;
  /** Of the folder that is spread out, or of the file in the middle. */
  path: string;
  props: Omit<GraphViewProps, "isFirst" | "onReady">;
}

type Layer = MapView & { serial: number };

interface Layers {
  now: Layer | undefined;
  /** Where the reader comes from: still there until the flight is over. */
  old: Layer | undefined;
}

/** The names come back when it is nearly there: before, they would only be a blur. */
const NAMES_MS = 430;
/** So long nobody needs to be told that something is still on its way. */
const PATIENCE_MS = 900;

const isCalm = () =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
  typeof Element.prototype.animate !== "function";

/**
 * The map, and the way from one folder to the next. Opening a ring flies into it: it grows
 * until it is the whole map, while what was around it goes past the edges. Going back is the
 * same way backwards. It starts with the click, also if what is inside is still on its way.
 */
export function Voyage({
  view,
  goal,
  inset,
  onGone,
}: {
  /** Undefined while the map of the next place is not there yet. */
  view: MapView | undefined;
  /** Where the address says that the reader is, or wants to be. */
  goal: string;
  inset: Inset;
  /** What had the keyboard is not there any more. */
  onGone: () => void;
}) {
  const [layers, setLayers] = useState<Layers>({ now: undefined, old: undefined });
  const [isFlying, setIsFlying] = useState(false);
  /** The last map that is at its place: before, nobody should see it. */
  const [ready, setReady] = useState(0);
  const [isSlow, setIsSlow] = useState(false);
  const { now, old } = layers;

  if (view && (view.id !== now?.id || view.props !== now.props)) {
    if (view.id === now?.id) {
      setLayers({ now: { ...now, props: view.props }, old });
    } else {
      setLayers({ now: { ...view, serial: (now?.serial ?? 0) + 1 }, old: now });
      setIsFlying(now !== undefined);
    }
  }

  const root = useRef<HTMLDivElement>(null);
  const handles = useRef(new Map<number, MapHandle>());
  /** What moves right now, and since when. */
  const flight = useRef<{ serial: number; way: Flight; start: number; running: Animation[] }>(
    undefined,
  );
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  const stop = useCallback(() => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
    flight.current?.running.forEach((one) => one.cancel());
    flight.current = undefined;
  }, []);
  useEffect(() => stop, [stop]);

  /** The part of the window that nothing lies over. */
  const free = useCallback((): Round => {
    const { width = 0, height = 0 } = root.current?.getBoundingClientRect() ?? {};
    const [w, h] = [width - inset.left - inset.right, height - inset.top - inset.bottom];
    return { x: inset.left + w / 2, y: inset.top + h / 2, r: Math.max(40, Math.min(w, h) * 0.42) };
  }, [inset]);

  /** Where a ring of a map is at this moment, and how fast it moves. */
  const nowAt = useCallback((serial: number, ring: Round) => {
    const own = flight.current;
    return own?.serial === serial
      ? onTheWay(own.way, performance.now() - own.start, ring)
      : { at: shifted(ring, STILL), speed: [0, 0, 0] as [number, number, number] };
  }, []);

  const wanted = now !== undefined && goal !== now.path ? goal : undefined;
  const serial = now?.serial;
  const path = now?.path;

  // The way out of here starts at once, as far as it is known.
  useEffect(() => {
    if (serial === undefined || path === undefined || isCalm()) return;
    const own = handles.current.get(serial);
    if (!own) return;
    const isBack = wanted === undefined;
    // The reader has thought better of it: back to where the map was.
    if (
      isBack &&
      (flight.current?.serial !== serial || flight.current.way.to === flight.current.way.base)
    )
      return;

    const middle = free();
    const inside = isBack ? undefined : own.ringOf(wanted);
    const base = inside ?? own.ringOf(path) ?? middle;
    const { at, speed } = nowAt(serial, base);
    const to = isBack ? base : inside ? middle : { ...middle, r: base.r * 0.5 };
    const way = flightTo(base, at, to, speed);
    const before = flight.current?.running ?? [];
    const running = [
      own.stage.animate(framesOf(way, base), { duration: FLIGHT_MS, fill: "forwards" }),
    ];
    before.forEach((one) => one.cancel());
    timers.current.forEach(clearTimeout);
    flight.current = { serial, way, start: performance.now(), running };
    timers.current = isBack
      ? [setTimeout(() => setIsFlying(false), NAMES_MS), setTimeout(stop, FLIGHT_MS)]
      : [setTimeout(() => setIsSlow(true), PATIENCE_MS)];
    setIsFlying(true);
  }, [serial, path, wanted, free, nowAt, stop]);

  const land = useCallback(() => {
    stop();
    setIsFlying(false);
    setLayers(({ now }) => ({ now, old: undefined }));
  }, [stop]);

  /** The next map is drawn: from here on, both move together. */
  const onReady = useCallback(
    (layer: Layer, from: Layer | undefined, handle: MapHandle) => {
      handles.current.set(layer.serial, handle);
      setReady(layer.serial);
      if (!from) return;
      setIsSlow(false);
      const before = handles.current.get(from.serial);
      if (!before || isCalm()) return land();

      // The same folder on both maps: what is opened, or what the reader comes out of.
      const opened = before.ringOf(layer.path);
      const own = handle.ringOf(layer.path);
      const left = handle.ringOf(from.path);
      const area = before.ringOf(from.path);
      const isIn = opened !== undefined && own !== undefined;
      const middle = free();
      const [there, here] = isIn ? [opened, own] : left && area ? [area, left] : [middle, middle];
      const hasShared = isIn || (left !== undefined && area !== undefined);
      const { at, speed } = nowAt(from.serial, there);
      const way = flightTo(here, at, here, speed);
      // What is in front fades: a ring that is opened covers the old one, and the one that
      // the reader comes out of lies on the new map until it is a ring again.
      const running = [
        handle.stage.animate(
          framesOf(way, here, { from: 0, to: 1, start: 0, end: isIn ? 260 : 200 }),
          { duration: FLIGHT_MS, fill: "backwards" },
        ),
        before.stage.animate(
          framesOf(
            hasShared ? way : flightTo(there, at, { ...there, r: there.r * 1.3 }, speed),
            there,
            { from: 1, to: 0, start: isIn ? 120 : 60, end: isIn ? 420 : 380 },
          ),
          { duration: FLIGHT_MS, fill: "forwards" },
        ),
      ];
      stop();
      flight.current = { serial: layer.serial, way, start: performance.now(), running };
      timers.current = [
        setTimeout(() => setIsFlying(false), NAMES_MS),
        setTimeout(land, FLIGHT_MS),
      ];
    },
    [free, nowAt, stop, land],
  );

  // The keyboard cannot stay on a map that leaves.
  const leaving = old?.serial;
  useLayoutEffect(() => {
    if (leaving === undefined) return;
    const known = handles.current;
    const own = root.current?.querySelector(`[data-serial="${leaving}"]`);
    if (own?.contains(document.activeElement)) onGone();
    return () => {
      known.delete(leaving);
    };
  }, [leaving, onGone]);

  if (!now) return <Loading>Drawing the map...</Loading>;

  // The one that is left lies on top on the way out, and below on the way in.
  const isOut = old !== undefined && !(old.path === "" || now.path.startsWith(`${old.path}/`));

  return (
    <div className="dm-voyage" data-flying={isFlying || undefined} ref={root}>
      {[...(old ? [old] : []), now].map((layer) => {
        const isOld = layer !== now;
        return (
          <div
            className={[
              "dm-layer",
              isOld && "is-old",
              isOld && isOut && "is-front",
              // Only now: until the next one is drawn, this one is all there is.
              isOld && now.serial <= ready && "is-leaving",
              layer.serial > ready && "is-coming",
            ]
              .filter(Boolean)
              .join(" ")}
            data-serial={layer.serial}
            inert={isOld}
            key={layer.serial}
          >
            <GraphView
              {...layer.props}
              isFirst={layer.serial === 1}
              onReady={(handle) => onReady(layer, layer === now ? old : undefined, handle)}
            />
          </div>
        );
      })}
      {isSlow && wanted !== undefined && (
        <p className="dm-wait" role="status">
          Opening {wanted === "" ? "the whole project" : displayText(nameOf(wanted))}...
        </p>
      )}
    </div>
  );
}
