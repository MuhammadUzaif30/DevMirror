import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { count, displayText } from "../analysis-text";
import type { FileRole } from "./flows";
import { Glide } from "./Glide";
import { Icon } from "./icons";
import { LAND_TEXT, type ProjectMap } from "./model";
import { move } from "./motion";
import { COLORS, type OwnColor, itemWho, tint } from "./personal";
import type { OverviewState } from "./use-overview";

/** A button with a list under it. It closes with Escape and with a click next to it. */
export function Popover({
  label,
  className = "",
  isFirst = false,
  children,
}: {
  label: ReactNode;
  className?: string;
  /** Open from the start: it has to be answered. */
  isFirst?: boolean;
  children: (close: () => void) => ReactNode;
}) {
  const [isOpen, setIsOpen] = useState(isFirst);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();

  useEffect(() => {
    if (!isOpen) return;
    const onDown = ({ target }: Event) => {
      if (!root.current?.contains(target as Node)) setIsOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    const own = button.current;
    return () => {
      document.removeEventListener("pointerdown", onDown);
      // What had the focus is gone: the keyboard goes on from the button.
      if (document.activeElement === document.body) own?.focus();
    };
  }, [isOpen]);

  const close = () => setIsOpen(false);

  return (
    <div
      className="relative"
      onKeyDown={(event) => {
        if (event.key === "Escape" && isOpen) {
          event.stopPropagation();
          close();
        }
      }}
      ref={root}
    >
      <button
        aria-controls={isOpen ? id : undefined}
        aria-expanded={isOpen}
        className={`dp-button ${className}`}
        onClick={() => setIsOpen(!isOpen)}
        ref={button}
        type="button"
      >
        {label}
      </button>
      {isOpen && (
        <div className="dp-popover" id={id}>
          {children(close)}
        </div>
      )}
    </div>
  );
}

export function Swatches({
  value,
  label,
  onChoose,
}: {
  value: OwnColor;
  label: string;
  onChoose: (color: OwnColor) => void;
}) {
  return (
    <div aria-label={label} className="flex items-center gap-1" role="group">
      {COLORS.map((color) => (
        <button
          aria-label={color}
          aria-pressed={value === color}
          className="dp-swatch"
          key={color}
          onClick={() => onChoose(color)}
          style={tint(color)}
          title={color}
          type="button"
        />
      ))}
    </div>
  );
}

const MAX_NOTE = 500;

/** Plain text. It is kept when the field is left. */
export function Note({ value, onChange }: { value: string; onChange: (note: string) => void }) {
  const [isEditing, setIsEditing] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);

  if (!isEditing) {
    return value === "" ? (
      <button className="dp-small" onClick={() => setIsEditing(true)} type="button">
        Add a note
      </button>
    ) : (
      <button
        className="dp-note"
        onClick={() => setIsEditing(true)}
        title="Change the note"
        type="button"
      >
        {displayText(value)}
      </button>
    );
  }
  const keep = () => {
    const text = (field.current?.value ?? value).trim();
    setIsEditing(false);
    if (text !== value) onChange(text);
  };
  return (
    <textarea
      aria-label="Note"
      autoFocus
      className="dp-field"
      defaultValue={value}
      maxLength={MAX_NOTE}
      onBlur={keep}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          setIsEditing(false);
        } else if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          keep();
        }
      }}
      placeholder="Your note. Enter keeps it."
      ref={field}
      rows={3}
    />
  );
}

/** Files that are only counted on the map. */
export function FileList({ files, empty }: { files: readonly FileRole[]; empty: string }) {
  return files.length === 0 ? (
    <p className="p-2 text-muted">{empty}</p>
  ) : (
    <ul className="dp-files">
      {files.map(({ path, reason }) => (
        <li key={path}>
          <span className="dp-path">{displayText(path)}</span>
          <span className="block text-muted">{displayText(reason)}</span>
        </li>
      ))}
    </ul>
  );
}

