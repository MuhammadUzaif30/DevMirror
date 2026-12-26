import type { Confidence } from "@devmirror/shared";
import { CONFIDENCE_ORDER, EVERYTHING, type Filter, KINDS, isEverything } from "./model";
import { CONFIDENCE_WORDS, DASHES } from "./words";

function toggled<T>(set: ReadonlySet<T>, value: T): ReadonlySet<T> {
  const next = new Set(set);
  if (!next.delete(value)) next.add(value);
  return next;
}

function LineSample({ confidence }: { confidence: Confidence }) {
  return (
    <svg aria-hidden="true" className="h-3 w-8 shrink-0" viewBox="0 0 32 12">
      <line
        stroke="currentColor"
        strokeDasharray={DASHES[confidence]}
        strokeLinecap="round"
        strokeWidth="2"
        x1="1"
        x2={confidence === "uncertain" ? 20 : 31}
        y1="6"
        y2="6"
      />
      {confidence === "uncertain" && (
        <text fill="currentColor" fontSize="12" fontWeight="700" x="24" y="10.5">
          ?
        </text>
      )}
    </svg>
  );
}

const chip =
  "inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-line bg-surface px-2 py-1 has-checked:border-line-strong not-has-checked:text-muted not-has-checked:line-through has-focus-visible:ring-2 has-focus-visible:ring-accent";

/** Which relationships are shown; also the legend of the lines. */
export function Filters({
  filter,
  onFilter,
}: {
  filter: Filter;
  onFilter: (filter: Filter) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
      <fieldset className="flex flex-wrap items-center gap-1.5">
        <legend className="sr-only">Kinds of relationships</legend>
        {KINDS.map(({ kind, label }) => (
          <label className={chip} key={kind}>
            <input
              checked={filter.kinds.has(kind)}
              className="accent-accent outline-none"
              onChange={() => onFilter({ ...filter, kinds: toggled(filter.kinds, kind) })}
              type="checkbox"
            />
            {label}
          </label>
        ))}
      </fieldset>
      <fieldset className="flex flex-wrap items-center gap-1.5">
        <legend className="sr-only">How sure a relationship is</legend>
        {CONFIDENCE_ORDER.map((confidence) => (
          <label className={chip} key={confidence}>
            <input
              checked={filter.confidences.has(confidence)}
              className="accent-accent outline-none"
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
      {!isEverything(filter) && (
        <button
          className="rounded-lg px-2 py-1 font-medium text-accent underline underline-offset-4"
          onClick={() => onFilter(EVERYTHING)}
          type="button"
        >
          Show all
        </button>
      )}
    </div>
  );
}
