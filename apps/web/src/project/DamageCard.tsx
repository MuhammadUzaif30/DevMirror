import {
  type CSSProperties,
  Fragment,
  type PointerEvent,
  type ReactNode,
  type Ref,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { count, displayText } from "../analysis-text";
import type { Affected, AffectedStory, Damage } from "./breaking";
import { startOf } from "./flow-start";
import { Icon } from "./icons";
import { byImportance } from "./importance";
import { leave } from "./leave";
import { HEX, landColor } from "./personal";
import type { OverviewState } from "./use-overview";

/** So many are shown before somebody asks for all. */
const FEW = 6;

/** The reason once for all that share it, in the order of the list. */
function byReason<T extends { reason: string }>(all: readonly T[]): [string, T[]][] {
  const groups = new Map<string, T[]>();
  for (const one of all) groups.set(one.reason, [...(groups.get(one.reason) ?? []), one]);
  return [...groups];
}

/** The sentences are about one. Here they are about several. */
const forAll = (reason: string, howMany: number) =>
  howMany > 1 ? reason.replace(/^It uses /, "They use ") : reason;

/** The page "Login" says nothing new below "Log in". */
const isSaid = (page: string, action: string) =>
  page.replaceAll(" ", "").toLowerCase() === action.replaceAll(" ", "").toLowerCase();

const isPart = (reason: string) => /is a part of it\.$/.test(reason);

/** The card can be moved on the map. */
export interface Float {
  at: () => { x: number; y: number };
  to: (x: number, y: number) => void;
  /** It has become larger or smaller: all of it stays on the map. */
  keep: () => void;
}

const ARROWS: Record<string, readonly [number, number]> = {
  ArrowLeft: [-24, 0],
  ArrowRight: [24, 0],
  ArrowUp: [0, -24],
  ArrowDown: [0, 24],
};

/** What could be affected by the broken shape. */
export function DamageCard({
  state,
  damage,
  float,
  ref,
}: {
  state: OverviewState;
  damage: Damage;
  float?: Float;
  ref?: Ref<HTMLElement>;
}) {
  const { data, map, personal } = state;
  const [isAll, setIsAll] = useState(false);
  /** Folded or not by the user. */
  const [isBrief, setIsBrief] = useState(false);
  const grab = useRef<{ x: number; y: number } | undefined>(undefined);
  const head = useRef<HTMLHeadingElement>(null);
  const entries = useMemo(
    () => [...startOf(data).values()].flatMap((all) => all.flatMap((group) => group.entries)),
    [data],
  );

  // The button that was just pressed is gone. The keyboard goes on here.
  useEffect(() => {
    const active = document.activeElement;
    if (!active || active === document.body || active.closest(".dp-explain"))
      head.current?.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => float?.keep(), [isAll, isBrief, float]);

  /** What it is called in "Request flow", the most important first. */
  const [stories, possible] = useMemo(() => {
    const named = (all: readonly AffectedStory[]) =>
      all.map(nameOf).sort((a, b) => {
        const [first, second] = [a.shown[0], b.shown[0]];
        if (!first || !second) return Number(!first) - Number(!second);
        return Number(b.isHere) - Number(a.isHere) || byImportance(first, second);
      });
    return [named(damage.flows), named(damage.possible)];

    function nameOf(one: AffectedStory) {
      const own = entries.filter((entry) => entry.flow.id === one.id);
      const here = own.filter(({ site }) => site === map.site);
      const shown = (here.length > 0 ? here : own).sort(byImportance);
      return { ...one, shown, isHere: here.length > 0 };
    }
  }, [damage, entries, map]);

  const part = (one: Affected) => (
    <Line
      isShort
      key={one.id}
      onPoint={state.point}
      shapes={one.shapes}
      {...(one.land ? { color: HEX[landColor(personal, one.land)] } : {})}
    >
      <b>{displayText(one.name)}</b>
      {one.shapes.length === 0 && <span className="sr-only"> (not on this map)</span>}
    </Line>
  );
  const flow = ({ id, isHere, shapes, shown, title }: (typeof stories)[number]) => {
    const pages = [...new Set(shown.map(({ page }) => page))];
    const where = [
      ...pages.slice(0, 2),
      ...(pages.length > 2 ? [`${pages.length - 2} more`] : []),
    ].join(", ");
    const other = isHere ? undefined : map.siteNames.get(shown[0]?.site ?? "");
    const words = (
      <>
        <b>{displayText(shown[0]?.label ?? title ?? "A request")}</b>
        {where !== "" && !isSaid(where, shown[0]?.label ?? "") && (
          <small>
            {displayText(where)}
            {other !== undefined && ` (${displayText(other)})`}
          </small>
        )}
      </>
    );
    return (
      <Line
        color={state.canWatch(id) ? undefined : "var(--muted)"}
        isFlow={state.canWatch(id)}
        key={id}
        onPoint={state.point}
        shapes={shapes}
      >
        {state.onFlow && shown.length > 0 && state.canWatch(id) ? (
          <button
            onClick={() => {
              state.point(undefined);
              state.onFlow?.(id);
            }}
            type="button"
          >
            {words}
          </button>
        ) : (
          words
        )}
      </Line>
    );
  };

  const { parts, tests } = damage;
  const more = possible.length - Math.min(FEW, possible.length);
  const total = parts.length + stories.length + (tests?.length ?? 0);
  const noticed = isAll ? stories : stories.slice(0, FEW);
  const inCode = isAll ? parts : parts.slice(0, Math.max(0, FEW - noticed.length));
  const isEmptyDot = inCode.some(({ shapes }) => shapes.length === 0);
  const hidden = [...damage.items.keys()].filter((key) => !state.visible.items.has(key)).length;

  return (
    <section
      aria-label={`What ${displayText(damage.name)} could affect`}
      className={`dp-damage ${isBrief ? "is-brief" : ""}`}
      ref={ref}
    >
      <div
        className={`dp-damage-top ${float ? "is-loose" : ""}`}
        onLostPointerCapture={() => {
          grab.current = undefined;
        }}
        onPointerDown={(event) => {
          if (!float || event.button !== 0) return;
          if ((event.target as HTMLElement).closest("button")) return;
          const { x, y } = float.at();
          grab.current = { x: event.clientX - x, y: event.clientY - y };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={({ clientX, clientY }) => {
          if (grab.current) float?.to(clientX - grab.current.x, clientY - grab.current.y);
        }}
      >
        <header aria-live="polite">
          <p>If {displayText(damage.name)} breaks</p>
          <h3 ref={head} tabIndex={-1}>
            {damage.sentence}
          </h3>
        </header>
        {float && (
          <button
            aria-expanded={!isBrief}
            aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown"
            aria-label={isBrief ? "Show the details" : "Hide the details"}
            className="dp-round"
            onClick={() => setIsBrief(!isBrief)}
            onKeyDown={(event) => {
              const by = ARROWS[event.key];
              if (!by) return;
              // The same as dragging, for the keyboard.
              event.preventDefault();
              const { x, y } = float.at();
              float.to(x + by[0], y + by[1]);
            }}
            title={isBrief ? "Show the details" : "Hide the details"}
            type="button"
          >
            <Icon className={isBrief ? "" : "rotate-180"} name="down" />
          </button>
        )}
      </div>
      {!isBrief && (
        <div className={`dp-damage-list ${isAll ? "is-all" : ""}`}>
          {noticed.length > 0 && (
            <Part title="What users notice first">
              {byReason(noticed).map(([reason, all]) => (
                <Fragment key={reason}>
                  <p>
                    {isPart(reason)
                      ? all.length > 1
                        ? `All of them go through ${displayText(damage.name)}.`
                        : `It goes through ${displayText(damage.name)}.`
                      : displayText(reason)}
                  </p>
                  <ul>{all.map(flow)}</ul>
                </Fragment>
              ))}
            </Part>
          )}
          {inCode.length > 0 && (
            <Part title="In the code, nearest first">
              {byReason(inCode).map(([reason, all]) => (
                <Fragment key={reason}>
                  <p>{displayText(forAll(reason, all.length))}</p>
                  <ul className="dp-damage-short">{all.map(part)}</ul>
                </Fragment>
              ))}
              {isEmptyDot && <p>An empty dot: it is not on this map.</p>}
            </Part>
          )}
          {possible.length > 0 && (
            <Part title="Possible, but not certain">
              <p>
                The code does not say for sure that{" "}
                {possible.length === 1 ? "this request goes" : "these requests go"} there, so{" "}
                {possible.length === 1 ? "it is" : "they are"} not counted.
              </p>
              <ul>{(isAll ? possible : possible.slice(0, FEW)).map(flow)}</ul>
            </Part>
          )}
          {isAll && tests !== null && (
            <Part title="Tests to run">
              {tests.length > 0 ? (
                <ul className="dp-damage-short">{tests.map(part)}</ul>
              ) : (
                <p>No test covers this.</p>
              )}
            </Part>
          )}
          {damage.isCut && <p>This list is not complete: there is more than is shown here.</p>}
          {damage.elsewhere.length > 0 && (
            <p>
              Pages of the {damage.elsewhere.map(displayText).join(" and the ")} could be affected,
              too.
            </p>
          )}
          {hidden > 0 && <p>{count(hidden, "of them")} you have hidden.</p>}
        </div>
      )}
      {!isBrief && (
        <div className="dp-damage-rest">
          <p>
            <b>Not affected:</b> {displayText(damage.unaffected)}, as far as the code shows.
          </p>
          <p>
            <b>What DevMirror cannot see:</b> {displayText(damage.unseen)}
          </p>
        </div>
      )}
      <footer>
        <button
          className="dp-button dp-strong"
          onClick={({ currentTarget }) => {
            // The keyboard goes back to where it was.
            const stage = currentTarget.closest(".dp-stage");
            leave(currentTarget.closest(".dp-damage"));
            state.heal();
            [...(stage?.querySelectorAll<HTMLElement>("[data-row]") ?? [])]
              .find(({ dataset }) => dataset["row"] === damage.key)
              ?.focus({ preventScroll: true });
          }}
          type="button"
        >
          Repair
        </button>
        {!isBrief && (isAll || more > 0 || total > noticed.length + inCode.length) && (
          <button
            aria-expanded={isAll}
            className="dp-button"
            onClick={() => setIsAll(!isAll)}
            type="button"
          >
            {isAll ? "Show fewer" : `Show all ${total + possible.length}`}
          </button>
        )}
      </footer>
    </section>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <h4>{title}</h4>
      {children}
    </section>
  );
}

/** Pointing at it, or going there with the keyboard, lights up its shapes. */
function Line({
  shapes,
  color,
  isFlow = false,
  isShort = false,
  onPoint,
  children,
}: {
  shapes: readonly string[];
  color?: string | undefined;
  isFlow?: boolean;
  /** Only a name: several stand in one line. */
  isShort?: boolean;
  onPoint: (shapes: readonly string[] | undefined) => void;
  children: ReactNode;
}) {
  const point = (isOn: boolean) => onPoint(isOn && shapes.length > 0 ? shapes : undefined);
  // A finger touches it: then it has the focus.
  const byMouse = (isOn: boolean) => (event: PointerEvent) => {
    if (event.pointerType !== "touch") point(isOn);
  };
  return (
    <li
      className={`dp-damage-line ${isShort ? "is-short" : ""}`}
      onBlur={() => point(false)}
      onFocus={() => point(true)}
      onPointerEnter={byMouse(true)}
      onPointerLeave={byMouse(false)}
      style={{ "--own": color ?? "#6b6b78" } as CSSProperties}
      {...(isFlow ? {} : { tabIndex: 0 })}
    >
      {isFlow ? <Icon className="size-3.5" name="play" /> : <i data-is={color ? "on" : "off"} />}
      <span>{children}</span>
    </li>
  );
}