/** Which website of the project. It counts for every tab. */
export function SiteSwitch({
  map: { siteNames, sites },
  site,
  onChoose,
}: {
  map: ProjectMap;
  site: string | undefined;
  onChoose: (site: string) => void;
}) {
  if (sites.length < 2) return null;
  return (
    <Glide aria-label="Website" className="dp-switch" role="group">
      {sites.map(({ id, name }) => (
        <button aria-pressed={id === site} key={id} onClick={() => onChoose(id)} type="button">
          {displayText(siteNames.get(id) ?? name)}
        </button>
      ))}
    </Glide>
  );
}

/** They turn when they are used, also with the keyboard. */
function UndoRedo({ state: { undos, redos, undo, redo } }: { state: OverviewState }) {
  const root = useRef<HTMLSpanElement>(null);
  const before = useRef({ undos, redos });

  useEffect(() => {
    const was = before.current;
    before.current = { undos, redos };
    const way =
      undos < was.undos ? "back" : undos > was.undos && redos === was.redos - 1 ? "on" : undefined;
    if (way === undefined) return;
    move(
      root.current?.querySelector(`[data-way="${way}"] svg`),
      [{ transform: "none" }, { transform: `rotate(${way === "back" ? -360 : 360}deg)` }],
      620,
      "cubic-bezier(0.3, 1.35, 0.5, 1)",
    );
  }, [undos, redos]);

  return (
    <span className="contents" ref={root}>
      <button
        aria-label="Undo"
        className="dp-button dp-icon dp-tool"
        data-way="back"
        disabled={undos === 0}
        onClick={undo}
        title="Undo (Ctrl+Z)"
        type="button"
      >
        <Icon name="undo" />
      </button>
      <button
        aria-label="Redo"
        className="dp-button dp-icon dp-tool"
        data-way="on"
        disabled={redos === 0}
        onClick={redo}
        title="Redo (Ctrl+Shift+Z)"
        type="button"
      >
        <Icon name="redo" />
      </button>
    </span>
  );
}

/** Everything above the map, in one line. */
export function Toolbar({ state, isAway = false }: { state: OverviewState; isAway?: boolean }) {
  const { map, hiddenCount } = state;
  const missing = [...state.personal.values()].filter(
    ({ path, hidden }) =>
      hidden && path !== "" && !state.hiddenItems.some((one) => one.personal.path === path),
  );

  return (
    <div
      aria-hidden={isAway || undefined}
      className="dp-toolbar"
      data-away={isAway ? "" : undefined}
      inert={isAway}
    >
      {state.tour.stops.length > 0 && (
        <button
          aria-pressed={state.stop !== undefined}
          className="dp-button dp-strong"
          onClick={() => (state.stop ? state.endTour() : state.goToStop(0))}
          type="button"
        >
          Give me a tour
        </button>
      )}
      <Popover label={<>Tests {map.tests.length}</>}>
        {() => <FileList empty="No tests were found." files={map.tests} />}
      </Popover>
      <Popover label={<>Other files {map.others.length}</>}>
        {() => <FileList empty="There are no other files." files={map.others} />}
      </Popover>
      {hiddenCount > 0 && (
        <Popover className="dp-strong" label={`${hiddenCount} hidden`}>
          {() => (
            <ul className="dp-files">
              {state.hiddenLands.map((land) => (
                <li className="flex items-center justify-between gap-3" key={land}>
                  <span>All of {LAND_TEXT[land].name}</span>
                  <button
                    className="dp-small"
                    onClick={() =>
                      state.edit({ path: "", role: LAND_TEXT[land].role }, { hidden: false })
                    }
                    type="button"
                  >
                    Show
                  </button>
                </li>
              ))}
              {state.hiddenItems.map((item) => (
                <li className="flex items-center justify-between gap-3" key={item.key}>
                  <span className="min-w-0 truncate">
                    {displayText(item.name)}{" "}
                    <span className="text-muted">{LAND_TEXT[item.land].name}</span>
                  </span>
                  <button
                    aria-label={`Show ${item.name}`}
                    className="dp-small"
                    onClick={() => state.edit(itemWho(item), { hidden: false })}
                    type="button"
                  >
                    Show
                  </button>
                </li>
              ))}
              {missing.length > 0 && (
                <li className="text-muted">
                  {count(missing.length, "more file")} you had hidden: not in this version.
                </li>
              )}
            </ul>
          )}
        </Popover>
      )}
      <span className="grow" />
      <UndoRedo state={state} />
      {state.canReset ? (
        <Popover className="dp-tool" label="Reset">
          {(close) => (
            <div className="dp-ask">
              <p>
                Put everything back in its place? This removes your positions, sizes, colors, notes
                and what you have hidden.
              </p>
              <div className="flex gap-2">
                <button
                  className="dp-button dp-strong"
                  onClick={() => {
                    close();
                    state.reset();
                  }}
                  type="button"
                >
                  Reset all
                </button>
                <button className="dp-button" onClick={close} type="button">
                  Keep it
                </button>
              </div>
            </div>
          )}
        </Popover>
      ) : (
        <button className="dp-button" disabled type="button">
          Reset
        </button>
      )}
    </div>
  );
}

