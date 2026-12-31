import type { ReactNode } from "react";
import { leave } from "../project/leave";

/** The same dots, rings and lines as on the map, small. */
const Mark = ({ children }: { children: ReactNode }) => (
  <svg aria-hidden="true" className="dp-guide-mark" viewBox="0 0 34 20">
    {children}
  </svg>
);

const MARKS = [
  {
    mark: (
      <>
        <circle className="is-ring" cx="17" cy="10" r="8.5" />
        <circle cx="14" cy="7.5" r="1.7" />
        <circle cx="20.5" cy="9" r="1.7" />
        <circle cx="15.5" cy="13.5" r="1.7" />
      </>
    ),
    name: "A ring",
    text: "is a folder, with a dot for each file in it. Open it to go inside.",
  },
  {
    mark: (
      <>
        <circle cx="9" cy="10" r="4.5" />
        <circle className="is-ring" cx="25" cy="10" r="4" />
      </>
    ),
    name: "A dot",
    text: "is a file. It is hollow if it is not code.",
  },
  {
    mark: (
      <>
        <path d="M5 14C14 14 18 6 27 6M23 3l4.5 3L23.5 9.5" />
        <circle cx="5" cy="14" r="3" />
      </>
    ),
    name: "A line",
    text: "points from the code that uses something to the code it uses.",
  },
  {
    mark: (
      <>
        <circle cx="8" cy="10" r="3" />
        <circle cx="23" cy="10" r="8" />
      </>
    ),
    name: "A larger dot",
    text: "is connected with more of the project.",
  },
] as const;

/** How to read the folder map, in the place and the words of the Overview's help. */
export function MapGuide({ onClose }: { onClose: () => void }) {
  return (
    <section aria-label="How to read this" className="dp-guide dm-guide">
      <div className="grid gap-2">
        <p className="dp-guide-way">
          This is the project as its folders and files. Every step goes one ring further inside.
        </p>
        <ul>
          {MARKS.map(({ mark, name, text }) => (
            <li key={name}>
              <Mark>{mark}</Mark>
              <p>
                <strong>{name}</strong> {text}
              </p>
            </li>
          ))}
        </ul>
      </div>
      <div className="dp-guide-end">
        <p>Read from the code. Nothing was run, so calls and routes can be missing here.</p>
        <button
          className="dp-button dp-strong"
          onClick={({ currentTarget }) => {
            leave(currentTarget.closest(".dp-guide"));
            onClose();
          }}
          type="button"
        >
          Got it
        </button>
      </div>
    </section>
  );
}
