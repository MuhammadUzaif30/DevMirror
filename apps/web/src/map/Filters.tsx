import type { Confidence } from "@devmirror/shared";
import { CONFIDENCE_ORDER, type Filter, KINDS, isEverything } from "./model";
import { CONFIDENCE_WORDS, DASHES } from "./words";

function toggled<T>(set: ReadonlySet<T>, value: T): ReadonlySet<T> {
  const next = new Set(set);
  if (!next.delete(value)) next.add(value);
  return next;
}

function LineSample({ confidence }: { confidence: Confidence }) {
  return (
    <svg aria-hidden="true" className="h-3 w-7 shrink-0" viewBox="0 0 28 12">
      <line
        stroke="currentColor"
        strokeDasharray={DASHES[confidence]}
        strokeLinecap="round"
        strokeWidth="1.8"
        x1="1"
        x2={confidence === "uncertain" ? 18 : 27}
        y1="6"
        y2="6"
      />
      {confidence === "uncertain" && (
        <text fill="currentColor" fontSize="12" fontWeight="700" x="21" y="10.5">
          ?
        </text>
      )}
    </svg>
  );
}

const entry =
  "inline-flex cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-muted hover:text-ink not-has-checked:line-through not-has-checked:opacity-75 has-focus-visible:ring-2 has-focus-visible:ring-accent";

/** Whether an entry of the key is on: small, and still a real checkbox. */
const box =
  "size-3 shrink-0 appearance-none rounded-[3px] border border-line-strong outline-none checked:border-accent checked:bg-accent";

/** The key of the map, in which each sort of line can be turned off. */
export function Filters({
  filter,
  hasMarks,
  onFilter,
  onReset,
}: {
  filter: Filter;
  /** The key of the files as well. */
  hasMarks: boolean;
  onFilter: (filter: Filter) => void;
  onReset: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
      <fieldset className="flex flex-wrap items-center">
        <legend className="sr-only">How sure a relationship is</legend>
        {CONFIDENCE_ORDER.map((confidence) => (
          <label className={entry} key={confidence}>
            <input
              checked={filter.confidences.has(confidence)}
              className={box}
              onChange={() =>
                onFilter({ ...filter, confidences: toggled(filter.confidences, confidence) })
              }
              type="checkbox"
            />
            <LineSample confidence={confidence} />
            <span className="first-letter:uppercase">{CONFIDENCE_WORDS[confidence]}</span>
          </label>
        ))}
      </fieldset>
      <fieldset className="flex flex-wrap items-center border-line sm:border-l sm:pl-2">
        <legend className="sr-only">Kinds of relationships</legend>
        {KINDS.map(({ kind, label }) => (
          <label className={entry} key={kind}>
            <input
              checked={filter.kinds.has(kind)}
              className={box}
              onChange={() => onFilter({ ...filter, kinds: toggled(filter.kinds, kind) })}
              type="checkbox"
            />
            {label}
          </label>
        ))}
      </fieldset>
      {hasMarks && (
        <p className="hidden items-center gap-4 border-l border-line pl-4 text-muted min-[1320px]:flex">
          <span className="flex items-center gap-1.5">
            <span aria-hidden="true" className="size-2 rounded-full bg-muted" />
            Code
          </span>
          <span className="flex items-center gap-1.5">
            <span aria-hidden="true" className="size-2 rounded-full border border-muted" />
            Other file
          </span>
          <span className="flex items-center gap-1.5">
            <span aria-hidden="true" className="flex items-center gap-0.5">
              <span className="size-1 rounded-full bg-muted" />
              <span className="size-2 rounded-full bg-muted" />
              <span className="size-3 rounded-full bg-muted" />
            </span>
            Bigger means more connected
          </span>
        </p>
      )}
      {!isEverything(filter) && (
        <button
          className="rounded-md px-2 py-1 font-medium text-accent underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-accent"
          onClick={onReset}
          type="button"
        >
          Show all
        </button>
      )}
    </div>
  );
}
