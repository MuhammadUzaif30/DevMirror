import type { ReactNode } from "react";
import { displayText } from "../analysis-text";
import { ByAi } from "./ByAi";
import type { ProjectData } from "./source";
import type { TextState } from "./use-texts";
import { Wrong } from "./Wrong";
import { aboutTexts } from "./reports";

/**
 * What the whole project is for: the first thing that somebody reads. Its room is always the
 * same, so the map below stays in its place when the words come.
 */
export function AboutProject({ data, children }: { data: ProjectData; children?: ReactNode }) {
  const { about, overview } = data;
  return (
    <section aria-label="About this project" className="dp-project">
      <div className="dp-project-about">
        <p>{displayText(about?.text ?? overview.sentence)}</p>
        {about?.writtenBy === "ai" && <ByAi />}
        <Wrong data={data} of={aboutTexts} />
      </div>
      {children}
    </section>
  );
}

/** One quiet line: how far the texts are. Not there without AI, or if nothing is missing. */
export function TextProgress({
  texts: { close, news, show },
}: {
  texts: Pick<TextState, "close" | "news" | "show">;
}) {
  if (news === null) return null;
  return (
    <div className="dp-progress">
      <p role="status">
        {displayText(news.sentence)}
        {news.count !== null && ` ${news.count}.`}
      </p>
      {news.hasNew ? (
        <button className="dp-small" onClick={show} type="button">
          Show the new texts
        </button>
      ) : (
        <button
          aria-label="Close the message about AI texts"
          className="dp-small"
          onClick={close}
          type="button"
        >
          Close
        </button>
      )}
    </div>
  );
}
