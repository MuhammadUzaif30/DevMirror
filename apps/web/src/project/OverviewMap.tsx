import {
  type KeyboardEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { displayText } from "../analysis-text";
import { useMedia } from "../map/media";
import { Icon } from "./icons";
import {
  type Box,
  type Frame,
  HEAD,
  clamp,
  homes,
  inside,
  lineUp,
  makeRoom,
  spread,
  widthsFor,
} from "./layout";
import { type Item, LANDS, LAND_TEXT, type LandKey, focusOn, focusOnLand } from "./model";
import { ItemDetails, Messages, Note, Swatches } from "./parts";
import { HEX, itemColor, itemWho, landColor, landWho, personalOf, tint } from "./personal";
import { type DotInput, type LandInput, type Lit, Stage, WAVE_MS } from "./stage";
import type { OverviewState } from "./use-overview";
import { connected, lockWords } from "./words";

/** More than these are shown when asked for. */
const MAIN = 8;
/** Named shapes in a territory that is not open. */
const NEAR = 6;
/** Below the names, for the shapes that have none. */
const REST = 44;
const PAD = 18;
const DRAG_FROM = 4;

const HINT =
  "A request runs from left to right: a page asks an address, a controller decides, a service does the work, a model is saved.";

interface Pointed {
  land?: LandKey;
  dot?: string;
  /** From a row: it has its name already. */
  isRow?: boolean;
}

interface Drag {
  kind: "land" | "dot" | "size";
  key: string;
  startX: number;
  startY: number;
  /** From the pointer to the middle, or the size at the start. */
  dx: number;
  dy: number;
  isMoving: boolean;
}

/** How large the content of each territory is. */
function useHeights() {
  const [heights, setHeights] = useState<ReadonlyMap<string, number>>(new Map());
  const observer = useRef<ResizeObserver | undefined>(undefined);

  const measure = useCallback((element: HTMLElement | null) => {
    if (!element || typeof ResizeObserver === "undefined") return undefined;
    observer.current ??= new ResizeObserver((entries) => {
      setHeights((before) => {
        const next = new Map(before);
        for (const { target } of entries) {
          const one = target as HTMLElement;
          next.set(one.dataset.content ?? "", one.offsetHeight);
        }
        return [...next].every(([key, value]) => before.get(key) === value) ? before : next;
      });
    });
    const own = observer.current;
    own.observe(element);
    return () => own.unobserve(element);
  }, []);

  return { heights, measure };
}

const radius = (item: Item) =>
  item.threads.size === 0 ? 5 : clamp(5.5 + Math.sqrt(item.threads.size) * 1.7, 6, 15);

export function OverviewMap({ state }: { state: OverviewState }) {
  const { visible, personal, open, selected, focus, damage } = state;
  const [stage] = useState(() => new Stage());
  const [size, setSize] = useState({ width: 1200, height: 620 });
  const [pointed, setPointed] = useState<Pointed>({});
  const [all, setAll] = useState<ReadonlySet<LandKey>>(new Set());
  const [tools, setTools] = useState<LandKey | undefined>(undefined);
  const [lastMoved, setLastMoved] = useState<LandKey | undefined>(undefined);
  const [isDragging, setIsDragging] = useState(false);
  const isStill = useMedia("(prefers-reduced-motion: reduce)");
  const { heights, measure } = useHeights();
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<Drag | undefined>(undefined);
  const wasDragged = useRef(false);

  const frame = useMemo<Frame>(
    () => ({ left: 28, top: 6, right: size.width - 28, bottom: size.height - 34 }),
    [size],
  );

  /** What decides which shapes are named outside the open territory. */
  const near = useMemo<ReadonlyMap<string, number> | undefined>(
    () => (damage ? new Map([[damage.key, 0], ...damage.items]) : focus?.items),
    [damage, focus],
  );

  const tallest = frame.bottom - frame.top - HEAD;
  /** How tall a territory of the row may get, so that Shared has its place below. */
  const above =
    tallest - (state.hiddenLands.includes("shared") ? 0 : open === "shared" ? tallest * 0.5 : 118);
  /** In a low window there is room for fewer names. */
  const named = clamp(Math.floor((above - 2 * PAD - REST - 28) / 26), 1, NEAR);

  /* ---------------------------------------------- What is in each territory */

  const lands = useMemo(
    () =>
      LANDS.filter((land) => !state.hiddenLands.includes(land)).map((land) => {
        const items = visible.byLand.get(land) ?? [];
        const isOpen = open === land;
        const lit = near ? items.filter(({ key }) => near.has(key)) : [];
        const byDistance = [...lit].sort(
          (a, b) => (near?.get(a.key) ?? 0) - (near?.get(b.key) ?? 0),
        );
        const isHome = items.some(({ key }) => key === selected);
        // What belongs to a selection elsewhere comes first.
        const order =
          isOpen && near && !isHome
            ? [...byDistance, ...items.filter(({ key }) => !near.has(key))]
            : items;
        const main = order.filter(({ key }, i) => all.has(land) || i < MAIN || key === selected);
        const rows = isOpen ? main : byDistance.slice(0, named);
        return {
          land,
          items,
          isOpen,
          rows,
          more: isOpen ? items.length - main.length : byDistance.length - rows.length,
          rest: isOpen ? [] : items.filter((item) => !rows.includes(item)),
          isLit: items.length > 0 && (!near || damage !== undefined || lit.length > 0),
        };
      }),
    [all, damage, named, near, open, selected, state.hiddenLands, visible],
  );

  /* ------------------------------------------------ Where each territory is */

  const boxes = useMemo(() => {
    const widths = widthsFor(frame, open);
    const width = frame.right - frame.left;
    const sizes = new Map(
      lands.map(({ land, items, isOpen, rows, rest }) => {
        const own = personalOf(personal, landWho(land))?.size;
        const isShared = land === "shared";
        const hasList = isOpen || rows.length > 0;
        const content = heights.get(land) ?? rows.length * (isOpen ? 46 : 28) + 20;
        const w = isOpen
          ? isShared
            ? clamp(width * 0.5, 380, 620)
            : widths.open
          : own
            ? clamp((own.width / 1000) * width, 96, widths.open)
            : isShared
              ? clamp(width * 0.42, 340, 560)
              : widths.closed;
        const plain = isShared
          ? 78
          : clamp(150 + (items.length * 2100) / Math.max(120, w), 170, 340);
        const least = own && !isOpen ? (own.height / 1000) * (frame.bottom - frame.top) : plain;
        const h = hasList
          ? Math.max(isOpen ? 90 : 0, content + 2 * PAD + (rest.length > 0 ? REST : 0))
          : least;
        const room = isShared ? (isOpen ? tallest * 0.5 : 104) : above;
        return [land, { w, h: clamp(h, 60, room) }] as const;
      }),
    );
    const placed = homes(frame, sizes, open === "shared");
    for (const [land, box] of placed) {
      const at = personalOf(personal, landWho(land))?.position;
      if (!at) continue;
      placed.set(
        land,
        inside(frame, {
          ...box,
          x: frame.left + (at.x / 1000) * width,
          y: frame.top + (at.y / 1000) * (frame.bottom - frame.top),
        }),
      );
    }
    const first = open ?? lastMoved;
    return makeRoom(placed, new Set(first && placed.has(first) ? [first] : []), frame);
  }, [above, frame, heights, lands, lastMoved, open, personal, tallest]);

  /* ------------------------------------------------------------ The drawing */

  useLayoutEffect(() => {
    const element = root.current;
    if (!element || !canvas.current) return;
    stage.mount(canvas.current);
    const fit = () => {
      const { clientWidth: width, clientHeight: height } = element;
      if (width === 0) return;
      stage.resize(width, height, Math.min(2, window.devicePixelRatio || 1));
      setSize((before) =>
        before.width === width && before.height === height ? before : { width, height },
      );
    };
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(fit);
    observer?.observe(element);
    return () => {
      observer?.disconnect();
      stage.unmount();
    };
  }, [stage]);

  /** Where the names in a territory are: its shapes stand next to them. */
  const placesIn = useCallback((land: LandKey) => {
    const body = root.current?.querySelector<HTMLElement>(`[data-body="${land}"]`);
    const places = new Map<string, { x: number; y: number; isGone: boolean }>();
    if (!body) return places;
    const own = body.getBoundingClientRect();
    for (const mark of body.querySelectorAll<HTMLElement>("[data-dot]")) {
      const { left, top, width, height } = mark.getBoundingClientRect();
      const y = top + height / 2 - own.top;
      const limit = Number(body.dataset.height);
      places.set(mark.dataset.dot ?? "", {
        x: left + width / 2 - own.left - own.width / 2,
        y,
        isGone: y < 14 || y > limit - 14,
      });
    }
    return places;
  }, []);

  useLayoutEffect(() => {
    stage.setStill(isStill);
    const landInputs: LandInput[] = [];
    const dots: DotInput[] = [];

    for (const { land, rows, rest, isOpen, items } of lands) {
      const box = boxes.get(land);
      if (!box) continue;
      const hasList = rows.length > 0 || isOpen;
      landInputs.push({ key: land, color: HEX[landColor(personal, land)], box, isList: hasList });
      const rowPlaces = placesIn(land);
      const size = (item: Item) => {
        const own = personalOf(personal, itemWho(item))?.size;
        return own ? clamp(own.width / 20, 4, 22) : radius(item);
      };
      const spots = hasList
        ? lineUp(
            rest.map(({ key }) => key),
            box.w,
          )
        : spread(
            rest.map((item) => ({
              key: item.key,
              r: size(item),
              own: personalOf(personal, itemWho(item))?.position ?? null,
            })),
            box.w,
            box.h,
          );
      for (const item of items) {
        const row = rowPlaces.get(item.key);
        const spot = spots.get(item.key);
        const base = {
          key: item.key,
          land,
          color: HEX[itemColor(personal, item)],
          isQuiet: item.threads.size === 0,
          isLoose: item.looseEnds.length > 0,
        };
        if (row) dots.push({ ...base, ...row, r: 5.5, isRow: true });
        else if (spot) {
          dots.push({
            ...base,
            x: spot.x,
            y: spot.y + (hasList ? (box.h - REST) / 2 - 6 : 0),
            r: hasList ? 3.5 : size(item),
            isRow: false,
            isGone: false,
          });
        }
      }
    }
    stage.update(frame, undefined, landInputs, dots, visible.links);
  });

  const follow = (land: LandKey) => stage.scroll(placesIn(land));

  const lit = useMemo<Lit | undefined>(() => {
    if (damage) {
      return {
        items: new Map([[damage.key, 0], ...damage.items]),
        links: damage.links,
        broken: damage.key,
      };
    }
    if (isDragging && pointed.dot === undefined) return focus;
    if (pointed.dot !== undefined) return focusOn(visible, pointed.dot);
    if (focus) return focus;
    return pointed.land && pointed.land !== open
      ? { ...focusOnLand(visible, pointed.land), strength: 0.4 }
      : undefined;
  }, [damage, focus, isDragging, open, pointed, visible]);

  useLayoutEffect(() => stage.light(lit), [lit, stage]);

  // What was chosen elsewhere may be further down in its list.
  useEffect(() => {
    if (selected === undefined) return;
    const timer = setTimeout(() => {
      const row = root.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(selected)}"]`);
      const list = row?.closest<HTMLElement>(".dp-list");
      const one = row?.closest("li");
      if (!list || !one) return;
      const [view, own] = [list.getBoundingClientRect(), one.getBoundingClientRect()];
      const [over, under] = [own.top - view.top - 20, own.bottom - view.bottom + 20];
      const by = under > 0 ? Math.min(under, over) : Math.min(0, over);
      if (by !== 0) list.scrollBy({ top: by, behavior: isStill ? "auto" : "smooth" });
    }, 380);
    return () => clearTimeout(timer);
  }, [isStill, selected]);

  /* ------------------------------------------------------------- The pointer */

  const at = (event: PointerEvent) => {
    const { left, top } = (root.current as HTMLElement).getBoundingClientRect();
    return { x: event.clientX - left, y: event.clientY - top };
  };

  const find = (event: PointerEvent): Pointed => {
    const target = event.target as HTMLElement;
    const row = target.closest<HTMLElement>("[data-row]")?.dataset.row;
    if (row !== undefined) return { dot: row, isRow: true };
    const head = target.closest<HTMLElement>("[data-land]")?.dataset.land as LandKey | undefined;
    if (head) return { land: head };
    const { x, y } = at(event);
    return stage.pick(x, y);
  };

  const onPointerDown = (event: PointerEvent) => {
    wasDragged.current = false;
    if (event.button !== 0) return;
    const target = event.target as HTMLElement;
    const { x, y } = at(event);
    const base = { startX: event.clientX, startY: event.clientY, isMoving: false };
    const sized = target.closest<HTMLElement>("[data-size]")?.dataset.size as LandKey | undefined;
    if (sized) {
      const box = stage.boxOf(sized);
      if (box) drag.current = { ...base, kind: "size", key: sized, dx: box.w, dy: box.h };
      return;
    }
    if (target.closest("button:not([data-drag]), textarea, [data-row]")) return;
    const { dot, land } = find(event);
    if (dot !== undefined) {
      const point = stage.pointOf(dot);
      if (point)
        drag.current = { ...base, kind: "dot", key: dot, dx: point.x - x, dy: point.y - y };
    } else if (land) {
      const box = stage.boxOf(land);
      if (box) drag.current = { ...base, kind: "land", key: land, dx: box.x - x, dy: box.y - y };
    }
  };

  const onPointerMove = (event: PointerEvent) => {
    const own = drag.current;
    if (!own) {
      const next = find(event);
      if (next.dot !== pointed.dot || next.land !== pointed.land) setPointed(next);
      return;
    }
    const [mx, my] = [event.clientX - own.startX, event.clientY - own.startY];
    if (!own.isMoving) {
      if (Math.hypot(mx, my) < DRAG_FROM) return;
      own.isMoving = true;
      wasDragged.current = true;
      root.current?.setPointerCapture(event.pointerId);
      setIsDragging(true);
      setPointed(own.kind === "dot" ? { dot: own.key } : { land: own.key as LandKey });
    }
    const { x, y } = at(event);
    if (own.kind === "dot") stage.dragDot(own.key, x + own.dx, y + own.dy);
    else if (own.kind === "land") stage.dragLand(own.key as LandKey, x + own.dx, y + own.dy);
    else
      stage.dragSize(
        own.key as LandKey,
        clamp(own.dx + 2 * mx, 96, 460),
        clamp(own.dy + 2 * my, 70, 420),
      );
  };

  const onPointerEnd = () => {
    const own = drag.current;
    drag.current = undefined;
    if (!own?.isMoving) return;
    setIsDragging(false);
    if (own.kind === "dot") {
      const item = visible.items.get(own.key);
      const share = stage.shareOf(own.key);
      if (item && share) state.edit(itemWho(item), { position: share });
    } else {
      const box = stage.boxOf(own.key as LandKey);
      if (box) keepBox(own.key as LandKey, box, own.kind);
    }
    stage.drop();
  };

  const keepBox = (land: LandKey, box: Box, what: "land" | "size") => {
    const width = frame.right - frame.left;
    const height = frame.bottom - frame.top;
    const share = (value: number, of: number) => Math.round((value / of) * 1000);
    setLastMoved(land);
    state.edit(
      landWho(land),
      what === "size"
        ? { size: { width: share(box.w, width), height: share(box.h, height) } }
        : {
            position: { x: share(box.x - frame.left, width), y: share(box.y - frame.top, height) },
          },
    );
  };

  const onClick = (event: PointerEvent) => {
    if (wasDragged.current) return;
    if ((event.target as HTMLElement).closest("button, textarea, [data-list]")) return;
    const { x, y } = at(event);
    const { dot, land } = stage.pick(x, y);
    const item = dot === undefined ? undefined : visible.items.get(dot);
    if (item) state.select(item);
    else if (land) {
      if (land !== open) state.toggle(land);
    } else if (selected !== undefined) state.select(undefined);
    else state.close();
  };

  /** The same as dragging, for the keyboard. */
  const onHeadKey = (event: KeyboardEvent, land: LandKey) => {
    const box = stage.boxOf(land);
    if (!box) return;
    const move = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[
      event.key
    ];
    if (move && event.shiftKey) {
      event.preventDefault();
      const [dx = 0, dy = 0] = move;
      keepBox(land, inside(frame, { ...box, x: box.x + dx * 30, y: box.y + dy * 30 }), "land");
    } else if ((event.key === "+" || event.key === "-") && open !== land) {
      event.preventDefault();
      const grow = event.key === "+" ? 1.12 : 1 / 1.12;
      keepBox(
        land,
        { ...box, w: clamp(box.w * grow, 96, 460), h: clamp(box.h * grow, 70, 420) },
        "size",
      );
    } else if (move) {
      // From territory to territory.
      event.preventDefault();
      const heads = [...(root.current?.querySelectorAll<HTMLElement>("[data-drag]") ?? [])];
      const i = heads.findIndex((one) => one === event.currentTarget);
      heads[(i + (move[0] === 1 || move[1] === 1 ? 1 : -1) + heads.length) % heads.length]?.focus();
    }
  };

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      const isTyping = (event.target as HTMLElement | null)?.closest?.("textarea, input") != null;
      if (event.key === "Escape" && !isTyping) {
        if (state.damage) state.heal();
        else if (state.selected !== undefined) state.select(undefined);
        else state.close();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [state]);

  /* ---------------------------------------------------------------- The page */

  const labelled =
    pointed.isRow || pointed.dot === undefined ? undefined : visible.items.get(pointed.dot);
  const spoken = visible.items.get(pointed.dot ?? selected ?? "");
  const hint = useMemo(
    () => (spoken ? connected(visible, spoken, focusOn(visible, spoken.key)) : HINT),
    [spoken, visible],
  );
  /** Rows turn red when the wave arrives. */
  const wave = (key: string) => {
    const distance = damage && (damage.key === key ? 0 : damage.items.get(key));
    return distance === undefined
      ? undefined
      : { transitionDelay: isStill ? "0ms" : `${distance * WAVE_MS}ms` };
  };
  const isHurt = (key: string) =>
    damage !== undefined && (damage.key === key || damage.items.has(key));

  return (
    <>
      <div
        className={`dp-stage ${isDragging ? "is-dragging" : ""} ${pointed.dot !== undefined || pointed.land ? "is-over" : ""}`}
        onClick={onClick as never}
        onPointerCancel={onPointerEnd}
        onPointerDown={onPointerDown}
        onPointerLeave={() => !drag.current && setPointed({})}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        ref={root}
      >
        <canvas aria-hidden="true" className="absolute inset-0 size-full" ref={canvas} />
        {lands.map(({ land, items, isOpen, rows, more, isLit }) => {
          const box = boxes.get(land);
          if (!box) return null;
          const { name, meaning } = LAND_TEXT[land];
          const color = landColor(personal, land);
          const limit = visible.limits.get(land);
          const note = personalOf(personal, landWho(land))?.note ?? "";
          return (
            <section
              aria-label={name}
              className={`dp-land is-${land} ${isLit ? "" : "is-dim"}`}
              key={land}
              ref={(element) => {
                stage.attach(land, element);
                return () => stage.attach(land, null);
              }}
              style={{ width: box.w, marginLeft: -box.w / 2, ...tint(color) }}
            >
              <div className="dp-head">
                <button
                  aria-expanded={isOpen}
                  aria-keyshortcuts="Shift+ArrowLeft Shift+ArrowRight Shift+ArrowUp Shift+ArrowDown + -"
                  className="dp-title"
                  data-drag=""
                  data-land={land}
                  onClick={() => !wasDragged.current && state.toggle(land)}
                  onKeyDown={(event) => onHeadKey(event, land)}
                  type="button"
                >
                  <span className="dp-name">
                    {name} <span className="dp-count">{items.length}</span>
                  </span>
                  <span className="dp-meaning">{meaning}</span>
                </button>
                {isOpen && (
                  <div className="dp-head-tools">
                    <button
                      aria-expanded={tools === land}
                      aria-label={`Change how ${name} looks`}
                      className="dp-round"
                      onClick={() => setTools(tools === land ? undefined : land)}
                      type="button"
                    >
                      <Icon name="tools" />
                    </button>
                    <button
                      aria-label={`Close ${name}`}
                      className="dp-round"
                      onClick={() => state.toggle(land)}
                      type="button"
                    >
                      <Icon name="close" />
                    </button>
                  </div>
                )}
              </div>
              <div className="dp-body" data-body={land} data-height={box.h}>
                {(isOpen || rows.length > 0) && (
                  <div
                    className={isOpen ? "dp-list" : "dp-near"}
                    data-list=""
                    onScroll={() => follow(land)}
                  >
                    <div data-content={land} ref={measure}>
                      {isOpen && tools === land && (
                        <div className="dp-details dp-land-tools">
                          <Swatches
                            label={`Color of ${name}`}
                            onChoose={(own) => state.edit(landWho(land), { color: own })}
                            value={color}
                          />
                          <Note
                            onChange={(text) => state.edit(landWho(land), { note: text })}
                            value={note}
                          />
                          <button
                            className="dp-small"
                            onClick={() => {
                              state.close();
                              state.edit(landWho(land), { hidden: true });
                            }}
                            type="button"
                          >
                            Hide all of {name}
                          </button>
                          <p className="text-muted">
                            Drag the name to move it. With the keyboard: Shift and the arrow keys
                            move it, + and − change its size when it is closed.
                          </p>
                        </div>
                      )}
                      {isOpen && tools !== land && note !== "" && (
                        <p className="dp-land-note">{displayText(note)}</p>
                      )}
                      {isOpen && items.length === 0 && (
                        <p className="p-3 text-center text-muted">Nothing was found here.</p>
                      )}
                      <ul
                        className={`${isOpen ? "dp-rows" : "dp-near-list"} ${land === "shared" ? "is-wide" : ""}`}
                      >
                        {rows.map((item) => {
                          const isSelected = isOpen && item.key === selected;
                          const words = lockWords(item.lock);
                          const isOff = !damage && near !== undefined && !near.has(item.key);
                          return (
                            <li key={item.key}>
                              <button
                                aria-expanded={isOpen ? isSelected : undefined}
                                className={`dp-row ${isSelected ? "is-selected" : ""} ${isOff ? "is-off" : ""} ${isHurt(item.key) ? "is-hurt" : ""}`}
                                data-row={item.key}
                                onClick={() => state.select(isSelected ? undefined : item)}
                                onFocus={() => setPointed({ dot: item.key, isRow: true })}
                                style={wave(item.key)}
                                type="button"
                              >
                                <span className="dp-dot" data-dot={item.key} />
                                <span className="min-w-0 grow">
                                  <span className="dp-row-name">{displayText(item.name)}</span>
                                  {isOpen && (
                                    <span className="dp-row-detail">
                                      {displayText(item.detail)}
                                    </span>
                                  )}
                                </span>
                                {isOpen && words !== null && (
                                  <span className="dp-lock">
                                    <Icon className="size-3.5" name="lock" />
                                    {displayText(words)}
                                  </span>
                                )}
                              </button>
                              {isSelected && (
                                <ItemDetails item={item} showLinks={false} state={state} />
                              )}
                            </li>
                          );
                        })}
                      </ul>
                      {isOpen && (more > 0 || (all.has(land) && items.length > MAIN)) && (
                        <button
                          className="dp-more"
                          onClick={() => {
                            const next = new Set(all);
                            if (!next.delete(land)) next.add(land);
                            setAll(next);
                          }}
                          type="button"
                        >
                          {all.has(land) ? "Show the main ones" : `Show all ${items.length}`}
                        </button>
                      )}
                      {!isOpen && more > 0 && (
                        <button
                          className="dp-more"
                          onClick={() => state.toggle(land)}
                          type="button"
                        >
                          and {more} more
                        </button>
                      )}
                      {isOpen && limit && (
                        <p className="p-2 text-center text-muted">
                          Only {limit.shown.toLocaleString()} of {limit.total.toLocaleString()} were
                          read.
                        </p>
                      )}
                    </div>
                  </div>
                )}
                {!isOpen && (
                  <span
                    aria-hidden="true"
                    className={`dp-size ${pointed.land === land ? "is-shown" : ""}`}
                    data-size={land}
                    title="Drag to change the size"
                  >
                    <Icon name="grip" />
                  </span>
                )}
              </div>
            </section>
          );
        })}
        <div
          aria-hidden="true"
          className={`dp-label ${labelled ? "is-shown" : ""}`}
          ref={(element) => {
            stage.label(element, labelled?.key);
          }}
        >
          {labelled && (
            <>
              <strong>{displayText(labelled.name)}</strong>
              <span>{displayText(labelled.detail)}</span>
              {lockWords(labelled.lock) !== null && (
                <span className="dp-lock">
                  <Icon className="size-3.5" name="lock" />
                  {displayText(lockWords(labelled.lock) ?? "")}
                </span>
              )}
            </>
          )}
        </div>
      </div>
      <Messages hint={hint} state={state} />
    </>
  );
}
