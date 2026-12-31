import type { ReactNode } from "react";
import { displayText } from "../analysis-text";
import { leave } from "./leave";
import { wayOf } from "./way";
import type { OverviewState } from "./use-overview";

/** The same dots and lines as on the map, small. */
const Mark = ({ children }: { children: ReactNode }) => (
  <svg aria-hidden="true" className="dp-guide-mark" viewBox="0 0 34 20">
    {children}
  </svg>
);

const ON_MAP = [
  {
    mark: <circle cx="17" cy="10" r="5" />,
    name: "A dot",
    text: "is a part of this app: a page, a route, a file or saved data.",
  },
  {
    mark: (
      <>
        <path d="M5 14C14 14 18 6 29 6" />
        <circle cx="5" cy="14" r="3" />
        <circle cx="29" cy="6" r="3" />
      </>
    ),
    name: "A line",
    text: "joins two parts that a traced request goes through.",
  },
  {
    mark: (
      <>
        <circle cx="8" cy="10" r="3" />
        <circle cx="23" cy="10" r="8" />
      </>
    ),
    name: "A larger dot",
    text: "takes part in more requests.",
  },
  {
    mark: <circle cx="17" cy="10" opacity="0.34" r="5" />,
    name: "A dim dot",
    text: "is in no request that was found.",
  },
] as const;

/** On a small screen there are lists instead of a picture. */
const IN_LIST = [
  { name: "Each group", text: "is one kind of part: pages, routes, checks and so on." },
  {
    name: "Open a part",
    text: "to see what it works together with, as far as requests could be traced.",
  },
] as const;

/**
 * How to read the Overview. It is there at the first visit, and whenever somebody asks for
 * help. It has a place of its own next to the map: nothing is covered, and nothing has to be
 * answered before one can go on.
 */
export function Guide({ state, isList = false }: { state: OverviewState; isList?: boolean }) {
  if (!state.isGuideOpen || state.guided) return null;
  const way = wayOf(state.visible);
  return (
    <section aria-label="How to read this" className="dp-guide">
      <div className="grid gap-2">
        <p className="dp-guide-way">
          {way === ""
            ? "No request to a server was found in these pages, so there are no lines between them."
            : `A request runs ${isList ? "from top to bottom" : "from left to right"}: ${displayText(way)}`}
        </p>
        <ul>
          {(isList ? IN_LIST : ON_MAP).map((one) => (
            <li key={one.name}>
              {"mark" in one && <Mark>{one.mark}</Mark>}
              <p>
                <strong>{one.name}</strong> {one.text}
              </p>
            </li>
          ))}
        </ul>
      </div>
      <div className="dp-guide-end">
        <p>Read from the code. Nothing was run.</p>
        {state.tour.stops.length > 0 && (
          <button
            className="dp-button"
            onClick={() => {
              state.closeGuide();
              state.goToStop(0);
            }}
            type="button"
          >
            Take the tour
          </button>
        )}
        <button
          className="dp-button dp-strong"
          onClick={({ currentTarget }) => {
            leave(currentTarget.closest(".dp-guide"));
            state.closeGuide();
          }}
          type="button"
        >
          Got it
        </button>
      </div>
    </section>
  );
}
