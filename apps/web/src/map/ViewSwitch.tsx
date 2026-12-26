import type { MapAddress } from "./address";

/** The map, or the same as a list. */
export function ViewSwitch({
  view,
  onView,
}: {
  view: MapAddress["view"];
  onView: (view: MapAddress["view"]) => void;
}) {
  return (
    <div
      aria-label="View"
      className="flex h-9 rounded-full border border-line-strong/60 bg-surface p-[3px]"
      role="group"
    >
      {(["map", "list"] as const).map((one) => (
        <button
          aria-pressed={view === one}
          className={`rounded-full px-3.5 text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-accent ${view === one ? "bg-accent text-on-accent" : "text-muted hover:text-ink"}`}
          key={one}
          onClick={() => onView(one)}
          type="button"
        >
          {one === "map" ? "Map" : "List"}
        </button>
      ))}
    </div>
  );
}
