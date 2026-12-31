import { type ReactNode, useEffect, useRef } from "react";
import { displayText } from "../analysis-text";
import { Icon } from "./icons";
import type { Choice, Question } from "./quiz";
import type { OverviewState } from "./use-overview";

/** Starts three to five questions about this project. */
export function QuizButton({ state }: { state: OverviewState }) {
  // The example on the homepage does not have all of its requests step by step.
  if (state.source.example) return null;
  return (
    <button
      aria-pressed={state.quiz !== undefined}
      className="dp-button dp-quiz-start"
      onClick={state.quiz ? state.endQuiz : state.startQuiz}
      type="button"
    >
      Quiz me
    </button>
  );
}

const stopped = (text: string) => (/[.!?]”?$/.test(text) ? text : `${text}.`);
const nameOf = ({ detail, text }: Choice) => (detail === null ? text : `${text}, ${detail}`);

function Choices({
  question: { choices },
  picked,
  onPick,
}: {
  question: Question;
  picked: number | undefined;
  onPick: (at: number) => void;
}) {
  return (
    <ul className="dp-quiz-choices">
      {choices.map((choice, at) => {
        const isRight = picked !== undefined && choice.isRight;
        const isPicked = picked === at;
        return (
          <li key={nameOf(choice)}>
            <button
              // Not `disabled`: whoever is there with the keyboard would lose their place.
              aria-disabled={picked !== undefined}
              className={isRight ? "is-right" : picked === undefined ? "" : "is-aside"}
              onClick={() => onPick(at)}
              type="button"
            >
              <span className="min-w-0">
                <span className="dp-quiz-name">{displayText(choice.text)}</span>
                {choice.detail !== null && (
                  <span className="dp-quiz-detail">{displayText(choice.detail)}</span>
                )}
              </span>
              {(isRight || isPicked) && (
                <span className="dp-quiz-mark">
                  {isRight ? (isPicked ? "Your answer, right" : "This is it") : "Your answer"}
                </span>
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** One question at a time, below the map. After the answer, the map shows why. */
export function QuizCard({ state }: { state: OverviewState }) {
  const { answer, makeQuiz, nextQuestion, question, quiz, requests, startQuiz } = state;
  const card = useRef<HTMLElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const isLoading = requests?.isLoading === true;
  const isShown = quiz !== undefined && !state.isQuizAside;
  const at = quiz?.at ?? 0;
  const picked = quiz?.picked[at];
  const wasLoading = useRef(false);

  // Asked for before all requests were there: it starts when they are.
  useEffect(() => {
    if (quiz && wasLoading.current && !isLoading) makeQuiz();
    wasLoading.current = quiz !== undefined && isLoading;
  }, [isLoading, makeQuiz, quiz]);

  // Each question is read from its start.
  useEffect(() => {
    if (isShown) card.current?.focus({ preventScroll: true });
  }, [question, isShown]);
  useEffect(() => {
    if (isShown && picked !== undefined) next.current?.focus({ preventScroll: true });
  }, [isShown, picked]);

  /** Whoever uses the keyboard goes on where they started. */
  const endQuiz = () => {
    state.endQuiz();
    document.querySelector<HTMLElement>(".dp-quiz-start")?.focus({ preventScroll: true });
  };

  if (!quiz) return null;
  const all = quiz.questions ?? [];
  if (!isShown) {
    return (
      <div className="dp-quiz-back">
        <button className="dp-button dp-strong" onClick={state.showQuiz} type="button">
          Back to the quiz
        </button>
      </div>
    );
  }

  const close = (
    <button className="dp-button" onClick={endQuiz} type="button">
      Close
    </button>
  );
  const frame = (label: string, children: ReactNode) => (
    <section
      aria-label={label}
      className="dp-tour dp-quiz"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        endQuiz();
      }}
      ref={card}
      tabIndex={-1}
    >
      {children}
    </section>
  );

  if (!question) {
    const known = all.filter(({ choices }, i) => choices[quiz.picked[i] ?? -1]?.isRight).length;
    const isDone = all.length > 0;
    return frame(
      "Quiz",
      <>
        <div aria-live="polite" className="dp-tour-text">
          <h2>
            {isDone
              ? "That was the last one"
              : isLoading
                ? "One moment"
                : "No quiz for this project"}
          </h2>
          <p>
            {isDone
              ? known === all.length
                ? "You knew all of them. You know your way around this project."
                : `You knew ${known} of ${all.length}. Each of the others is one more thing that you know now.`
              : isLoading
                ? "The requests of this project are still loading. The quiz starts by itself."
                : (requests?.missing.size ?? 0) > 0
                  ? "Some requests could not be loaded, and without them an answer could be wrong."
                  : "Too little of it is certain from the code. A question could have two right answers, so nothing is asked."}
          </p>
        </div>
        <div className="dp-tour-buttons">
          {isDone && (
            <button className="dp-button dp-strong" onClick={startQuiz} type="button">
              More questions
            </button>
          )}
          {close}
        </div>
      </>,
    );
  }

  const right = question.choices.find(({ isRight }) => isRight);
  const isKnown = picked !== undefined && question.choices[picked]?.isRight === true;
  const thing = state.visible.items.get(question.item);
  return frame(
    `Question ${at + 1} of ${all.length}`,
    <>
      <div className="dp-tour-text" key={at}>
        <p className="text-muted">
          Question {at + 1} of {all.length} · {displayText(question.about.name)}
          {question.about.detail !== "" && (
            <span className="dp-quiz-where dp-path">{displayText(question.about.detail)}</span>
          )}
        </p>
        <h2>{question.text}</h2>
        <Choices onPick={answer} picked={picked} question={question} />
        <div className="dp-quiz-end">
          <p aria-live="polite" className="dp-quiz-why">
            {picked === undefined ? (
              <span className="text-muted">Take your time. Nothing is saved.</span>
            ) : (
              <>
                <strong>
                  {isKnown
                    ? "Right."
                    : `Not quite. The answer: ${displayText(stopped(right?.text ?? ""))}`}
                </strong>{" "}
                {displayText(question.why)}
              </>
            )}
          </p>
          <div className="dp-tour-buttons">
            {picked !== undefined && thing && (
              <button className="dp-button" onClick={() => state.select(thing)} type="button">
                Open {displayText(question.thing)}
              </button>
            )}
            {picked !== undefined && (
              <button
                className="dp-button dp-strong"
                onClick={nextQuestion}
                ref={next}
                type="button"
              >
                {at + 1 === all.length ? "Finish" : "Next"}
                <Icon className="rotate-180" name="back" />
              </button>
            )}
            {close}
          </div>
        </div>
      </div>
    </>,
  );
}
