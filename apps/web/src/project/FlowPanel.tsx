import { type CSSProperties, useEffect, useId, useRef, useState } from "react";
import { displayText } from "../analysis-text";
import { CodeView } from "./CodeView";
import { ByAi } from "./explanation";
import { endingsOf } from "./flow-choices";
import { areaWords, placeWords, shortName, textFor } from "./flow-text";
import { colorOf } from "./flow-look";
import { StepIcon } from "./FlowParts";
import type { CodePlace, FlowStep } from "@devmirror/shared";
import { endWords } from "./explain";
import { Icon } from "./icons";
import type { Place } from "./journey";
import type { ProjectSource } from "./source";
import type { FlowState } from "./use-flow";

/** What the Overview is asked to show. */
export interface Wanted {
  path: string;
  name: string;
  kind: FlowStep["kind"];
}

/** One step from close by. A second tab can join the first: until then, there is no tab bar. */
const TABS = [{ id: "step", name: "This step" }] as const;

export function FlowPanel({
  state,
  source,
  onOverview,
}: {
  state: FlowState;
  source: ProjectSource;
  onOverview: (wanted: Wanted) => void;
}) {
  const { journey, opened, close } = state;
  const root = useRef<HTMLElement>(null);
  const [tab, setTab] = useState<string>(TABS[0].id);
  const title = useId();
  const place = journey?.places.get(opened?.place ?? "");

  useEffect(() => {
    root.current?.focus({ preventScroll: true });
  }, []);

  // A click next to it closes it. Steps and controls keep what they do.
  useEffect(() => {
    const onDown = ({ target }: Event) => {
      const own = target as Element | null;
      if (own?.closest(".df-stage") && !own.closest("[data-step], [data-keep]")) close();
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [close]);

  if (!place) return null;
  return (
    <aside
      aria-labelledby={title}
      className="df-panel"
      data-keep=""
      ref={root}
      style={{ "--own": colorOf(place) } as CSSProperties}
      tabIndex={-1}
    >
      {TABS.length > 1 && (
        <div aria-label="Views" className="df-panel-tabs" role="tablist">
          {TABS.map(({ id, name }) => (
            <button
              aria-selected={id === tab}
              key={id}
              onClick={() => setTab(id)}
              role="tab"
              type="button"
            >
              {name}
            </button>
          ))}
        </div>
      )}
      <button aria-label="Close" className="dp-round df-panel-close" onClick={close} type="button">
        <Icon name="close" />
      </button>
      {opened?.step ? (
        <StepBody
          box={place.box ? place : undefined}
          id={title}
          onOverview={onOverview}
          source={source}
          state={state}
          step={opened.step}
        />
      ) : place.step ? (
        <StepBody
          id={title}
          onOverview={onOverview}
          source={source}
          state={state}
          step={place.step}
        />
      ) : (
        <PlaceBody id={title} place={place} source={source} state={state} />
      )}
    </aside>
  );
}

function StepBody({
  state,
  step,
  box,
  source,
  id,
  onOverview,
}: {
  state: FlowState;
  step: FlowStep;
  /** The group that it was opened from. */
  box?: Place | undefined;
  source: ProjectSource;
  id: string;
  onOverview: (wanted: Wanted) => void;
}) {
  const text = textFor(state.texts, step);
  const { place } = step;
  return (
    <>
      <header>
        {box && (
          <button className="dp-link df-up" onClick={() => state.open(box.key)} type="button">
            ← {placeWords(box, state.texts, null).name}
          </button>
        )}
        <h2 id={id}>{displayText(text?.label ?? step.name)}</h2>
        {text && <code>{displayText(step.name)}</code>}
        <p className="df-panel-text">
          {displayText(text?.text ?? step.sentence)} {text?.writtenBy === "ai" && <ByAi />}
        </p>
        {step.sometimes && <p className="text-muted">This happens only sometimes.</p>}
        {step.gap && <p className="df-gap-text">{displayText(step.gap.sentence)}</p>}
      </header>
      {place ? (
        <CodeView
          commitSha={state.data.overview.commitSha}
          key={place.path + place.startLine}
          place={place}
          source={source}
        />
      ) : (
        <p className="text-muted">The place in the code is not known.</p>
      )}
      <Failing state={state} step={step} />
      {place && (
        <footer>
          <button
            className="dp-button"
            onClick={() => onOverview({ path: place.path, name: step.name, kind: step.kind })}
            type="button"
          >
            Show in Overview
          </button>
        </footer>
      )}
    </>
  );
}

function Failing({ state, step }: { state: FlowState; step: FlowStep }) {
  const { way } = state;
  const { ifItFails } = step;
  if (!way) return null;
  if (way.failing === step.id) {
    return (
      <section aria-label="What if this fails?" className="df-failing is-broken">
        <h3>This step fails now.</h3>
        <p>Watch what the user gets to see.</p>
        <button className="dp-button dp-strong" onClick={state.repair} type="button">
          Repair
        </button>
      </section>
    );
  }
  const all = endingsOf(state.data.flows, way.target);
  const known = (ifItFails?.endingIds ?? []).flatMap(
    (one) => all.find(({ ending }) => ending.id === one) ?? [],
  );
  return (
    <section aria-label="What if this fails?" className="df-failing">
      <h3>What if this fails?</h3>
      {ifItFails === null ? (
        <p>This step does nothing that can fail on its own.</p>
      ) : (
        <>
          <p>
            {known.length > 1
              ? `This can go wrong in ${known.length} ways. Choose one and watch what happens:`
              : displayText(ifItFails.sentence)}
          </p>
          {ifItFails.gap && <p className="df-gap-text">{displayText(ifItFails.gap.sentence)}</p>}
          {known.length > 0 && (
            <ul>
              {known.map(({ ending, label }) => (
                <li key={ending.id}>
                  <button
                    className="dp-break"
                    onClick={() => state.fail(step, ending.id)}
                    type="button"
                  >
                    <Icon className="size-3.5" name="crack" />
                    <span>
                      {displayText(
                        known.length === 1 && ending.messages.length === 0 ? "Let it fail" : label,
                      )}
                      {ending.status !== null && (
                        <small className="df-status"> {ending.status}</small>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

/** Groups, the answer and the screen: they consist of others, or are no step of their own. */
function PlaceBody({
  state,
  place,
  source,
  id,
}: {
  state: FlowState;
  place: Place;
  source: ProjectSource;
  id: string;
}) {
  const ending = state.journey?.ending ?? null;
  const words = placeWords(place, state.texts, ending);
  const steps = place.box?.steps ?? [];
  const codeOf = (): CodePlace | null => {
    switch (place.kind) {
      case "answer":
        return ending?.place ?? null;
      case "handler":
        return ending?.errorHandler ?? null;
      case "screen":
        return ending?.screen.effects[0]?.place ?? null;
      default:
        return null;
    }
  };
  const code = codeOf();
  const sentence =
    place.kind === "answer"
      ? ending?.sentence
      : place.kind === "screen"
        ? ending?.screen.sentence
        : place.kind === "handler"
          ? "This one place catches every error on the server and turns it into an answer."
          : place.kind === "gap"
            ? state.journey?.closed
              ? endWords(state.journey.closed)
              : (state.journey?.gap ?? "")
            : place.kind === "lost"
              ? "The message never reaches the server."
              : place.box?.group.sentence;
  return (
    <>
      <header>
        <h2 id={id}>{words.name}</h2>
        {place.area && (
          <code>{displayText(areaWords(place.area, undefined, state.journey?.closed).name)}</code>
        )}
        <p className="df-panel-text">{displayText(sentence ?? "")}</p>
      </header>
      {steps.length > 0 && (
        <section aria-label="Steps in it" className="df-inside">
          <h3>Its steps, in their order</h3>
          <ol>
            {steps.map((step) => {
              const text = textFor(state.texts, step);
              return (
                <li key={step.id}>
                  <button
                    className="df-option"
                    onClick={() => state.open(place.key, step)}
                    type="button"
                  >
                    <StepIcon kind={step.kind} />
                    <span>
                      {displayText(text?.label ?? shortName(step.name))}
                      {text && <small>{displayText(step.name)}</small>}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </section>
      )}
      {code && <CodeView commitSha={state.data.overview.commitSha} place={code} source={source} />}
    </>
  );
}
