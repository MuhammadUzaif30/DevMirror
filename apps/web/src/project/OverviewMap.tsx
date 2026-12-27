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
  around,
  boundsOf,
  clamp,
  homes,
  lineUp,
  makeRoom,
  spread,
  widthFor,
} from "./layout";
import { importantOf } from "./labels";
import { Guide } from "./Guide";
import { TourCard } from "./TourCard";
import { DamageCard } from "./DamageCard";
import { shortOf } from "./explain";
import { Explanation, LandExplanation } from "./explanation";
import { EDGE, inside, spotFor } from "./card-place";
import { type Item, LANDS, LAND_TEXT, type LandKey, focusOn, focusOnLand } from "./model";
import { leave } from "./leave";
import { Messages } from "./parts";
import { HEX, itemColor, itemWho, landColor, landWho, personalOf, tint } from "./personal";
import { type DotInput, type LandInput, type Lit, Stage, WAVE_MS } from "./stage";
import type { OverviewState } from "./use-overview";
import { aloneWords, lockWords } from "./words";

/** The height of a name in an open territory. More than fit are shown when asked for. */
const ROW = 47;
/** With all the room, a row has one line. */
const LIST_ROW = 30;
/** The height of a name in another one. */
const LOW_ROW = 23;
/** Named shapes in a territory that is not open. */
const NEAR = 6;
/** Below the names, for the shapes that have none. */
const REST = 44;
const PAD = 18;
const DRAG_FROM = 5;

/** Where the card about what could be affected is. */
interface CardAt {
  x: number;
  y: number;
  /** The damage, the open territory and the size of the map that it was placed for. */
  damage?: unknown;
  opened?: unknown;
  frame?: unknown;
  /** The map has moved aside for it. */
  isAside: boolean;
  /** The user has put it there. */
  isOwn: boolean;
}
/** What the card of the tour covers. */
const TOUR_CARD = 165;

interface Pointed {
  land?: LandKey;
  dot?: string;
  /** From a row: it has its name already. */
  isRow?: boolean;
}

interface Drag {
  kind: "land" | "dot" | "size" | "view";
  key: string;
  startX: number;
  startY: number;
  /** From the pointer to the middle, the size at the start, or where the pointer was last. */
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
  const { visible, personal, open, selected, focus, damage, stop } = state;
  const [stage] = useState(() => new Stage());
  const [size, setSize] = useState({ width: 1200, height: 620 });
  const [pointed, setPointed] = useState<Pointed>({});
  const [all, setAll] = useState<ReadonlySet<LandKey>>(new Set());
  const [isLost, setIsLost] = useState(false);
  const [lastMoved, setLastMoved] = useState<LandKey | undefined>(undefined);
  const [isDragging, setIsDragging] = useState(false);
  const isStill = useMedia("(prefers-reduced-motion: reduce)");
  const { heights, measure } = useHeights();
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const card = useRef<HTMLElement>(null);
  const cardAt = useRef<CardAt>({ x: 0, y: 0, isAside: false, isOwn: false });
  const drag = useRef<Drag | undefined>(undefined);
  const wasDragged = useRef(false);

  const frame = useMemo<Frame>(
    () => ({ left: 28, top: 6, right: size.width - 28, bottom: size.height - 34 }),
    [size],
  );

  /** What decides which shapes are named outside the open territory. */
  const near = useMemo<ReadonlyMap<string, number> | undefined>(
    () => (damage ? new Map([[damage.key, 0], ...damage.items]) : (stop?.lit ?? focus)?.items),
    [damage, focus, stop],
  );

  const lookAt = state.pointed;
  const tallest = frame.bottom - frame.top - HEAD;
  /** How tall a territory of the row may get, so that Shared UI has its place below. */
  const above = tallest - (state.hiddenLands.includes("shared") ? 0 : 118);
  /** In a low window there is room for fewer names. */
  const named = clamp(Math.floor((above - 2 * PAD - REST - 28) / 26), 1, NEAR);

