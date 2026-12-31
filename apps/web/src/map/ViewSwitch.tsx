import { Glide } from "../project/Glide";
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
    <Glide aria-label="View" className="dp-switch" role="group">
      {(["map", "list"] as const).map((one) => (
        <button aria-pressed={view === one} key={one} onClick={() => onView(one)} type="button">
          {one === "map" ? "Map" : "List"}
        </button>
      ))}
    </Glide>
  );
}
