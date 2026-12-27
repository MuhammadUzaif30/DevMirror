import type { AnalysisRelation, AnalysisSymbol } from "@devmirror/shared";
import {
  ConnectionMode,
  type Node,
  Position,
  ReactFlow,
  type ReactFlowInstance,
  type Viewport,
  ViewportPortal,
} from "@xyflow/react";
import "@xyflow/react/base.css";
import {
  type CSSProperties,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { count, displayText } from "../analysis-text";
import { type Placed, arrange, curvesOf, makeRoom, pushed, type Side, sideOf } from "./arrange";
import { Icon } from "../project/icons";
import type { Round } from "./flight";
import { HoverCard } from "./HoverCard";
import type { Hue } from "./hues";
import { Actions, LookContext, type Look, createLook, useLook } from "./look";
import { MAX_DRAWN_ARROWS } from "./layout";
import {
  type BoxNode,
  BoxMark,
  type LandNode,
  LandMark,
  type LineEdge,
  LineMark,
  LineShape,
  type NameNode,
  NameMark,
  type TextNode,
  TextMark,
  type Ticks,
} from "./marks";
import { EVERYTHING, type Filter, type MapNode, folderOf } from "./model";
import { Ring } from "./Ring";
import { RING_RADIUS, RING_ROOM } from "./ring-parts";
import {
  HERE,
  type Line,
  type Lines,
  type Scene,
  anchorsOf,
  boxOf,
  directLines,
  endsOf,
  endsText,
  linesOf,
} from "./scene";
import { type Point, pointOn } from "./shape";
import type { Lines as SourceLines } from "./source-text";
import { areaText, arrowText, asideText, confidenceText } from "./words";

const nodeTypes = { land: LandMark, name: NameMark, box: BoxMark, text: TextMark };
const edgeTypes = { line: LineMark };
const HUES: readonly Hue[] = [
  "blue",
  "gold",
  "coral",
  "teal",
  "orchid",
  "sky",
  "lime",
  "rose",
  "plain",
  "hub",
];
// React Flow asks where lines start and end; the lines here know it themselves. This
// is the same place as that of `Anchor`, known before the page is measured.
const HANDLES = [
  { type: "source" as const, position: Position.Right, x: 0, y: 0, width: 1, height: 1 },
];
const sized = (size: number) => ({
  width: size,
  height: size,
  measured: { width: size, height: size },
  handles: HANDLES,
});
const POINT = sized(1);
const MIN_ZOOM = 0.05;
const MAX_ZOOM = 3;
/** Leaving a box for the next one must not flash. */
const HOVER_DELAY_MS = 60;
/** So many boxes can say how they are connected with the selected file. */
const MAX_NOTES = 8;
/** So many lines appear step by step. More would need more layers than can be drawn in time. */
const MAX_WAVE = 80;
/** With so many neighbors, a file can still be open in the middle of them. */
const MAX_AROUND_RING = 12;
/** What keeps its size on the screen, as far as it is shown. */
const SCALED =
  ".dm-label:not(.is-hidden), .dm-text-mark:not(.is-hidden), .dm-name, .dm-line-text, .dm-badge";
/** As long as the fade in map.css. */
const FADE_MS = 120;

const prefersLessMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** What moves a whole map needs to know about it. */
export interface MapHandle {
  /** Everything that is drawn, without the buttons over it. */
  stage: HTMLElement;
  /** Where the folder of a path is on the screen, or the one that it is in. */
  ringOf: (path: string) => Round | undefined;
}

/** The part of the window that nothing lies over. */
export interface Inset {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface Inside {
  fileId: string;
  symbols: readonly AnalysisSymbol[];
  total: number;
  relations: readonly AnalysisRelation[];
  /** Whether these are all: it also draws what is not there as nothing. */
  hasAllRelations: boolean;
}

interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const overlap = (a: Rect, b: Rect) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** Which names have room at a zoom, the important ones first. */
function namedAt(
  scene: Scene,
  placed: Placed,
  zoom: number,
  first: ReadonlySet<string>,
  selected: string | undefined,
): Pick<Look, "named" | "moved"> {
  const named = new Set<string>();
  const moved = new Map<string, Side>();
  /** What is too small to be in the way, unless there is a choice. */
  const small: Rect[] = [];
  const taken: Rect[] = [];
  const opened = new Set([...scene.boxes.values()].map(({ home }) => home));
  const wide = (text: string, size: number) => Math.min(displayText(text).length, 40) * size * 0.58;
  const under = ({ x, y }: Point, r: number, width: number, height: number): Rect => ({
    left: x * zoom - width / 2 - 5,
    right: x * zoom + width / 2 + 5,
    top: (y + r) * zoom + 2,
    bottom: (y + r) * zoom + 6 + height,
  });

  const beside = (side: Side, { x, y }: Point, r: number, width: number): Rect => ({
    left: side === "left" ? (x - r) * zoom - width - 10 : (x + r) * zoom + 2,
    right: side === "left" ? (x - r) * zoom - 2 : (x + r) * zoom + width + 10,
    top: y * zoom - 9,
    bottom: y * zoom + 9,
  });

  for (const land of scene.lands) {
    const at = placed.names.get(land.key);
    if (!at) continue;
    const width = Math.max(wide(land.name, land.outside ? 16 : 22), wide(areaText(land), 12.5));
    const left = at.x * zoom - (at.align === "end" ? width : at.align === "middle" ? width / 2 : 0);
    taken.push({ left, right: left + width, top: at.y * zoom - 26, bottom: at.y * zoom + 20 });
  }
  // A name must not lie on what can be hit.
  for (const [key, { x, y, r }] of placed.boxes) {
    // The circle of an open folder is around names.
    if (opened.has(key)) continue;
    const isTiny = r * zoom < 9;
    const size = isTiny ? r : r * 0.8;
    (isTiny ? small : taken).push({
      left: (x - size) * zoom,
      right: (x + size) * zoom,
      top: (y - size) * zoom,
      bottom: (y + size) * zoom,
    });
  }

  const wanted: { id: string; rect: Rect; others?: [Side, Rect][]; order: number }[] = [];
  const crowded = new Set(placed.groups.map(({ home }) => home));

  placed.groups.forEach(({ text, x, y }, index) =>
    wanted.push({
      id: `text:${index}`,
      rect: under({ x, y }, 0, wide(text, 12.5), 16),
      order: 5e8,
    }),
  );
  if (placed.aside)
    wanted.push({ id: "text:aside", rect: under(placed.aside, 0, 0, 0), order: 9e8 });

  for (const box of scene.boxes.values()) {
    const at = placed.boxes.get(box.key);
    if (!at || box.shape === "land") continue;
    const isFirst = first.has(box.key);
    const isSmall = box.shape === "disc" && at.r * zoom < 8;
    // In a crowd, the group has a name and its files have theirs only from close by.
    if (!isFirst && isSmall && (zoom < 1.5 || crowded.has(box.home ?? "")) && zoom < 2.1) {
      if (scene.kind === "folder" && box.home !== HERE) continue;
    }
    const isTwoLines = box.hue === "hub" || box.node.steps !== undefined;
    const side = sideOf(scene, at);
    const width = wide(box.node.name, 12.5);
    const below = under(at, at.r, width, isTwoLines ? 30 : 16);
    const up = 2 * at.r * zoom + (below.bottom - below.top) + 4;
    const above = { ...below, top: below.top - up, bottom: below.bottom - up };
    wanted.push({
      id: box.key,
      // A folder must have a name, if there is any room for it; and so must what is looked at.
      ...(side === "under" &&
        (box.shape === "circle" || isFirst) && {
          others: [
            ["above", above],
            ["left", beside("left", at, at.r, width)],
            ["right", beside("right", at, at.r, width)],
          ],
        }),
      rect:
        side === "under"
          ? below
          : side === "above"
            ? above
            : beside(side, at, at.r, width + wide(folderOf(box.node.path), 12) + 6),
      order:
        (box.key === selected ? 4e9 : isFirst ? 2e9 : 0) +
        (box.shape === "circle" ? box.node.files * 40 : 0) +
        box.weight +
        at.r * 10,
    });
  }

  for (const { id, rect, others = [] } of wanted.sort((a, b) => b.order - a.order)) {
    // Its own disc touches its name; only what lies under the middle is in the way.
    const isFree = (one: Rect) => !taken.some((other) => overlap(other, one));
    const other = isFree(rect)
      ? undefined
      : others.find(([, one]) => isFree(one) && !small.some((dot) => overlap(dot, one)));
    if (!other && !isFree(rect)) continue;
    named.add(id);
    if (other) moved.set(id, other[0]);
    taken.push(other?.[1] ?? rect);
  }

  return { named, moved };
}

/** Names of areas that the edge of the window would cut move in, as far as they have to. */
function nudgesAt(
  scene: Scene,
  placed: Placed,
  { x, zoom }: Viewport,
  width: number,
  free: number,
): Map<string, number> {
  const nudged = new Map<string, number>();
  for (const land of scene.lands) {
    const at = placed.names.get(land.key);
    if (!at) continue;
    const long =
      12 +
      Math.max(
        displayText(land.name).length * (land.outside ? 16 : 22) * 0.6,
        areaText(land).length * 12.5 * 0.54,
      );
    const start =
      at.x * zoom + x - (at.align === "end" ? long : at.align === "middle" ? long / 2 : 6);
    const end = start + long;
    if (start < width && end > width - 12) nudged.set(land.key, width - 12 - end);
    // Under a panel, it would only be a rest of a name that looks out of it.
    if (start < 12 && end > 0) nudged.set(land.key, free > 100 ? -end - 20 : 12 - start);
  }
  return nudged;
}

/**
 * Threads of what is looked at that the map draws as one line together with others, or
 * not at all. The map never has more lines than it may, also with these.
 */
function useThreads(
  scene: Scene,
  drawn: readonly Line[],
  filter: Filter,
  selected: string | undefined,
): { threads: readonly Line[]; leftOut: number } {
  const hovered = useLook((look) => look.hovered);
  const key = hovered ?? selected;
  return useMemo(() => {
    if (key === undefined || scene.boxes.get(key)?.shape === "land") {
      return { threads: [], leftOut: 0 };
    }
    const known = new Set(drawn.map((line) => line.key));
    const all = directLines(scene, key, filter).filter((line) => !known.has(line.key));
    const threads = all
      .slice(0, Math.max(0, MAX_DRAWN_ARROWS - drawn.length))
      .map((line): Line => ({ ...line, inside: false }));
    return { threads, leftOut: all.length - threads.length };
  }, [scene, drawn, filter, key]);
}

function Direct({
  scene,
  placed,
  drawn,
  filter,
  selected,
}: {
  scene: Scene;
  placed: Placed;
  drawn: readonly Line[];
  filter: Filter;
  selected: string | undefined;
}) {
  const { threads, leftOut } = useThreads(scene, drawn, filter, selected);
  const curves = useMemo(() => curvesOf(scene, placed, threads), [scene, placed, threads]);

  return (
    <>
      <ViewportPortal>
        <svg aria-hidden="true" className="dm-direct">
          {threads.map((line) => {
            const curve = curves.get(line.key);
            return (
              curve && (
                <g
                  className={`dm-line is-near hue-${scene.boxes.get(line.source)?.hue ?? "plain"}`}
                  key={line.key}
                >
                  <LineShape curve={curve} line={line} />
                </g>
              )
            );
          })}
        </svg>
      </ViewportPortal>
      {leftOut > 0 && (
        <p className="dm-more">{count(leftOut, "more line")} of it: too many to draw one by one</p>
      )}
    </>
  );
}

const Tints = () => (
  <svg aria-hidden="true" className="absolute size-0">
    <defs>
      {HUES.map((hue) => (
        <radialGradient className={`hue-${hue}`} id={`dm-tint-${hue}`} key={hue}>
          <stop className="dm-tint" offset="0" stopOpacity=".15" />
          <stop className="dm-tint" offset="1" stopOpacity=".055" />
        </radialGradient>
      ))}
    </defs>
  </svg>
);

export interface GraphViewProps {
  scene: Scene;
  lines: Lines;
  filter: Filter;
  /** Key of the selected box. */
  selected: string | undefined;
  /** The ID of the file in the address, also while its box is not there yet. */
  file: string | undefined;
  /** What the selected file defines; undefined while it is not known. */
  inside: Inside | undefined;
  ticks: ReadonlyMap<string, Ticks>;
  /** By path: how many steps away a change to the selected file gets there. */
  reach: ReadonlyMap<string, number> | undefined;
  inset: Inset;
  label: string;
  /** Of the folder that is shown, or of the file in the middle. */
  path: string;
  /** Nothing was there before: it appears. Otherwise it comes out of the map before it. */
  isFirst: boolean;
  /** Told once: it is drawn, and at its place. */
  onReady: (handle: MapHandle) => void;
  onOpen: (node: MapNode) => void;
  onSource: (node: MapNode) => void;
  onLines: (lines: SourceLines) => void;
}

/**
 * Draws a scene: areas, discs and lines. It leaves nothing out that `lines` has. The
 * mouse, the keyboard and the filter never move anything; only a file that is opened
 * makes room for its inside.
 */
export function GraphView({
  scene,
  lines: { lines },
  filter,
  selected,
  file,
  inside,
  ticks,
  reach,
  inset,
  label,
  path,
  isFirst,
  onReady,
  onOpen,
  onSource,
  onLines,
}: GraphViewProps) {
  const frame = useRef<HTMLDivElement>(null);
  const flow = useRef<ReactFlowInstance<Node, LineEdge>>(undefined);
  const [look] = useState(createLook);
  const [isReady, setIsReady] = useState(false);
  /** Of the map on the screen; a guess until it is there. */
  const [size, setSize] = useState({ width: 1440, height: 900 });
  const zoomStep = useRef(0);

  // Where things are does not depend on the filter.
  const resting = useMemo(() => arrange(scene, linesOf(scene, EVERYTHING).lines), [scene]);
  const hasRing =
    inside !== undefined &&
    inside.symbols.length > 0 &&
    reach === undefined &&
    // Who asked for the neighbors wants to see all of them, not the inside of the file.
    (scene.kind === "folder" || scene.boxes.size <= MAX_AROUND_RING);
  const nearSelected = useMemo(
    () => nearOf(scene, lines, selected, filter, hasRing),
    [scene, lines, selected, filter, hasRing],
  );

  /** The zoom at which the ring and what it is connected with fit into the free part. */
  const ringZoom = useMemo(() => {
    const at = selected === undefined ? undefined : resting.boxes.get(selected);
    if (!hasRing || !at) return undefined;
    const width = size.width - inset.left - inset.right;
    const height = size.height - inset.top - inset.bottom;
    const around = [...(nearSelected?.boxes ?? [])]
      .filter((key) => key !== selected && scene.boxes.get(key)?.shape === "disc")
      .flatMap((key) => resting.boxes.get(key) ?? []);
    const least = Math.max(0.75, Math.min(1.15, height / (2 * RING_ROOM)));

    for (const zoom of [2, 1.7, 1.45, 1.2, 1]) {
      const points = around.map((point) => pushed(at, RING_ROOM / zoom, point));
      const xs = points.map(({ x }) => Math.abs(x - at.x) * 2 * zoom + 90);
      const ys = points.map(({ y }) => Math.abs(y - at.y) * 2 * zoom + 90);
      if (Math.max(0, ...xs) <= width && Math.max(2 * RING_ROOM, ...ys) <= height) return zoom;
    }

    return least;
  }, [hasRing, selected, resting, scene, nearSelected, inset, size]);

  const placed = useMemo(
    () =>
      ringZoom === undefined || selected === undefined
        ? resting
        : makeRoom(resting, selected, RING_RADIUS / ringZoom, RING_ROOM / ringZoom),
    [resting, ringZoom, selected],
  );
  const curves = useMemo(() => curvesOf(scene, placed, lines), [scene, placed, lines]);

  /** By box: how far away, for what a change reaches. */
  const steps = useMemo(() => {
    if (!reach) return undefined;
    const all = new Map<string, number>();
    for (const [path, step] of reach) {
      const box = boxOf(scene.boxes, path);
      if (box) all.set(box.key, Math.min(step, all.get(box.key) ?? Infinity));
    }
    return all;
  }, [reach, scene]);
  const stepOf = useCallback(
    ({ source, target, kinds }: Line) => {
      const from = steps?.get(source);
      const to = steps?.get(target);
      const isStep = from !== undefined && to !== undefined && from > to;
      return isStep && kinds.some(({ kind }) => kind === "imports") ? from : undefined;
    },
    [steps],
  );

  const ends = useMemo(() => endsOf(scene, filter), [scene, filter]);
  const nodes = useMemo((): Node[] => {
    const numbers = (key: string) => {
      const { uses, usedBy } = ends.get(key) ?? {};
      return {
        uses: endsText(scene, uses ?? new Set()),
        usedBy: endsText(scene, usedBy ?? new Set()),
        isUsed: usedBy !== undefined && usedBy.size > 0,
      };
    };
    const own = (home: string | undefined) =>
      [...scene.boxes.values()].flatMap((box): BoxNode[] => {
        const at = placed.boxes.get(box.key);
        if (box.home !== home || box.shape === "land" || !at) return [];
        const isOpen = [...scene.boxes.values()].some((one) => one.home === box.key);
        const size = Math.max(1, Math.round(2 * at.r));
        return [
          {
            id: box.key,
            type: "box",
            position: { x: at.x - size / 2, y: at.y - size / 2 },
            ...sized(size),
            zIndex: isOpen ? 0 : 2,
            data: {
              box,
              r: at.r,
              side: sideOf(scene, at),
              open: isOpen || (box.key === selected && ringZoom !== undefined),
              ticks: ticks.get(box.key),
              step: steps?.get(box.key),
              selected: box.key === selected,
              ...numbers(box.key),
            },
          },
          ...(isOpen ? own(box.key) : []),
        ];
      });
    const all: Node[] = scene.lands.flatMap((land): Node[] => {
      const outline = placed.outlines.get(land.key);
      const name = placed.names.get(land.key);
      if (!outline || !name) return [];
      const box = scene.boxes.get(land.key);
      const contents = own(land.key);
      const area: LandNode = {
        ...POINT,
        id: `land:${land.key}`,
        type: "land",
        position: outline.center,
        zIndex: -1,
        data: { land, outline, filled: contents.length === 0, opens: box !== undefined },
      };
      const words: NameNode = {
        ...POINT,
        id: land.key,
        type: "name",
        position: { x: name.x, y: name.y },
        zIndex: 3,
        data: { land, align: name.align, ...(box && { box, ...numbers(land.key) }) },
      };
      return [area, words, ...contents];
    });

    all.push(...own(undefined));
    placed.groups.forEach(({ x, y, text }, index) => {
      const node: TextNode = {
        ...POINT,
        id: `text:${index}`,
        type: "text",
        position: { x, y },
        zIndex: 3,
        data: { text, side: "under" },
      };
      all.push(node);
    });
    if (placed.aside) {
      const { x, y, keys } = placed.aside;
      const node: TextNode = {
        ...POINT,
        id: "text:aside",
        type: "text",
        position: { x, y },
        zIndex: 3,
        data: {
          text: asideText(keys.length),
          side: "beside",
        },
      };
      all.push(node);
    }
    return all;
  }, [scene, placed, ends, selected, ringZoom, ticks, steps]);

  const edges = useMemo(
    () =>
      lines.flatMap((line): LineEdge[] => {
        const curve = curves.get(line.key);
        const step = stepOf(line);
        return curve === undefined
          ? []
          : [
              {
                id: line.key,
                type: "line",
                source: line.source,
                target: line.target,
                // Without one, React Flow would put the names in as they are.
                ariaLabel: `${displayText(line.source)} uses ${displayText(line.target)}: ${arrowText(line)}, ${confidenceText(line)}`,
                className:
                  selected !== undefined && (line.source === selected || line.target === selected)
                    ? "is-near"
                    : "",
                zIndex: 1,
                data: {
                  line,
                  curve,
                  hue: scene.boxes.get(line.source)?.hue ?? "plain",
                  focused: step !== undefined,
                  order: step ?? 0,
                },
              },
            ];
      }),
    [lines, curves, scene, selected, stepOf],
  );

  /** One number for each step and bundle of lines, on one of its lines. */
  const badges = useMemo(() => {
    const all = new Map<string, Point & { step: number }>();
    if (!steps) return [];
    for (const line of lines) {
      const step = stepOf(line);
      const curve = curves.get(line.key);
      if (step === undefined || !curve) continue;
      const key = `${anchorsOf(scene, line.source, line.target).join("\0")}\0${step}`;
      if (!all.has(key)) all.set(key, { ...pointOn(curve, 0.74 - (step % 3) * 0.12), step });
    }
    return [...all];
  }, [steps, stepOf, lines, curves, scene]);

  // What belongs together lights up, everything else steps back.
  const base = useMemo(() => {
    if (!steps) return nearSelected;
    return {
      boxes: new Set(steps.keys()),
      lines: new Set(lines.filter((line) => stepOf(line) !== undefined).map(({ key }) => key)),
    };
  }, [steps, stepOf, lines, nearSelected]);

  const rename = useCallback(() => {
    const near = look.get().near?.boxes ?? new Set<string>();
    const first = new Set([
      ...(selected === undefined ? [] : [selected]),
      ...(look.get().hovered === undefined ? [] : [look.get().hovered as string]),
      ...(near.size <= 16 ? near : []),
    ]);
    look.set(namedAt(scene, placed, 2 ** (zoomStep.current / 4), first, selected));
  }, [look, scene, placed, selected]);

  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const show = useCallback(
    (over: string | undefined) => {
      // The area around the selected file is under the mouse most of the time: it says
      // less than the file does.
      const isAround = over !== undefined && base && scene.boxes.get(over)?.shape === "land";
      const key = isAround ? undefined : over;
      if (key === look.get().hovered) return;
      clearTimeout(timer.current);
      const isKept = key === undefined || steps !== undefined;
      const near = isKept ? base : nearOf(scene, lines, key, filter);

      if (near === undefined) {
        // First everything else comes back, and then nothing stands out any more.
        look.set({ hovered: undefined, active: false });
        timer.current = setTimeout(() => {
          look.set({ near: undefined });
          rename();
        }, FADE_MS);
        return;
      }

      look.set({ hovered: key, near, active: true });
      rename();
    },
    [look, base, scene, lines, filter, steps, rename],
  );

  useEffect(() => {
    clearTimeout(timer.current);
    look.set({ hovered: undefined, near: base, active: base !== undefined });
    rename();
  }, [look, base, rename]);
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    const update = () => {
      frame.current?.classList.toggle("has-active", look.get().active);
    };
    update();
    return look.subscribe(update);
  }, [look, isReady]);

  // First the folders, then what connects them: two layers, whatever is on them.
  useEffect(() => {
    if (!isReady || !isFirst) return;
    const isCalm = prefersLessMotion();
    const appear = (name: string, duration: number, delay: number) =>
      // Not in every environment; without it, everything is there at once.
      frame.current?.querySelector<HTMLElement>(name)?.animate?.([{ opacity: 0 }, { opacity: 1 }], {
        duration: isCalm ? 120 : duration,
        delay: isCalm ? 0 : delay,
        easing: "ease-out",
        fill: "backwards",
      });
    const running = [
      appear(".react-flow__renderer", 500, 0),
      appear(".react-flow__edges", 400, 350),
    ];
    return () => running.forEach((one) => one?.cancel());
  }, [isReady, isFirst, scene]);

  // The first time that things step back, the graphics card gets ready for it, and the
  // page stands still for more than half a second. That may as well be while nothing
  // moves: with a difference that nobody sees.
  useEffect(() => {
    if (!isReady) return;
    const start = setTimeout(() => {
      if (!look.get().active) frame.current?.style.setProperty("--dim", "0.01");
    }, 900);
    const end = setTimeout(() => frame.current?.style.removeProperty("--dim"), 1_100);
    return () => {
      clearTimeout(start);
      clearTimeout(end);
      frame.current?.style.removeProperty("--dim");
    };
  }, [isReady, look]);

  /** Where the camera is put at once: the map has not been drawn there yet. */
  const aim = useRef<Viewport>(undefined);
  /** The camera, moved by the page and not by the reader. */
  const move = useCallback(
    (to: Viewport, duration: number) => {
      aim.current = duration === 0 ? to : undefined;
      const wide = frame.current?.getBoundingClientRect().width ?? 0;
      look.set({ nudged: nudgesAt(scene, placed, to, wide, inset.left) });
      void flow.current?.setViewport(to, { duration: prefersLessMotion() ? 0 : duration });
    },
    [look, scene, placed, inset],
  );
  /** Where the camera sees all of the map, or as much of it as it can. */
  const wholeView = useCallback((): Viewport | undefined => {
    const view = frame.current?.getBoundingClientRect();
    if (!view || view.width === 0) return undefined;
    const { x, y, width, height } = resting.bounds;
    const free = {
      width: view.width - inset.left - inset.right,
      height: view.height - inset.top - inset.bottom,
    };
    const zoom = Math.min(
      1.5,
      Math.max(MIN_ZOOM, Math.min(free.width / width, free.height / height)),
    );
    return {
      zoom,
      x: inset.left + free.width / 2 - (x + width / 2) * zoom,
      y: inset.top + free.height / 2 - (y + height / 2) * zoom,
    };
  }, [resting, inset]);
  const fit = useCallback(
    (duration: number) => {
      const to = wholeView();
      if (to) move(to, duration);
    },
    [move, wholeView],
  );
  /** Whether a point of the map is in the free part of the window. */
  const isSeen = useCallback(
    (at: Point, { x, y, zoom }: Viewport) => {
      const view = frame.current?.getBoundingClientRect();
      if (!view) return true;
      const [left, top] = [at.x * zoom + x, at.y * zoom + y];
      return (
        left >= inset.left &&
        top >= inset.top &&
        left <= view.width - inset.right &&
        top <= view.height - inset.bottom
      );
    },
    [inset],
  );
  const center = useCallback(
    (at: Point, zoom: number, duration: number) => {
      const view = frame.current?.getBoundingClientRect();
      if (!view || view.width === 0) return;
      move(
        {
          zoom,
          x: inset.left + (view.width - inset.left - inset.right) / 2 - at.x * zoom,
          y: inset.top + (view.height - inset.top - inset.bottom) / 2 - at.y * zoom,
        },
        duration,
      );
    },
    [move, inset],
  );

  useEffect(() => {
    if (!isReady) return;
    const measure = () => {
      const view = frame.current?.getBoundingClientRect();
      if (view && view.width > 0) setSize({ width: view.width, height: view.height });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [isReady]);

  // The first look at a map is all of it. After that the camera moves only for what
  // the reader opened, and back again if they have not moved it since.
  const shown = useRef<{
    scene?: Scene;
    mode: string;
    file?: string | undefined;
    inset?: Inset;
    isOurs: boolean;
  }>({
    mode: "",
    isOurs: true,
  });
  /** The reader moves the map: every name is at its place again. */
  const letGo = useCallback(() => {
    shown.current.isOurs = false;
    aim.current = undefined;
    if (look.get().nudged.size > 0) look.set({ nudged: new Map() });
  }, [look]);
  const mode = reach
    ? "reach"
    : ringZoom !== undefined
      ? `ring ${selected}`
      : selected === undefined
        ? "rest"
        : `file ${selected}`;

  useEffect(() => {
    if (!isReady) return;
    const last = shown.current;
    const isNew = last.scene !== scene;
    // A panel that opens takes room: what the page has placed moves over.
    const isShifted = last.inset !== inset && last.isOurs;
    if (!isNew && last.mode === mode && !isShifted) return;
    // What was on its way has come, and nothing was asked for since the reader moved the
    // map: then it stays where it is.
    const isKept =
      last.scene !== undefined &&
      !last.isOurs &&
      last.file === file &&
      (last.mode === "reach") === (mode === "reach");
    shown.current = { scene, mode, file, inset, isOurs: !isKept };
    if (isKept) return;
    const at = selected === undefined ? undefined : placed.boxes.get(selected);

    if (ringZoom !== undefined && at) {
      center(at, ringZoom, isNew && last.scene === undefined ? 0 : 520);
    } else if (isNew) {
      fit(0);
    } else if (mode === "reach" || (last.isOurs && !at)) {
      fit(420);
    } else if (at) {
      // All of it, next to the card, unless the map is so large that the file is not on it then.
      const to = last.isOurs ? wholeView() : flow.current?.getViewport();
      if (!to) return;
      if (!isSeen(at, to)) center(at, Math.max(to.zoom, 0.9), 420);
      else if (last.isOurs) move(to, 420);
    }
  }, [
    isReady,
    scene,
    mode,
    selected,
    placed,
    ringZoom,
    center,
    fit,
    move,
    wholeView,
    isSeen,
    inset,
    file,
  ]);

  const ringOf = useCallback(
    (wanted: string): Round | undefined => {
      const box =
        wanted === path && scene.kind === "folder" ? undefined : boxOf(scene.boxes, wanted);
      const key = wanted === path && scene.kind === "folder" ? HERE : box?.key;
      const outline = key === undefined ? undefined : placed.outlines.get(key);
      const disc = key === undefined ? undefined : placed.boxes.get(key);
      const { x, y, zoom } = aim.current ?? flow.current?.getViewport() ?? { x: 0, y: 0, zoom: 1 };
      const on = (at: Point, r: number) => ({
        x: at.x * zoom + x,
        y: at.y * zoom + y,
        r: r * zoom,
      });
      if (outline) {
        const { center: middle, reach: far } = outline;
        return on(middle, far.reduce((sum, r) => sum + r, 0) / far.length);
      }
      return disc && on(disc, disc.r);
    },
    [scene, placed, path],
  );
  const known = useRef(ringOf);
  useEffect(() => {
    known.current = ringOf;
  }, [ringOf]);

  // After the camera has its place, see above.
  const isTold = useRef(false);
  useEffect(() => {
    const stage = frame.current?.querySelector<HTMLElement>(".react-flow__renderer");
    if (!isReady || !stage || isTold.current) return;
    isTold.current = true;
    onReady({ stage, ringOf: (wanted) => known.current(wanted) });
  }, [isReady, onReady]);

  const onLook = useCallback(
    (key: string | undefined) => {
      clearTimeout(timer.current);
      const focused = document.activeElement;
      const isKeyboard = key !== undefined && focused?.matches(".dm-box:focus-visible") === true;

      if (!isKeyboard) {
        timer.current = setTimeout(() => show(key), HOVER_DELAY_MS);
        return;
      }

      show(key);
      // With the keyboard, a box outside of the window comes into view.
      const box = focused.getBoundingClientRect();
      const view = frame.current?.getBoundingClientRect();
      const at = placed.boxes.get(key) ?? placed.names.get(key);
      if (
        view &&
        at &&
        (box.left < view.left ||
          box.right > view.right ||
          box.top < view.top ||
          box.bottom > view.bottom)
      ) {
        shown.current.isOurs = false;
        center(at, Math.max(flow.current?.getZoom() ?? 1, 0.7), 200);
      }
    },
    [show, center, placed],
  );

  const unit = useRef(1);
  /** What has the size of a zoom that the rest of the map does not have yet. */
  const ahead = useRef(new Set<HTMLElement>());
  const showZoom = useCallback(
    (zoom: number, isMoving: boolean) => {
      // Everything on the map can depend on it. While the map moves, only the names
      // that can be read keep up; a difference that nobody sees can wait.
      if (Math.abs(unit.current * zoom - 1) > (isMoving ? 0.02 : 0.0005)) {
        unit.current = 1 / zoom;
        if (isMoving) {
          for (const one of frame.current?.querySelectorAll<HTMLElement>(SCALED) ?? []) {
            one.style.setProperty("--unit", unit.current.toFixed(4));
            ahead.current.add(one);
          }
        }
      }
      if (!isMoving) {
        for (const one of ahead.current) one.style.removeProperty("--unit");
        ahead.current.clear();
        frame.current?.style.setProperty("--unit", unit.current.toFixed(4));
      }
      const step = Math.round(Math.log2(zoom) * 4);
      if (step !== zoomStep.current) {
        zoomStep.current = step;
        rename();
      }
    },
    [rename],
  );

  /** Arrow keys go to the nearest box on that side. */
  const onKeyDown = (event: KeyboardEvent) => {
    const direction = {
      ArrowRight: [1, 0],
      ArrowLeft: [-1, 0],
      ArrowDown: [0, 1],
      ArrowUp: [0, -1],
    }[event.key];
    const target = event.target as HTMLElement;
    const key = target.dataset.node;
    if (!direction || key === undefined || !frame.current) return;
    event.preventDefault();
    const [dx = 0, dy = 0] = direction;
    const from = target.getBoundingClientRect();
    const middle = ({ left, top, width, height }: DOMRect) => [left + width / 2, top + height / 2];
    const [x = 0, y = 0] = middle(from);
    let best: { element: HTMLElement; cost: number } | undefined;

    for (const element of frame.current.querySelectorAll<HTMLElement>(".dm-box")) {
      if (element === target) continue;
      const [ox = 0, oy = 0] = middle(element.getBoundingClientRect());
      const along = (ox - x) * dx + (oy - y) * dy;
      const aside = Math.abs((ox - x) * dy) + Math.abs((oy - y) * dx);
      if (along <= 1 || aside > along * 2.5) continue;
      const cost = along + aside * 2;
      if (!best || cost < best.cost) best = { element, cost };
    }

    best?.element.focus();
  };

  const actions = useMemo(() => ({ onOpen, onSource, onLook }), [onOpen, onSource, onLook]);
  const ringAt = selected === undefined ? undefined : placed.boxes.get(selected);
  const selectedBox = selected === undefined ? undefined : scene.boxes.get(selected);

  return (
    <Actions value={actions}>
      <LookContext value={look}>
        <Tints />
        <ReactFlow
          aria-label={label}
          className={`dm-map ${steps && (base?.lines.size ?? 0) <= MAX_WAVE ? "is-wave" : ""}`}
          // One handle for both ends.
          connectionMode={ConnectionMode.Loose}
          deleteKeyCode={null}
          edgeTypes={edgeTypes}
          edges={edges}
          edgesFocusable={false}
          elementsSelectable={false}
          maxZoom={MAX_ZOOM}
          minZoom={MIN_ZOOM}
          multiSelectionKeyCode={null}
          nodeTypes={nodeTypes}
          nodes={nodes}
          nodesConnectable={false}
          nodesDraggable={false}
          nodesFocusable={false}
          onInit={(instance) => {
            flow.current = instance;
            setIsReady(true);
          }}
          onKeyDown={onKeyDown}
          onMove={(_, { zoom }) => showZoom(zoom, true)}
          onMoveEnd={(_, { zoom }) => showZoom(zoom, false)}
          onMoveStart={(event) => {
            if (event) letGo();
          }}
          onNodeClick={(_, node) => {
            // The area itself opens like its name.
            const box = node.type === "land" ? scene.boxes.get(node.id.slice(5)) : undefined;
            if (box) onOpen(box.node);
          }}
          panActivationKeyCode={null}
          ref={(element) => {
            // React Flow says "application", for which screen readers stop reading text.
            element?.setAttribute("role", "group");
            frame.current = element;
          }}
          selectionKeyCode={null}
          zoomActivationKeyCode={null}
          zoomOnDoubleClick={false}
        >
          <div aria-label="View" className="dp-view" role="group">
            {(["out", "in"] as const).map((way) => (
              <button
                aria-label={`Zoom ${way}`}
                className="dp-round"
                key={way}
                onClick={() => {
                  letGo();
                  const by = { duration: prefersLessMotion() ? 0 : 220 };
                  void (way === "in" ? flow.current?.zoomIn(by) : flow.current?.zoomOut(by));
                }}
                type="button"
              >
                <Icon name={way === "in" ? "plus" : "minus"} />
              </button>
            ))}
            <button
              className="dp-button"
              onClick={() => {
                shown.current.isOurs = true;
                fit(420);
              }}
              type="button"
            >
              Fit to screen
            </button>
          </div>
          {/* What stands over the map stays readable, whatever is under it. */}
          <div aria-hidden="true" className="dm-edges" />
          {!steps && (
            <Direct
              drawn={lines}
              filter={filter}
              placed={placed}
              scene={scene}
              selected={selected}
            />
          )}
          <ViewportPortal>
            {placed.steps && (
              <svg aria-hidden="true" className="dm-steps">
                {placed.steps.radii.map((r) => (
                  <ellipse key={r} rx={r * 1.25} ry={r} />
                ))}
              </svg>
            )}
            {badges.map(([key, { x, y, step }]) => (
              <span
                aria-hidden="true"
                className="dm-badge"
                key={key}
                style={
                  {
                    "--order": step,
                    transform: `translate(${x}px, ${y}px) scale(var(--unit, 1)) translate(-50%, -50%)`,
                  } as CSSProperties
                }
              >
                {step}
              </span>
            ))}
            {ringZoom !== undefined && inside && ringAt && selectedBox && (
              <svg
                className="dm-ring-frame"
                key={selected}
                style={{
                  transform: `translate(${ringAt.x}px, ${ringAt.y}px) scale(${1 / ringZoom})`,
                }}
              >
                <Ring
                  {...inside}
                  hue={selectedBox.hue}
                  name={displayText(selectedBox.node.name)}
                  onLines={onLines}
                />
              </svg>
            )}
          </ViewportPortal>
          <HoverCard
            ends={ends}
            filter={filter}
            placed={placed}
            scene={scene}
            selected={selected}
            size={size}
          />
        </ReactFlow>
      </LookContext>
    </Actions>
  );
}

/** What belongs to a box: its lines and their other ends; for an area, those of its contents. */
function nearOf(
  scene: Scene,
  lines: readonly Line[],
  key: string | undefined,
  filter: Filter,
  /** Names are around it, so what its lines say goes to their other ends. */
  hasNotes = false,
): Look["near"] {
  if (key === undefined || (!scene.boxes.has(key) && key !== HERE)) return undefined;

  const isIn = (one: string) => one === key || scene.boxes.get(one)?.home === key;
  const boxes = new Set([...scene.boxes.keys()].filter(isIn));
  const near = lines.filter(({ source, target }) => isIn(source) || isIn(target));

  const direct = directLines(scene, key, filter);
  for (const { source, target } of [...near, ...direct]) {
    boxes.add(source);
    boxes.add(target);
  }
  // The area around a file that is looked at stays as it is.
  for (const one of [...boxes]) {
    const home = scene.boxes.get(one)?.home;
    if (home !== undefined) boxes.add(home);
  }

  const notes = new Map<string, string>();
  if (hasNotes && direct.length <= MAX_NOTES) {
    for (const line of direct) {
      const other = line.source === key ? line.target : line.source;
      const said = notes.get(other);
      notes.set(other, `${said === undefined ? "" : `${said}, `}${arrowText(line)}`);
    }
  }

  return {
    boxes,
    lines: new Set(near.map((line) => line.key)),
    ...(hasNotes && { notes }),
  };
}
