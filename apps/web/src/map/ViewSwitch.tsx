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
      className="flex rounded-lg border border-line bg-raised p-0.5"
      role="group"
    >
      {(["map", "list"] as const).map((one) => (
        <button
          aria-pressed={view === one}
          className={`rounded-md px-3 py-1 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-accent ${view === one ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink"}`}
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
