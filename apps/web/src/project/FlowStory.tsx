import type { CSSProperties } from "react";
import { displayText } from "../analysis-text";
import { areaWords, placeWords } from "./flow-text";
import { NoteBody, StepIcon, MessageCard } from "./FlowParts";
import { colorOf } from "./flow-look";
import { EndButtons } from "./EndButtons";
import type { FlowState } from "./use-flow";

/** Without room for a stage: the same story, one card after the other. */
export function FlowStory({ state, page }: { state: FlowState; page: string }) {
  const { at, journey, message, note, screen, texts } = state;
  const visit = journey?.visits[at];
  const place = journey?.places.get(visit?.place ?? "");
  if (!journey || !place || !visit || !note) return null;
  const words = placeWords(place, texts, journey.ending, page);
  const area = place.area && areaWords(place.area, state.way?.flow, journey.closed);
  const look = visit.fate === "fail" ? "failed" : "now";
  return (
    <div className="df-story">
      <section
        aria-label={`Step ${at + 1} of ${journey.visits.length}`}
        className="df-story-card"
        data-look={look}
        key={visit.key}
        style={{ "--own": colorOf(place) } as CSSProperties}
      >
        <p className="df-story-where">
          {area ? displayText(area.name) : "On the way"}
          <span>{area ? displayText(area.meaning) : ""}</span>
        </p>
        <button
          className="df-story-step"
          data-kind={place.kind}
          data-look={look}
          data-step={place.key}
          onClick={() => state.open(place.key)}
          type="button"
        >
          <StepIcon kind={place.kind} />
          <span>
            <b>{displayText(words.name)}</b>
            <small>{displayText(place.sometimes ? "only sometimes" : words.detail)}</small>
          </span>
        </button>
        {message && <MessageCard isBroken={visit.fate === "lost"} message={message} />}
        <div className={`df-note is-${note.tone}`}>
          <NoteBody note={note} page={page} screen={screen} state={state} />
          {at === journey.visits.length - 1 && <EndButtons state={state} />}
        </div>
      </section>
    </div>
  );
}
