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

const entry = "dm-choice";

/** Whether an entry of the key is on: small, and still a real checkbox. */
const box = "dm-choice-box";

/** The key of the map, in which each sort of line can be turned off. */
export function Filters({
  filter,
  onFilter,
  onReset,
}: {
  filter: Filter;
  onFilter: (filter: Filter) => void;
  onReset: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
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
      <fieldset className="flex flex-wrap items-center border-line sm:border-l sm:pl-3">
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
      {!isEverything(filter) && (
        <button className="dp-button" onClick={onReset} type="button">
          Show all
        </button>
      )}
    </div>
  );
}
