import { useMemo, useState } from "react";
import type { ExplanationState } from "@devmirror/shared";
import { navigate, usePathname, useSearch } from "../navigation";
import ProjectPage from "./ProjectPage";
import { PREVIEW_STATES, previewSource, sampleNames, sampleSource } from "./sample";

/** Development only: /sample/thumbify and its neighbours, without a login. */
export function SamplePage() {
  const key = usePathname().split("/")[2] ?? "";
  const [source] = useState(() => sampleSource(key));
  if (key === "preview") return <Preview />;
  return source ? (
    <ProjectPage source={source} />
  ) : (
    <ul className="p-8">
      {["preview", ...sampleNames].map((name) => (
        <li key={name}>
          <a className="underline" href={`/sample/${name}`}>
            {name}
          </a>
        </li>
      ))}
    </ul>
  );
}

const isState = (one: string | null): one is ExplanationState =>
  PREVIEW_STATES.some((state) => state === one);

/** Thumbify with real texts of an AI, in every state that the API can answer. */
function Preview() {
  const wanted = new URLSearchParams(useSearch()).get("ai");
  const [state, setState] = useState<ExplanationState>(isState(wanted) ? wanted : "ready");
  const [hasAi, setHasAi] = useState(wanted !== "without");
  const [round, setRound] = useState(0);
  // The same state once more starts it again: "running" goes on by itself.
  const source = useMemo(
    () => ({ key: `${state} ${hasAi} ${round}`, own: previewSource(hasAi ? state : null) }),
    [state, hasAi, round],
  );
  const start = (next: ExplanationState, isWith: boolean) => {
    navigate(`/sample/preview?ai=${isWith ? next : "without"}`, { replace: true });
    setState(next);
    setHasAi(isWith);
    setRound(round + 1);
  };
  return (
    <>
      <ProjectPage key={source.key} source={source.own} />
      <form
        aria-label="Preview for development"
        className="fixed top-2 left-1/2 z-50 max-lg:top-auto max-lg:bottom-2 max-lg:left-2 flex items-center gap-2 rounded-full border border-dashed border-white/40 bg-black px-3 py-1 text-xs text-white/70 [color-scheme:dark]"
        onSubmit={(event) => event.preventDefault()}
      >
        Preview
        <label>
          <input
            checked={hasAi}
            onChange={({ target }) => start(state, target.checked)}
            type="checkbox"
          />{" "}
          with AI
        </label>
        <select
          aria-label="State of the texts"
          className="bg-black"
          disabled={!hasAi}
          onChange={({ target }) => isState(target.value) && start(target.value, true)}
          value={state}
        >
          {PREVIEW_STATES.map((one) => (
            <option key={one}>{one}</option>
          ))}
        </select>
        <button className="underline" onClick={() => start(state, hasAi)} type="button">
          again
        </button>
      </form>
    </>
  );
}
