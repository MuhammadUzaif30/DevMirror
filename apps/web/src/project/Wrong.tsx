import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { WrittenText } from "@devmirror/shared";
import { Note } from "./parts";
import type { ProjectData } from "./source";
import { keyOf, MAX_REPORT_NOTE, type OwnReport, type Reports, useReports } from "./reports";

/**
 * At a text by the AI that is opened. One click hides it for this user, and the facts stand there
 * instead. What was hidden stays visible as a quiet line, with a way back.
 */
export function Wrong({
  of,
  data,
  onUse,
}: {
  /** What the AI wrote in this place: all of it, or only what the page shows now. */
  of: (data: ProjectData, isShown: boolean) => readonly WrittenText[];
  /** What the page shows. */
  data: ProjectData;
  /** Before anything changes: what moves on by itself has to wait. */
  onUse?: (() => void) | undefined;
}) {
  const reports = useReports();
  /** What was hidden here has its Undo here, also if something else stands here now. */
  const [mine, setMine] = useState<readonly string[]>([]);
  if (!reports) return null;
  const shown = of(data, true);
  const here = new Set([...of(reports.full, false), ...shown].map(keyOf));
  if (here.size === 0) return null;
  const { trouble } = reports;
  return (
    <WrongLine
      onUse={onUse}
      onHide={() => {
        const key = reports.hide(shown);
        if (key !== undefined) setMine([...mine, key]);
        return key;
      }}
      own={reports.all.filter(
        ({ key, texts }) => mine.includes(key) || texts.some((text) => here.has(keyOf(text))),
      )}
      reports={reports}
      hasShown={shown.length > 0}
      trouble={trouble && [...trouble.about].some((one) => here.has(one)) ? trouble.sentence : null}
    />
  );
}

function WrongLine({
  own,
  reports,
  hasShown,
  trouble,
  onHide,
  onUse,
}: {
  own: readonly OwnReport[];
  reports: Reports;
  hasShown: boolean;
  trouble: string | null;
  /** Gives the key of the new report. */
  onHide: () => string | undefined;
  onUse: (() => void) | undefined;
}) {
  const root = useRef<HTMLDivElement>(null);
  /** A pressed button goes away: the keyboard goes on at the one that comes instead. */
  const next = useRef<{ key: string | undefined } | null>(null);
  const goOn = (key?: string) => {
    const lines = [...(root.current?.querySelectorAll<HTMLElement>("[data-report]") ?? [])];
    const line = lines.find(({ dataset }) => dataset["report"] === key) ?? root.current;
    line?.querySelector("button")?.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    if (!next.current) return;
    const { key } = next.current;
    next.current = null;
    goOn(key);
  });
  // What was taken back took its button with it.
  useEffect(() => {
    if (trouble !== null && document.activeElement === document.body) goOn();
  }, [trouble]);
  const use = (change: () => string | undefined) => {
    onUse?.();
    next.current = { key: change() };
  };
  return (
    <div className="dp-wrong" ref={root}>
      {own.map(({ draft, key, note }) => (
        <div className="dp-wrong-own" data-report={key} key={key}>
          <span>AI text hidden for you.</span>
          <button
            aria-label="Undo: show the AI text again"
            className="dp-link"
            onClick={() =>
              use(() => {
                reports.undo(key);
                return undefined;
              })
            }
            type="button"
          >
            Undo
          </button>
          <Note
            add="What is wrong?"
            draft={draft}
            label="What is wrong?"
            max={MAX_REPORT_NOTE}
            onChange={(text) => reports.note(key, text)}
            onEdit={onUse}
            value={note ?? ""}
          />
        </div>
      ))}
      {hasShown && (
        <button
          className="dp-link"
          onClick={() => use(onHide)}
          title="Hides this AI text for you. You can undo it."
          type="button"
        >
          This is wrong
        </button>
      )}
      {/* Always there: only then is a change of it read out. */}
      <span className={trouble === null ? "sr-only" : undefined} role="status">
        {trouble ?? (own.length > 0 ? "The AI text is hidden for you. You see the facts." : "")}
      </span>
    </div>
  );
}
