import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { count, displayText } from "../analysis-text";
import type { FileRole } from "./flows";
import { Icon } from "./icons";
import { type Item, LANDS, LAND_TEXT, focusOn } from "./model";
import {
  COLORS,
  type Change,
  type OwnColor,
  itemColor,
  itemWho,
  personalOf,
  tint,
} from "./personal";
import type { OverviewState } from "./use-overview";
import { lockWords } from "./words";

/** A button with a list under it. It closes with Escape and with a click next to it. */
export function Popover({
  label,
  className = "",
  children,
}: {
  label: ReactNode;
  className?: string;
  children: (close: () => void) => ReactNode;
}) {
  const [isOpen, setIsOpen] = useState(false);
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

/** What is known about one shape, and what can be done with it. */
export function ItemDetails({
  state,
  item,
  showLinks,
}: {
  state: OverviewState;
  item: Item;
  /** On the map, the lines say it: then only a screen reader reads the names. */
  showLinks: boolean;
}) {
  const { damage, edit, personal, visible } = state;
  const who = itemWho(item);
  const own = personalOf(personal, who);
  const save = (what: Change) => edit(who, what);
  const isBroken = damage?.key === item.key;
  const near = [...focusOn(visible, item.key).items.keys()].flatMap((key) =>
    key === item.key ? [] : (visible.items.get(key) ?? []),
  );

  return (
    <div className="dp-details">
      {item.sentence !== "" && <p>{displayText(item.sentence)}</p>}
      {item.lock && (
        <p className="flex gap-1.5">
          {item.lock.login !== "not_required" && <Icon className="mt-0.5 size-3.5" name="lock" />}
          <span>
            {item.lock.role !== null && <>Only for {displayText(item.lock.role)}. </>}
            {displayText(item.lock.sentence)}
          </span>
        </p>
      )}
      {item.addresses.length > 1 && (
        <ul className="dp-addresses">
          {item.addresses.map(({ path, lock }, i) => (
            <li key={`${i} ${path}`}>
              <code>{displayText(path)}</code>
              {lockWords(lock) !== null && <span> {lockWords(lock)}</span>}
            </li>
          ))}
        </ul>
      )}
      {item.path !== "" && (
        <p className="dp-path">
          {displayText(item.path)}
          {item.place && `:${item.place.startLine}`}
        </p>
      )}
      {item.looseEnds.map(({ id, sentence, reason }) => (
        <p className="dp-loose" key={id}>
          <strong>Possible loose end.</strong> {displayText(sentence)}{" "}
          <span className="opacity-75">{displayText(reason)}</span>
        </p>
      ))}
      <Note onChange={(note) => save({ note })} value={own?.note ?? ""} />

      <div className={showLinks ? "" : "dp-spoken"}>
        {near.length > 0 && (
          <>
            <p>Works together with:</p>
            <ul className="dp-links">
              {LANDS.map((land) => {
                const names = near.filter((one) => one.land === land);
                return (
                  names.length > 0 && (
                    <li key={land}>
                      <span className="text-muted">{LAND_TEXT[land].name}: </span>
                      {names.map(({ name }) => displayText(name)).join(", ")}
                    </li>
                  )
                );
              })}
            </ul>
          </>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          className="dp-break"
          onClick={() => (isBroken ? state.heal() : void state.breakIt(item, null))}
          type="button"
        >
          <Icon className="size-3.5" name="crack" />
          {isBroken ? "Put it back" : "Break this"}
        </button>
        <button className="dp-small" onClick={() => save({ hidden: true })} type="button">
          Hide
        </button>
        <Swatches
          label={`Color of ${item.name}`}
          onChoose={(color) => save({ color })}
          value={itemColor(personal, item)}
        />
      </div>
      {item.functions.size > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-muted">Break only</span>
          {[...item.functions.keys()].map((name) => (
            <button
              aria-pressed={isBroken && damage.symbol === name}
              className="dp-chip"
              key={name}
              onClick={() => void state.breakIt(item, name)}
              type="button"
            >
              {displayText(name)}
            </button>
          ))}
        </div>
      )}
      {state.breakFailed && <p role="alert">This could not be checked. Try again.</p>}
    </div>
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

/** Everything above the map, in one line. */
export function Toolbar({ state }: { state: OverviewState }) {
  const { data, map, visible, hiddenCount } = state;
  const starts = data.startHere?.files ?? [];
  const find = ({ path, role }: { path: string; role: string }) =>
    [...visible.items.values()].find((item) => item.path === path && item.personal.role === role);
  const missing = [...state.personal.values()].filter(
    ({ path, hidden }) =>
      hidden && path !== "" && !state.hiddenItems.some((one) => one.personal.path === path),
  );

  return (
    <div className="dp-toolbar">
      {map.sites.length > 1 && (
        <div aria-label="Website" className="dp-switch" role="group">
          {map.sites.map(({ id, name }) => (
            <button
              aria-pressed={id === map.site}
              key={id}
              onClick={() => state.chooseSite(id)}
              type="button"
            >
              {displayText(name)}
            </button>
          ))}
        </div>
      )}
      {starts.length > 0 && (
        <Popover className="dp-strong" label="Start here">
          {(close) => (
            <ol className="dp-files">
              {starts.map(({ order, path, reason, role }) => {
                const item = find({ path, role });
                const text = (
                  <>
                    <span className="dp-path">
                      {order}. {displayText(path)}
                    </span>
                    <span className="block text-muted">{displayText(reason)}</span>
                  </>
                );
                return (
                  <li key={path}>
                    {item ? (
                      <button
                        className="dp-file"
                        onClick={() => {
                          close();
                          state.select(item);
                        }}
                        type="button"
                      >
                        {text}
                        <span className="text-ink underline underline-offset-3">Show it</span>
                      </button>
                    ) : (
                      text
                    )}
                  </li>
                );
              })}
            </ol>
          )}
        </Popover>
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
      <button
        aria-label="Undo"
        className="dp-button dp-icon"
        disabled={!state.canUndo}
        onClick={state.undo}
        title="Undo (Ctrl+Z)"
        type="button"
      >
        <Icon name="undo" />
      </button>
      <button
        aria-label="Redo"
        className="dp-button dp-icon"
        disabled={!state.canRedo}
        onClick={state.redo}
        title="Redo (Ctrl+Shift+Z)"
        type="button"
      >
        <Icon name="redo" />
      </button>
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
    </div>
  );
}

/** One place for everything the page has to say, so that nothing covers the map. */
export function Messages({ state, hint }: { state: OverviewState; hint: string }) {
  const { damage } = state;
  if (damage) {
    const hidden = [...damage.items.keys()].filter((key) => !state.visible.items.has(key)).length;
    const isDamaged = damage.items.size > 0 || damage.files.length > 0;
    return (
      <div className="dp-message dp-message-red" role="status">
        <div className="min-w-0 grow">
          <p className="text-[0.95rem] font-semibold text-[#ff7a82]">
            {displayText(damage.sentence)}.
          </p>
          <p className="dp-basis">
            {isDamaged && "No connection to the rest was found. "}
            {damage.elsewhere.length > 0 &&
              `Pages of ${damage.elsewhere.map(displayText).join(" and ")} could break, too. `}
            {damage.files.length > 0 &&
              `Not on this map: ${damage.files.map(({ path }) => displayText(path)).join(", ")}. `}
            {hidden > 0 && `${count(hidden, "of them")} you have hidden. `}
            {displayText(damage.basis)}
          </p>
        </div>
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
