import type { CSSProperties } from "react";
import { displayText } from "../analysis-text";
import { usualEnding } from "./flow-choices";
import { colorOf } from "./flow-look";
import { type Entry, isPossible } from "./flow-start";
import { areaMeaning } from "./flow-text";
import { StepIcon } from "./FlowParts";
import { type Place, simple } from "./journey";

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** One stop in words that everybody reads, and what is known about it. */
function wordsOf(place: Place, { flow, page }: Entry): [name: string, detail: string] {
  const { box, kind } = place;
  const steps = box?.steps ?? [];
  switch (kind) {
    case "page":
      return ["The page", page];
    case "request":
      return ["The request", "goes to the server"];
    case "checks":
      return [
        "Checks",
        plural(steps.filter((step) => step.kind === "check").length || steps.length, "check"),
      ];
    case "work":
      return ["Server work", plural(steps.length, "step")];
    case "database":
      return ["Database", areaMeaning("database", flow).toLowerCase()];
    case "answer":
      return ["The answer", "goes back to the page"];
    case "screen":
      return ["Back on the page", "the user sees what came out"];
    case "gap":
      return place.area === null
        ? ["Not known", "the code does not tell more"]
        : [place.name, "what happens there is not known"];
    default:
      return ["Not known", "the code does not tell more"];
  }
}

/** The way of a request as a small, still picture: what "Watch it happen" will show. */
export function FlowSketch({ entry }: { entry: Entry }) {
  const { flow, start } = entry;
  const [target, ...others] = flow.targets;
  // Which one it is has to be chosen first, so there is not one way yet.
  if (!target || others.length > 0 || isPossible(flow)) return null;
  const { places, visits } = simple({ flow, start, target, ending: usualEnding(target) });
  return (
    <ol aria-label="The way it takes" className="df-sketch">
      {visits.map(({ key, place: at }) => {
        const place = places.get(at);
        if (!place) return null;
        const [name, detail] = wordsOf(place, entry);
        return (
          <li key={key} style={{ "--own": colorOf(place) } as CSSProperties}>
            <span className="df-sketch-dot">
              <StepIcon kind={place.kind} />
            </span>
            <span>
              {displayText(name)}
              <small>{displayText(detail)}</small>
            </span>
          </li>
        );
      })}
    </ol>
  );
}
