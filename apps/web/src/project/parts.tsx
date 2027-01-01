import { type ReactNode, useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { count, displayText } from "../analysis-text";
import { TextProgress } from "./AboutProject";
import { Glide } from "./Glide";
import type { ProjectMap } from "./model";
import { COLORS, type LandColor, type OwnColor, itemWho, landWho, tint } from "./personal";
import type { SaveTrouble } from "./saving";
import type { OverviewState } from "./use-overview";
import type { TextState } from "./use-texts";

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
  start,
  label,
  onChoose,
}: {
  value: LandColor;
  /** What it has when nobody has chosen. */
  start: LandColor;
  label: string;
  /** Null: back to that. */
  onChoose: (color: OwnColor | null) => void;
}) {
  return (
    <div aria-label={label} className="flex items-center gap-1" role="group">
      {start === "cyan" && (
        <button
          aria-label="cyan"
          aria-pressed={value === "cyan"}
          className="dp-swatch"
          onClick={() => onChoose(null)}
          style={tint("cyan")}
          title="cyan"
          type="button"
        />
      )}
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
export function Note({
  value,
  draft,
  onChange,
  onEdit,
  add = "Add a note",
  label = "Note",
  max = MAX_NOTE,
}: {
  value: string;
  /** What could not be saved: it stands in the field when somebody writes again. */
  draft?: string | undefined;
  onChange: (note: string) => void;
  /** Somebody begins to write. */
  onEdit?: (() => void) | undefined;
  add?: string;
  label?: string;
  max?: number;
}) {
  const [isEditing, setIsEditing] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const isByKey = useRef(false);
  const onLeave = useEffectEvent(() => {
    const text = field.current?.value.trim();
    if (text !== undefined && text !== value) flushSync(() => onChange(text));
  });

  // Whoever closes the tab while typing has never left the field. This comes before the saving,
  // which listens to the same events, but not on their way down.
  useEffect(() => {
    if (!isEditing) return;
    const onHidden = () => {
      if (document.visibilityState === "hidden") onLeave();
    };
    const onHide = () => onLeave();
    window.addEventListener("pagehide", onHide, true);
    window.addEventListener("visibilitychange", onHidden, true);
    return () => {
      window.removeEventListener("pagehide", onHide, true);
      window.removeEventListener("visibilitychange", onHidden, true);
    };
  }, [isEditing]);

  // Enter and Escape close the field: the keyboard goes on where it was before.
  useEffect(() => {
    if (!isEditing && isByKey.current) button.current?.focus();
    isByKey.current = false;
  }, [isEditing]);

  const edit = () => {
    onEdit?.();
    setIsEditing(true);
  };
  if (!isEditing) {
    return value === "" ? (
      <button className="dp-small" onClick={edit} ref={button} type="button">
        {add}
      </button>
    ) : (
      <button className="dp-note" onClick={edit} ref={button} title="Change the note" type="button">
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
      aria-label={label}
      autoFocus
      className="dp-field"
      defaultValue={draft ?? value}
      maxLength={max}
      onBlur={keep}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          isByKey.current = true;
          setIsEditing(false);
        } else if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          isByKey.current = true;
          keep();
        }
      }}
      placeholder="Your note. Enter keeps it."
      ref={field}
      rows={3}
    />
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

const KEY = typeof navigator !== "undefined" && /Mac|iP/.test(navigator.platform) ? "⌘" : "Ctrl";

/** Both are meant for the keyboard. Here somebody finds out how, or uses them without one. */
function UndoRedo({ state: { undos, redos, undo, redo } }: { state: OverviewState }) {
  return (
    <>
      <button
        aria-keyshortcuts="Control+Z Meta+Z"
        className="dp-button"
        disabled={undos === 0}
        onClick={undo}
        type="button"
      >
        Undo
        <Keys all={[KEY, "Z"]} />
      </button>
      <button
        aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z Control+Y"
        className="dp-button"
        disabled={redos === 0}
        onClick={redo}
        type="button"
      >
        Redo
        <Keys all={[KEY, "Shift", "Z"]} />
      </button>
    </>
  );
}

const Keys = ({ all }: { all: readonly string[] }) => (
  <span aria-hidden="true" className="dp-keys">
    {all.map((one) => (
      <kbd key={one}>{one}</kbd>
    ))}
  </span>
);

/** What is needed less often: it is behind the three dots. */
export function Toolbar({
  state,
  isOverview,
  more,
  onInventory,
  close,
  texts,
}: {
  state: OverviewState;
  texts?: TextState;
  isOverview: boolean;
  /** The ways to other pages. */
  more?: ReactNode;
  onInventory: () => void;
  close: () => void;
}) {
  const { map } = state;
  return (
    <div aria-label="Tools" className="dp-toolbar" role="group">
      {/* The example does not have them. */}
      {!state.source.example && (
        <button
          className="dp-button"
          onClick={() => {
            close();
            onInventory();
          }}
          type="button"
        >
          Other files <span className="dp-count">{map.tests.length + map.others.length}</span>
        </button>
      )}
      {isOverview && <MapTools close={close} state={state} />}
      {texts?.stop && <StopTexts close={close} stop={texts.stop} />}
      {more}
    </div>
  );
}

/** The texts of the AI are extra: somebody may not want them. */
function StopTexts({
  stop,
  close: closeMenu,
}: {
  stop: () => Promise<boolean>;
  close: () => void;
}) {
  const [is, setIs] = useState<"asked" | "busy" | "failed">("asked");
  return (
    <Popover label="Stop the AI texts">
      {(close) => (
        <div className="dp-ask">
          <p>
            Write no more texts for this project? Those that are there stay. The rest is only
            written after a new analysis.
          </p>
          {is === "failed" && (
            <p role="alert">That did not work. The texts are still being written.</p>
          )}
          <div className="flex gap-2">
            <button
              className="dp-button dp-strong"
              disabled={is === "busy"}
              onClick={({ currentTarget }) => {
                const dots = currentTarget.closest("nav")?.querySelector<HTMLElement>(".dp-dots");
                setIs("busy");
                void stop().then((isDone) => {
                  setIs(isDone ? "asked" : "failed");
                  if (!isDone) return;
                  // This button goes away: the keyboard goes on from the menu.
                  dots?.focus();
                  close();
                  closeMenu();
                });
              }}
              type="button"
            >
              {is === "failed" ? "Try again" : "Stop writing"}
            </button>
            <button className="dp-button" onClick={close} type="button">
              Go on
            </button>
          </div>
        </div>
      )}
    </Popover>
  );
}

/** What can be done with the whole map. */
function MapTools({ state, close: closeMenu }: { state: OverviewState; close: () => void }) {
  const { hiddenCount, map } = state;
  const missing = [...state.personal.values()].filter(
    ({ path, hidden }) =>
      hidden && path !== "" && !state.hiddenItems.some((one) => one.personal.path === path),
  );

  return (
    <>
      {state.tour.stops.length > 0 && (
        <button
          aria-pressed={state.stop !== undefined}
          className="dp-button"
          onClick={() => {
            closeMenu();
            if (state.stop) state.endTour();
            else state.goToStop(0);
          }}
          type="button"
        >
          Give me a tour
        </button>
      )}
      {hiddenCount > 0 && (
        <Popover label={`${hiddenCount} hidden`}>
          {() => (
            <ul className="dp-files">
              {state.hiddenLands.map((land) => (
                <li className="flex items-center justify-between gap-3" key={land}>
                  <span>All of {displayText(map.texts[land].name)}</span>
                  <button
                    className="dp-small"
                    onClick={() => state.edit(landWho(land), { hidden: false })}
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
                    <span className="text-muted">{displayText(map.texts[item.land].name)}</span>
                  </span>
                  <button
                    aria-label={`Show ${displayText(item.name)}`}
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
      <UndoRedo state={state} />
      {state.canReset ? (
        <Popover label="Reset">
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
    </>
  );
}

const SAVE_TROUBLE: Record<SaveTrouble, string> = {
  failed: "Your last change could not be saved.",
  gone: "This project was deleted, so your changes cannot be saved.",
  full: "Some of your changes are not saved: there are too many, or a name cannot be stored.",
};

/** One place for everything the page has to say, so that nothing covers the map. */
export function Messages({
  state,
  hint,
  hasCard,
  texts,
}: {
  state: OverviewState;
  texts?: TextState | undefined;
  hint: string;
  /** The card next to the broken shape is there: it says more. */
  hasCard: boolean;
}) {
  const { damage } = state;
  if (damage && !hasCard) {
    return (
      <div className="dp-message dp-message-red" role="status">
        <p className="min-w-0 grow">
          <strong>{displayText(damage.name)}</strong> is broken. What turns red could be affected.
        </p>
        <button className="dp-button dp-strong" onClick={state.heal} type="button">
          Repair
        </button>
      </div>
    );
  }
  return (
    <div className="dp-message">
      {/* On a tour or in a quiz, its card has the word. */}
      <p
        className={`dp-hint ${hint === "" ? "" : "grow"} text-center ${state.guided || damage ? "invisible" : ""}`}
      >
        {displayText(hint)}
      </p>
      {/* Behind the hint, but the keyboard finds it all the time: then it comes to the front. */}
      {texts && !state.guided && (
        <div className={hint === "" ? "contents" : "dp-aside"}>
          <TextProgress texts={texts} />
        </div>
      )}
      {!state.requests?.isLoading && (state.requests?.missing.size ?? 0) > 0 && (
        <p role="status">
          {count(state.requests?.missing.size ?? 0, "request")} could not be loaded, so some lines
          may be missing.{" "}
          <button className="dp-small" onClick={state.requests?.retry} type="button">
            Try again
          </button>
        </p>
      )}
      {state.saveTrouble && (
        <p role="alert">
          {SAVE_TROUBLE[state.saveTrouble]}{" "}
          {state.saveTrouble === "failed" && (
            <button className="dp-small" onClick={state.saveAgain} type="button">
              Try again
            </button>
          )}
        </p>
      )}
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