  /** One is open: then it has the middle, and the others stand around it. */
  const opened = useMemo(
    () =>
      open === undefined || state.hiddenLands.includes(open)
        ? undefined
        : around(
            frame,
            LANDS.filter((land) => !state.hiddenLands.includes(land)),
            open,
          ),
    [frame, open, state.hiddenLands],
  );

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
        const height = opened?.get(land)?.h ?? 0;
        const fits = Math.max(
          4,
          Math.floor((height - (isHome ? 60 : 150)) / (isHome ? ROW : LIST_ROW)),
        );
        // A few more are no reason to hide them.
        const isLong = isOpen && items.length > fits + 6;
        const main = order.filter(
          ({ key }, i) => !isLong || all.has(land) || i < fits || key === selected,
        );
        const room = opened ? Math.max(1, Math.floor((height - 12) / LOW_ROW)) : named;
        // "and 2 more" needs a line, too.
        // A file without a shape: the whole map, and names would only be in the way.
        const isWhole = stop !== undefined && !stop.item;
        const most = isWhole
          ? 0
          : opened && byDistance.length > room
            ? Math.max(1, room - 1)
            : room;
        const rows = isOpen ? main : byDistance.slice(0, most);
        // What is pointed at in the card is never only one of "and 2 more".
        const wanted = lookAt && byDistance.find(({ key }) => lookAt.has(key));
        if (!isOpen && wanted && !rows.some(({ key }) => lookAt?.has(key))) {
          rows.splice(-1, 1, wanted);
        }
        return {
          land,
          items,
          isOpen,
          rows,
          more: isOpen ? items.length - main.length : byDistance.length - rows.length,
          isLong,
          rest: isOpen ? [] : items.filter((item) => !rows.includes(item)),
          isLit: items.length > 0 && (!near || damage !== undefined || lit.length > 0),
        };
      }),
    [all, damage, lookAt, named, near, open, opened, selected, state.hiddenLands, stop, visible],
  );

  /** What each one of the open territory is for. */
  const shorts = useMemo(
    () =>
      new Map(
        (open === undefined ? [] : (visible.byLand.get(open) ?? [])).map((item) => [
          item.key,
          shortOf(state.data, visible, item),
        ]),
      ),
    [open, state.data, visible],
  );

  const { startHere } = state.data;
  const ranks = useMemo(
    () => importantOf(visible, new Set(startHere?.files.map(({ path }) => path))),
    [startHere, visible],
  );
  const lines = useMemo(
    () => visible.links.map((link) => ({ ...link, isHidden: link.threads.size === 0 })),
    [visible],
  );

  /* ------------------------------------------------ Where each territory is */

  /** Where they are when none is open: that is where the user put them. */
  const places = useMemo(() => {
    const width = frame.right - frame.left;
    const height = frame.bottom - frame.top;
    const sizes = new Map(
      lands.map(({ land, items, rows, rest }) => {
        const own = personalOf(personal, landWho(land))?.size;
        const isShared = land === "shared";
        const w = own
          ? clamp((own.width / 1000) * width, 96, 460)
          : isShared
            ? clamp(width * 0.42, 340, 560)
            : widthFor(frame);
        const plain = isShared
          ? 78
          : clamp(150 + (items.length * 2100) / Math.max(120, w), Math.max(170, w * 0.72), 420);
        const content = heights.get(land) ?? rows.length * 28 + 20;
        const h =
          rows.length > 0 && !opened
            ? content + 2 * PAD + (rest.length > 0 ? REST : 0)
            : own
              ? (own.height / 1000) * height
              : plain;
        return [land, { w, h: clamp(h, 60, isShared && !own ? 104 : above) }] as const;
      }),
    );
    const placed = homes(frame, sizes);
    for (const [land, box] of placed) {
      const at = personalOf(personal, landWho(land))?.position;
      if (!at) continue;
      placed.set(land, {
        ...box,
        x: frame.left + (at.x / 1000) * width,
        y: frame.top + (at.y / 1000) * height,
      });
    }
    return makeRoom(placed, lastMoved);
  }, [above, frame, heights, lands, lastMoved, opened, personal]);
  const boxes = opened ?? places;

  /* ------------------------------------------------------------ The drawing */

  useLayoutEffect(() => {
    const element = root.current;
    if (!element || !canvas.current) return;
    stage.mount(canvas.current, element, setIsLost);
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
    // While it grows, its content stays at the left edge: that is what counts.
    const own = (body.querySelector(".dp-open, .dp-near") ?? body).getBoundingClientRect();
    // The map may be seen from further away.
    const scale = own.width / body.offsetWidth || 1;
    for (const mark of body.querySelectorAll<HTMLElement>("[data-dot]")) {
      const { left, top, width, height } = mark.getBoundingClientRect();
      const y = (top + height / 2 - own.top) / scale;
      const limit = Number(body.dataset.height);
      places.set(mark.dataset.dot ?? "", {
        x: (left + width / 2 - own.left - own.width / 2) / scale,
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
      landInputs.push({
        key: land,
        color: HEX[landColor(personal, land)],
        box,
        isList: hasList,
        isOpen,
      });
      const rowPlaces = placesIn(land);
      const size = (item: Item) => {
        const own = personalOf(personal, itemWho(item))?.size;
        return own ? clamp(own.width / 20, 4, 22) : radius(item);
      };
      const isSmall = opened !== undefined && !isOpen;
      const spots =
        hasList || isSmall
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
          name: displayText(item.name),
          color: HEX[itemColor(personal, item)],
          isQuiet: item.threads.size === 0,
          isLoose: item.looseEnds.length > 0,
          isChosen: item.key === selected,
        };
        if (row) dots.push({ ...base, ...row, r: 5.5, isRow: true });
        else if (spot) {
          dots.push({
            ...base,
            x: spot.x,
            y: spot.y + (hasList && !isSmall ? (box.h - REST) / 2 - 6 : 0),
            r: hasList ? 3.5 : isSmall ? 4 : size(item),
            isRow: false,
            rank: hasList || isSmall ? undefined : ranks.get(item.key),
            // There, the names need all the room.
            isGone: isSmall && hasList,
          });
        }
      }
    }
    stage.update(landInputs, dots, lines, visible.site);
  });

  const follow = (land: LandKey) => stage.scroll(placesIn(land));

  /* ------------------------------------------------------------------ The view */

  const fit = useCallback(() => {
    const all = boundsOf(places.values());
    if (all) stage.goTo(stage.viewOf(all, frame, 1));
  }, [frame, places, stage]);

  useLayoutEffect(() => {
    if (opened) stage.show({ x: 0, y: 0, z: 1 }, true);
    else if (stop) {
      const land = stop.item?.land;
      const own = land === undefined ? undefined : places.get(land);
      const part = boundsOf(own ? [own] : places.values());
      const into = { ...frame, top: frame.top + 14, bottom: frame.bottom - TOUR_CARD };
      if (part) stage.show(stage.viewOf(part, into, own ? 1.45 : 1), false);
    } else if (!damage || !cardAt.current.isAside) stage.giveBack();
  }, [damage, frame, opened, places, stage, stop]);

  const putCard = useCallback(
    (x: number, y: number, isGliding = false) => {
      const element = card.current;
      if (!element) return;
      // It goes to another place by itself: the eye can follow it there.
      element.toggleAttribute("data-gliding", isGliding);
      const own = { width: element.offsetWidth, height: element.offsetHeight };
      const at = inside({ x, y }, own, size);
      Object.assign(cardAt.current, at);
      element.style.transform = `translate3d(${Math.round(at.x)}px, ${Math.round(at.y)}px, 0)`;
    },
    [size],
  );
  const float = useMemo(
    () => ({
      at: () => ({ x: cardAt.current.x, y: cardAt.current.y }),
      to: (x: number, y: number) => {
        cardAt.current.isOwn = true;
        putCard(x, y);
      },
      keep: () => putCard(cardAt.current.x, cardAt.current.y),
    }),
    [putCard],
  );

  /**
   * The card never hides what it is about. It takes the place where it covers nothing that could
   * be affected. If there is none, the map moves aside. Then it stays there, until the user moves it.
   */
  useLayoutEffect(() => {
    const own = cardAt.current;
    const element = card.current;
    if (!damage) {
      cardAt.current = { x: 0, y: 0, isAside: false, isOwn: false };
      return;
    }
    if (opened) own.isAside = false;
    if (!element) return;
    if (own.damage === damage && own.opened === opened && own.frame === frame) return;
    const wasThere = own.damage === damage;
    if (!wasThere) own.isOwn = false;
    Object.assign(own, { damage, opened, frame });
    if (own.isOwn) return putCard(own.x, own.y);

    const hurt = new Set(
      [damage.key, ...damage.items.keys()].map((key) => visible.items.get(key)?.land),
    );
    const parts = [...boxes].flatMap(([land, box]) => {
      const all = boundsOf([box]);
      if (!all) return [];
      // Of the open one, the list is what matters. The rest of it is free for the card.
      const list = land === open && root.current?.querySelector<HTMLElement>(".dp-list");
      const isHurt = hurt.has(land);
      if (!list) return [{ all, isHurt }];
      const isOwner = visible.items.get(damage.key)?.land === land;
      const right = isOwner ? all.left + list.offsetWidth : all.right;
      return [
        { all: { ...all, right }, isHurt: true },
        // The name of what is open.
        { all: { ...all, bottom: all.top + (box.head ?? HEAD) }, isHurt: true },
      ];
    });
    const isRed = (key: string) => damage.links.has(key);
    const wires = visible.links.flatMap((link) => {
      const [from, to] = [stage.pointOf(link.from), stage.pointOf(link.to)];
      if (!isRed(link.key) || !from || !to) return [];
      return [0.2, 0.35, 0.5, 0.65, 0.8].map((part) => ({
        x: from.x + (to.x - from.x) * part,
        y: from.y + (to.y - from.y) * part,
      }));
    });
    const base = root.current?.getBoundingClientRect();
    const tools = [...(root.current?.querySelectorAll(".dp-view") ?? [])].map((tool) => {
      const { left, top, right, bottom } = tool.getBoundingClientRect();
      const [x, y] = [base?.left ?? 0, base?.top ?? 0];
      return { left: left - x, top: top - y, right: right - x, bottom: bottom - y };
    });
    const ownSize = { width: element.offsetWidth, height: element.offsetHeight };
    const spotIn = ({ x, y, z }: { x: number; y: number; z: number }) => {
      const point = (one: { x: number; y: number }) => ({ x: one.x * z + x, y: one.y * z + y });
      const seen = ({ all }: { all: Frame }): Frame => ({
        left: all.left * z + x,
        top: all.top * z + y,
        right: all.right * z + x,
        bottom: all.bottom * z + y,
      });
      return spotFor(ownSize, size, {
        affected: [...parts.filter(({ isHurt }) => isHurt).map(seen), ...tools],
        others: parts.filter(({ isHurt }) => !isHurt).map(seen),
        lines: wires.map(point),
        from: point(stage.pointOf(damage.key) ?? { x: 0, y: 0 }),
      });
    };
    const now = opened ? { x: 0, y: 0, z: 1 } : stage.aim;
    let spot = spotIn(now);
    const part = boundsOf([...boxes].flatMap(([land, box]) => (hurt.has(land) ? [box] : [])));
    if (!spot.isFree && !opened && part) {
      // There is no room: the map makes some, on the side that is further away.
      const isRight = ((part.left + part.right) / 2) * now.z + now.x <= size.width / 2 + 40;
      const wide = ownSize.width + EDGE + 20;
      const into = isRight ? { ...frame, right: size.width - wide } : { ...frame, left: wide };
      const view = stage.viewOf(part, into, Math.min(1, now.z));
      own.isAside = true;
      stage.show(view, false);
      spot = spotIn(view);
    }
    putCard(spot.x, spot.y, wasThere);
  });

  // After a reset, everything is at its place: also what is seen of it.
  const { resets } = state;
  const reset = useRef(resets);
  useEffect(() => {
    if (reset.current === resets) return;
    reset.current = resets;
    fit();
  }, [fit, resets]);

  // React would listen passively, and then the page zooms instead of the map.
  useEffect(() => {
    const element = root.current;
    if (!element || opened) return;
    const onWheel = (event: WheelEvent) => {
      if ((event.target as HTMLElement).closest(".dp-damage")) return;
      event.preventDefault();
      const { left, top } = element.getBoundingClientRect();
      const unit = event.deltaMode === 1 ? 32 : 1;
      if (event.shiftKey || (event.deltaX !== 0 && !event.ctrlKey)) {
        const [dx, dy] = event.deltaX === 0 ? [event.deltaY, 0] : [event.deltaX, event.deltaY];
        stage.pan(-dx * unit, -dy * unit);
      } else {
        const by = clamp(event.deltaY * unit, -240, 240) * (event.ctrlKey ? 0.01 : 0.0022);
        stage.zoomAt(event.clientX - left, event.clientY - top, Math.exp(-by));
      }
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [opened, stage]);

  const zoom = (factor: number) => stage.zoomAt(size.width / 2, size.height / 2, factor);

  /** With the keyboard, one can get to a territory that is out of sight. */
  const reveal = (land: LandKey) => {
    const box = places.get(land);
    if (!box || opened || stop) return;
    const [from, to] = [stage.toMap(0, 0), stage.toMap(size.width, size.height)];
    const isSeen = box.x > from.x && box.x < to.x && box.y > from.y && box.y < to.y;
    const z = stage.zoom;
    if (!isSeen) stage.goTo({ x: size.width / 2 - box.x * z, y: size.height / 2 - box.y * z, z });
  };

  const lit = useMemo<Lit | undefined>(() => {
    if (damage) {
      return {
        items: new Map([[damage.key, 0], ...damage.items]),
        links: damage.links,
        broken: damage.key,
        pointed: lookAt,
      };
    }
    if (isDragging && pointed.dot === undefined) return stop?.lit ?? focus;
    if (pointed.dot !== undefined) return { ...focusOn(visible, pointed.dot), named: pointed.dot };
    if (stop) return stop.lit;
    if (focus) return focus;
    return pointed.land && pointed.land !== open
      ? { ...focusOnLand(visible, pointed.land), strength: 0.4 }
      : undefined;
  }, [damage, focus, isDragging, lookAt, open, pointed, stop, visible]);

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
    // What is behind the card is not meant.
    if (target.closest(".dp-damage")) return {};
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
    if (target.closest("button:not([data-drag], [data-row]), textarea, .dp-open, .dp-damage"))
      return;
    const from = stage.toMap(x, y);
    const near = target.closest<HTMLElement>("[data-near]")?.dataset.near as LandKey | undefined;
    const { dot, land } = near ? { dot: undefined, land: near } : find(event);
    if (land && land !== open) stage.poke(x, y);
    // What is still on its way is caught. That is not a click.
    if (stage.hold(land)) wasDragged.current = true;
    if (dot !== undefined) {
      const point = stage.pointOf(dot);
      if (point)
        drag.current = {
          ...base,
          kind: "dot",
          key: dot,
          dx: point.x - from.x,
          dy: point.y - from.y,
        };
    } else if (land && land !== open) {
      const point = stage.placeOf(land);
      if (point)
        drag.current = {
          ...base,
          kind: "land",
          key: land,
          dx: point.x - from.x,
          dy: point.y - from.y,
        };
    } else if (!land && !opened) {
      drag.current = { ...base, kind: "view", key: "", dx: event.clientX, dy: event.clientY };
    }
  };

  const onPointerMove = (event: PointerEvent) => {
    const own = drag.current;
    if (!own) {
      const next = find(event);
      if (next.dot !== pointed.dot || next.land !== pointed.land) setPointed(next);
      // Over text and buttons, nothing behind them moves.
      const isOver = (event.target as HTMLElement).closest(".dp-damage, .dp-open, .dp-view");
      const { x, y } = at(event);
      if (isOver) stage.leave();
      else stage.brush(x, y);
      return;
    }
    const [mx, my] = [event.clientX - own.startX, event.clientY - own.startY];
    if (!own.isMoving) {
      if (Math.hypot(mx, my) < DRAG_FROM) return;
      own.isMoving = true;
      wasDragged.current = true;
      root.current?.setPointerCapture(event.pointerId);
      setIsDragging(true);
      setPointed(
        own.kind === "dot"
          ? { dot: own.key }
          : own.kind === "view"
            ? {}
            : { land: own.key as LandKey },
      );
    }
    const pointer = at(event);
    const { x, y } = stage.toMap(pointer.x, pointer.y);
    stage.follow(pointer.x, pointer.y);
    const scale = stage.zoom;
    if (own.kind === "view") {
      stage.pan(event.clientX - own.dx, event.clientY - own.dy);
      own.dx = event.clientX;
      own.dy = event.clientY;
    } else if (own.kind === "dot") stage.dragDot(own.key, x + own.dx, y + own.dy);
    else if (own.kind === "land") stage.dragLand(own.key as LandKey, x + own.dx, y + own.dy);
    else
      stage.dragSize(
        own.key as LandKey,
        clamp(own.dx + (2 * mx) / scale, 96, 460),
        clamp(own.dy + (2 * my) / scale, 70, 420),
      );
  };

  const onPointerEnd = () => {
    const own = drag.current;
    drag.current = undefined;
    if (!own?.isMoving) return;
    setIsDragging(false);
    if (own.kind === "view") {
      stage.throwView();
      return;
    }
    if (own.kind === "dot") {
      const item = visible.items.get(own.key);
      const share = stage.shareOf(own.key);
      if (item && share) state.edit(itemWho(item), { position: share });
    } else if (!opened) {
      const land = own.key as LandKey;
      const box = own.kind === "land" ? stage.throwLand(land) : stage.boxOf(land);
      if (box) keepBox(land, box, own.kind);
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
    if ((event.target as HTMLElement).closest("button, textarea, .dp-open, .dp-view, .dp-damage"))
      return;
    const { x, y } = at(event);
    const { dot, land } = stage.pick(x, y);
    const item = dot === undefined ? undefined : visible.items.get(dot);
    if (item) state.select(item);
    else if (land) {
      if (land !== open) state.toggle(land);
    } else state.close();
  };

  /** The same as dragging, for the keyboard. */
  const onHeadKey = (event: KeyboardEvent, land: LandKey) => {
    const box = opened ? undefined : stage.boxOf(land);
    const move = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[
      event.key
    ];
    if (move && event.shiftKey) {
      event.preventDefault();
      if (!box) return;
      const [dx = 0, dy = 0] = move;
      keepBox(land, { ...box, x: box.x + dx * 30, y: box.y + dy * 30 }, "land");
    } else if ((event.key === "+" || event.key === "-") && box) {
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
      // Another tab is in front.
      if (root.current?.closest("[data-behind]")) return;
      if (event.key === "Escape" && !isTyping) {
        if (state.damage) {
          leave(card.current);
          state.heal();
        } else if (state.selected !== undefined) state.select(undefined);
        else state.close();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [state]);

  /* ---------------------------------------------------------------- The page */

  const under = visible.items.get(pointed.dot ?? "");
  // In a list its name is next to it already.
  const labelled = pointed.isRow || under?.land === open ? undefined : under;
  const spoken = visible.items.get(pointed.dot ?? selected ?? "");
  /** Empty while nothing is pointed at. Its line stays, so that the map does not jump. */
  const hint = useMemo(
    () =>
      // What is chosen has its text beside the list already.
      !spoken || (spoken.key === selected && spoken.land === open)
        ? ""
        : aloneWords(spoken) || shortOf(state.data, visible, spoken),
    [open, selected, spoken, state.data, visible],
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
  const look = (key: string) =>
    lookAt === undefined || key === damage?.key ? "" : lookAt.has(key) ? "is-pointed" : "is-aside";
  const broken = damage && state.isSettled ? visible.items.get(damage.key) : undefined;

  return (
    <>
      <div
        className={`dp-stage ${opened ? "has-open" : ""} ${stop ? "is-tour" : ""} ${isDragging ? "is-dragging" : ""} ${pointed.dot !== undefined || pointed.land ? "is-over" : ""}`}
        onClick={onClick as never}
        onPointerCancel={onPointerEnd}
        onPointerDown={onPointerDown}
        onPointerLeave={() => {
          stage.leave();
          if (!drag.current) setPointed({});
        }}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        ref={root}
      >
        <canvas aria-hidden="true" className="absolute inset-0 size-full" ref={canvas} />
        {lands.map(({ land, items, isOpen, isLong, rows, more, isLit }) => {
          const box = boxes.get(land);
          if (!box) return null;
          const { name, meaning } = LAND_TEXT[land];
          const color = landColor(personal, land);
          const limit = visible.limits.get(land);
          const chosen = isOpen && selected !== undefined ? visible.items.get(selected) : undefined;
          const about = `dp-about-${land}`;
          // Their address is worth a line. The name of a file is its address.
          const isAddressed = land === "pages" || land === "api";
          return (
            <section
              aria-label={name}
              className={`dp-land ${box.side ? "is-below" : ""} ${isOpen ? "is-open" : ""} ${isLit ? "" : "is-dim"}`}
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
                  onFocus={(event) => event.target.matches(":focus-visible") && reveal(land)}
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
                {isOpen && (
                  <div
                    className={`dp-open ${chosen ? "" : "is-list"} ${broken?.land === land ? "has-card" : ""}`}
                  >
                    <div className="dp-list" onScroll={() => follow(land)}>
                      {items.length === 0 && (
                        <p className="p-3 text-center text-muted">Nothing was found here.</p>
                      )}
                      <ul className="dp-rows">
                        {rows.map((item) => {
                          const isSelected = item.key === selected;
                          const isOff = !damage && near !== undefined && !near.has(item.key);
                          const words = lockWords(item.lock);
                          return (
                            <li key={item.key}>
                              <button
                                aria-controls={isSelected ? about : undefined}
                                aria-expanded={isSelected}
                                className={`dp-row ${isSelected ? "is-selected" : ""} ${isOff ? "is-off" : ""} ${isHurt(item.key) ? "is-hurt" : ""} ${look(item.key)}`}
                                data-row={item.key}
                                onClick={() => state.select(item)}
                                onFocus={() => setPointed({ dot: item.key, isRow: true })}
                                style={wave(item.key)}
                                type="button"
                              >
                                <span className="dp-dot" data-dot={item.key} />
                                <span className="min-w-0 grow">
                                  <span className="dp-row-name" title={displayText(item.name)}>
                                    {displayText(item.name)}
                                  </span>
                                  {isAddressed && (
                                    <span className="dp-row-detail">
                                      {displayText(item.detail)}
                                    </span>
                                  )}
                                  {(!isAddressed || !chosen) && (
                                    <span className="dp-row-about">
                                      {displayText(shorts.get(item.key) ?? "")}
                                    </span>
                                  )}
                                </span>
                                {words !== null && (
                                  <span className="dp-lock" title={words}>
                                    <Icon className="size-3.5" name="lock" />
                                    <span className="sr-only">{displayText(words)}</span>
                                  </span>
                                )}
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                      {isLong && (
                        <button
                          className="dp-more"
                          onClick={() => {
                            const next = new Set(all);
                            if (!next.delete(land)) next.add(land);
                            setAll(next);
                          }}
                          type="button"
                        >
                          {all.has(land) ? "Show fewer" : `Show all ${items.length}`}
                        </button>
                      )}
                      {limit && (
                        <p className="p-2 text-center text-muted">
                          Only {limit.shown.toLocaleString()} of {limit.total.toLocaleString()} were
                          read.
                        </p>
                      )}
                    </div>
                    {chosen ? (
                      <Explanation id={about} item={chosen} state={state} />
                    ) : (
                      <LandExplanation land={land} state={state} />
                    )}
                  </div>
                )}
                {!isOpen && rows.length > 0 && (
                  <div className="dp-near" data-near={land}>
                    <div data-content={land} ref={measure}>
                      <ul className={box.side ? "is-wide" : ""}>
                        {rows.map((item) => (
                          <li key={item.key}>
                            <button
                              className={`dp-row ${isHurt(item.key) ? "is-hurt" : ""} ${look(item.key)}`}
                              data-row={item.key}
                              onClick={() => !wasDragged.current && state.select(item)}
                              onFocus={() => setPointed({ dot: item.key, isRow: true })}
                              style={wave(item.key)}
                              type="button"
                            >
                              <span className="dp-dot" data-dot={item.key} />
                              <span className="dp-row-name" title={displayText(item.name)}>
                                {displayText(item.name)}
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                      {more > 0 && (
                        <button
                          className="dp-more"
                          onClick={() => !wasDragged.current && state.toggle(land)}
                          type="button"
                        >
                          and {more} more
                        </button>
                      )}
                    </div>
                  </div>
                )}
                {!opened && (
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
        {damage && broken && (
          <DamageCard
            damage={damage}
            isBrief={opened !== undefined && open !== broken.land}
            key={`${damage.key} ${damage.symbol}`}
            float={float}
            ref={card}
            state={state}
          />
        )}
        {!opened && (
          <div aria-label="View" className="dp-view" role="group">
            <button
              aria-label="Zoom out"
              className="dp-round"
              onClick={() => zoom(1 / 1.4)}
              type="button"
            >
              <Icon name="minus" />
            </button>
            <button
              aria-label="Zoom in"
              className="dp-round"
              onClick={() => zoom(1.4)}
              type="button"
            >
              <Icon name="plus" />
            </button>
            <button
              className={`dp-button ${isLost ? "dp-strong is-calling" : ""}`}
              onClick={fit}
              type="button"
            >
              {isLost ? "Bring the map back" : "Fit to screen"}
            </button>
          </div>
        )}
      </div>
      <Guide state={state} />
      <Messages hasCard={broken !== undefined} hint={hint} state={state} />
      {stop && <TourCard state={state} />}
    </>
  );
}
