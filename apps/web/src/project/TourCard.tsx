import { useEffect, useRef } from "react";
import { displayText } from "../analysis-text";
import { ByAi } from "./ByAi";
import { Icon } from "./icons";
import type { OverviewState } from "./use-overview";
import { Wrong } from "./Wrong";
import { stopTexts } from "./reports";

/** What the tour says at a stop. The map shows it at the same time. */
export function TourCard({ state }: { state: OverviewState }) {
  const { stop, tour, tourAt = 0 } = state;
  const next = useRef<HTMLButtonElement>(null);
  const { goToStop, endTour } = state;
  const last = tour.stops.length - 1;

  // The arrow keys belong to the tour, wherever the focus is.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if ((event.target as HTMLElement | null)?.closest?.("textarea, input")) return;
      if (event.key === "ArrowRight") goToStop(Math.min(last, tourAt + 1));
      else if (event.key === "ArrowLeft") goToStop(Math.max(0, tourAt - 1));
      else if (event.key === "Escape") endTour();
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [endTour, goToStop, last, tourAt]);

  useEffect(() => next.current?.focus({ preventScroll: true }), []);

  if (!stop) return null;
  const isLast = tourAt === last;
  return (
    <section aria-label="Tour" className="dp-tour">
      <div aria-live="polite" className="dp-tour-text" key={tourAt}>
        <p className="text-muted">
          Stop {tourAt + 1} of {tour.stops.length} · {displayText(stop.kind)}
        </p>
        <h2>
          {displayText(stop.name)}
          {!stop.item && <span className="dp-path"> {displayText(stop.path)}</span>}
        </h2>
        <div className="dp-purpose">
          <p>{displayText(stop.text)}</p>
          {stop.isByAi ? <ByAi /> : stop.isNamedByAi && <ByAi what="The name was" />}
          <Wrong data={state.data} of={(all) => stopTexts(all, stop)} />
        </div>
        <p>
          <strong>Why now:</strong> {displayText(stop.why)}
        </p>
        {isLast && tour.next && (
          <p className="dp-tour-next">
            <span>{displayText(tour.next.text)}</span>
            <button
              className="dp-button dp-strong"
              onClick={() => tour.next && state.select(tour.next.item)}
              type="button"
            >
              Show me
            </button>
          </p>
        )}
      </div>
      <div className="dp-tour-buttons">
        <button
          className="dp-button"
          disabled={tourAt === 0}
          onClick={() => goToStop(tourAt - 1)}
          type="button"
        >
          <Icon name="back" />
          Back
        </button>
        <button
          className="dp-button dp-strong"
          disabled={isLast}
          onClick={() => goToStop(tourAt + 1)}
          ref={next}
          type="button"
        >
          Next
          <Icon className="rotate-180" name="back" />
        </button>
        <button className="dp-button" onClick={endTour} type="button">
          Close
        </button>
      </div>
    </section>
  );
}
