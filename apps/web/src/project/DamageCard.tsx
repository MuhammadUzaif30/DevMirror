import {
  type CSSProperties,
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
import { leave } from "./leave";
import { HEX, landColor } from "./personal";
import type { OverviewState } from "./use-overview";

/** So many are shown before somebody asks for all. */
const FEW = 5;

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
  isBrief: isBriefFirst = false,
  float,
  ref,
}: {
  state: OverviewState;
  damage: Damage;
  /** Something else has the middle: then only the most important. */
  isBrief?: boolean;
  float?: Float;
  ref?: Ref<HTMLElement>;
}) {
  const { data, map, personal } = state;
  const [isAll, setIsAll] = useState(false);
  /** Folded or not by the user. */
  const [folded, setFolded] = useState<boolean>();
  const isBrief = folded ?? isBriefFirst;
  const grab = useRef<{ x: number; y: number } | undefined>(undefined);
  const head = useRef<HTMLHeadingElement>(null);
  const entries = useMemo(
    () => [...startOf(data).values()].flatMap((all) => all.flatMap((group) => group.entries)),
    [data],
  );

  // The card covers the button that was just pressed.
  useEffect(() => {
    if (document.activeElement?.closest(".dp-explain"))
      head.current?.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => float?.keep(), [isAll, isBrief, float]);

  const part = (one: Affected) => (
    <Line
      key={one.id}
      onPoint={state.point}
      shapes={one.shapes}
      {...(one.land ? { color: HEX[landColor(personal, one.land)] } : {})}
    >
      <b>{displayText(one.name)}</b>
      <small>
        {displayText(one.reason)}
        {one.shapes.length === 0 && " Not on this map."}
      </small>
    </Line>
  );
  const flow = (one: AffectedStory) => {
    const own = entries.filter((entry) => entry.flow.id === one.id);
    const here = own.filter(({ site }) => site === map.site);
    const shown = here.length > 0 ? here : own;
    const pages = [...new Set(shown.map(({ page }) => page))];
    const where = [
      ...pages.slice(0, 2),
      ...(pages.length > 2 ? [`${pages.length - 2} more`] : []),
    ].join(", ");
    const other = here.length > 0 ? undefined : map.siteNames.get(shown[0]?.site ?? "");
    const words = (
      <>
        <b>{displayText(shown[0]?.label ?? one.title ?? "A request")}</b>
        <small>
          {where !== "" && `${displayText(where)}${other ? ` (${displayText(other)})` : ""}. `}
          {displayText(one.reason)}
        </small>
      </>
    );
    return (
      <Line isFlow key={one.id} onPoint={state.point} shapes={one.shapes}>
        {state.onFlow && shown.length > 0 ? (
          <button
            onClick={() => {
              state.point(undefined);
              state.onFlow?.(one.id);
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

  const { flows, parts, tests } = damage;
  const total = parts.length + flows.length + (tests?.length ?? 0);
  const few = [...parts.map(part), ...flows.map(flow)].slice(0, FEW);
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
            onClick={() => setFolded(!isBrief)}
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
          {isAll ? (
            <>
              {parts.length > 0 && <Part title="Parts, nearest first">{parts.map(part)}</Part>}
              {flows.length > 0 && <Part title="Flows">{flows.map(flow)}</Part>}
              {tests !== null && (
                <Part title="Tests to run">
                  {tests.length > 0 ? tests.map(part) : <li>No test covers this.</li>}
                </Part>
              )}
            </>
          ) : (
            few.length > 0 && <ul>{few}</ul>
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
        {!isBrief && total > few.length && (
          <button
            aria-expanded={isAll}
            className="dp-button"
            onClick={() => setIsAll(!isAll)}
            type="button"
          >
            {isAll ? "Show fewer" : `Show all ${total}`}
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
      <ul>{children}</ul>
    </section>
  );
}

/** Pointing at it, or going there with the keyboard, lights up its shapes. */
function Line({
  shapes,
  color,
  isFlow = false,
  onPoint,
  children,
}: {
  shapes: readonly string[];
  color?: string;
  isFlow?: boolean;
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
      className="dp-damage-line"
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
