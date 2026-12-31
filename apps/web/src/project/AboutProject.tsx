import type { ReactNode } from "react";
import { displayText } from "../analysis-text";
import { ByAi } from "./ByAi";
import type { ProjectData } from "./source";
import type { TextState } from "./use-texts";

/**
 * What the whole project is for: the first thing that somebody reads. Its room is always the
 * same, so the map below stays in its place when the words come.
 */
export function AboutProject({
  data: { about, overview },
  children,
}: {
  data: Pick<ProjectData, "about" | "overview">;
  children?: ReactNode;
}) {
  return (
    <section aria-label="About this project" className="dp-project">
      <div className="dp-project-about">
        <p>{displayText(about?.text ?? overview.sentence)}</p>
        {about?.writtenBy === "ai" && <ByAi />}
      </div>
      {children}
    </section>
  );
}

/** One quiet line: how far the texts are. Not there without AI, or if nothing is missing. */
export function TextProgress({
  texts: { close, news, show, stopFailed },
}: {
  texts: Pick<TextState, "close" | "news" | "show" | "stopFailed">;
}) {
  if (news === null && !stopFailed) return null;
  return (
    <div className="dp-progress">
      <p role="status">
        {stopFailed
          ? "The AI texts could not be stopped. Try again."
          : news && `${displayText(news.sentence)}${news.count === null ? "" : ` ${news.count}.`}`}
      </p>
      {news?.hasNew ? (
        <button className="dp-small" onClick={show} type="button">
          Show the new texts
        </button>
      ) : (
        news && (
          <button
            aria-label="Close the message about AI texts"
            className="dp-small"
            onClick={close}
            type="button"
          >
            Close
          </button>
        )
      )}
    </div>
  );
}
