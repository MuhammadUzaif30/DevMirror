import type { FlowState } from "./use-flow";

/** When the story is over. */
export function EndButtons({ state }: { state: FlowState }) {
  return (
    <div className="df-end">
      {(state.way?.target.endings.length ?? 0) > 1 && (
        <button
          className="dp-button dp-strong"
          onClick={({ currentTarget }) => {
            const all = currentTarget.closest("[data-flow]")?.querySelectorAll(".df-choice");
            (all?.[all.length - 1] as HTMLElement | undefined)?.click();
          }}
          type="button"
        >
          Try another ending
        </button>
      )}
      {state.view === "simple" && (
        <button
          className="dp-button dp-strong"
          onClick={() => state.setView("detailed")}
          type="button"
        >
          See every step
        </button>
      )}
    </div>
  );
}