/** One place for everything the page has to say, so that nothing covers the map. */
export function Messages({ state, hint }: { state: OverviewState; hint: string }) {
  const { damage } = state;
  if (damage) {
    const hidden = [...damage.items.keys()].filter((key) => !state.visible.items.has(key)).length;
    const broken = state.map.items.get(damage.key);
    const isDamaged = damage.items.size > 0 || damage.files.length > 0;
    return (
      <div className="dp-message dp-message-red" role="status">
        <div className="min-w-0 grow">
          <p className="text-[0.95rem] font-semibold text-[#ff7a82]">
            {displayText(damage.sentence)}.
          </p>
        </div>
        <Popover label="How is this known?">
          {() => (
            <p className="dp-basis">
              {isDamaged && "No connection to the other parts was found. "}
              {damage.elsewhere.length > 0 &&
                `Pages of the ${damage.elsewhere.map(displayText).join(" and the ")} could break, too. `}
              {damage.files.length > 0 &&
                `Not on this map: ${damage.files.map(({ path }) => displayText(path)).join(", ")}. `}
              {hidden > 0 && `${count(hidden, "of them")} you have hidden. `}
              {displayText(damage.basis)}
            </p>
          )}
        </Popover>
        {state.onList && broken?.path && (
          <button
            className="dp-button"
            onClick={() => state.onList?.(broken, damage.symbol)}
            type="button"
          >
            Show the list
          </button>
        )}
        <button className="dp-button dp-strong" onClick={state.heal} type="button">
          Put it back
        </button>
      </div>
    );
  }
  return (
    <div className="dp-message">
      <p className="grow text-center">{displayText(hint)}</p>
      {state.saveFailed && <p role="alert">Your last change could not be saved.</p>}
    </div>
  );
}

/** Once for each analysis. Afterwards, the dots on the shapes say it. */
export function LooseEnds({ state }: { state: OverviewState }) {
  const { data, map } = state;
  const first = data.looseEnds[0];
  if (!state.looseEndsAreNew || !first) return null;
  const where = [...map.items.values()].find(({ looseEnds }) => looseEnds.includes(first));
  return (
    <div className="dp-news" role="status">
      <p className="grow font-semibold text-[#ffb469]">
        {count(data.looseEnds.length, "possible loose end")} found
      </p>
      {where && (
        <button
          className="dp-button dp-strong"
          onClick={() => {
            state.seen();
            state.select(where);
          }}
          type="button"
        >
          Show me
        </button>
      )}
      <button className="dp-button" onClick={state.seen} type="button">
        Close
      </button>
    </div>
  );
}
