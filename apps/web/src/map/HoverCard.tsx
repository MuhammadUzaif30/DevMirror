import { useViewport } from "@xyflow/react";
import { useMemo } from "react";
import { displayText } from "../analysis-text";
import type { Placed } from "./arrange";
import { FolderCounts } from "./FolderCounts";
import { useLook } from "./look";
import { type Filter, type MapArrow, nameOf } from "./model";
import { type Scene, type Ends as SceneEnds, boxOf, directLines, endsText } from "./scene";
import { arrowText, contentText, unresolvedText } from "./words";

const WIDTH = 272;
/** So few other ends can each have a line, with what connects them. */
const MAX_LINES = 4;

/** What uses a box, or what it uses: one by one, or counted by folder. */
function Side({
  title,
  scene,
  paths,
  lines,
  end,
}: {
  title: string;
  scene: Scene;
  paths: ReadonlySet<string>;
  /** The same as the map has it: files, or folders that are closed. */
  lines: readonly MapArrow[];
  end: "source" | "target";
}) {
  const all = [...paths].map((path) => ({
    path,
    hue: boxOf(scene.boxes, path)?.hue ?? ("plain" as const),
  }));
  const isListed = lines.length > 0 && lines.length <= MAX_LINES;

  return (
    <div className="dm-card-row">
      <span className="font-semibold">{title}</span>
      <span className="grid min-w-0 gap-y-0.5">
        {paths.size === 0 ? (
          <span className="text-muted">
            {scene.isPartial ? "none loaded, there can be more" : "0 files on this map"}
          </span>
        ) : (
          (scene.isPartial || !isListed) && <span>{endsText(scene, paths)}</span>
        )}
        {isListed
          ? lines.map((line) => (
              <span className="flex min-w-0 justify-between gap-3" key={line.key}>
                <span className={`dm-key hue-${boxOf(scene.boxes, line[end])?.hue ?? "plain"}`}>
                  <bdi className="truncate">{displayText(nameOf(line[end]))}</bdi>
                </span>
                <span className="shrink-0 text-muted">{arrowText(line)}</span>
              </span>
            ))
          : paths.size > 0 && (
              <span className="flex min-w-0 flex-wrap gap-x-3">
                <FolderCounts all={all} top={scene.top} />
              </span>
            )}
      </span>
    </div>
  );
}

/** What a box is connected with, next to it. Its button says the same to screen readers. */
export function HoverCard({
  scene,
  placed,
  ends,
  filter,
  selected,
  size,
}: {
  scene: Scene;
  placed: Placed;
  ends: ReadonlyMap<string, SceneEnds>;
  filter: Filter;
  selected: string | undefined;
  /** Of the map on the screen. */
  size: { width: number; height: number };
}) {
  const key = useLook(({ hovered }) => hovered);
  const box = key === undefined || key === selected ? undefined : scene.boxes.get(key);
  const outline = key === undefined ? undefined : placed.outlines.get(key);
  const at = key === undefined ? undefined : placed.boxes.get(key);
  const { x, y, zoom } = useViewport();
  const { width, height } = size;
  const own = box && ends.get(box.key);
  // Moving the map draws the card again, but its lines stay the same.
  const direct = useMemo(
    () => (key === undefined || !scene.boxes.has(key) ? [] : directLines(scene, key, filter)),
    [scene, key, filter],
  );
  const users = direct.filter(({ target }) => target === key);
  const used = direct.filter(({ source }) => source === key);

  // An area says enough with its name and its lines.
  if (!box || !own || !at || outline) return null;

  const { node } = box;
  const rowsOf = (lines: readonly MapArrow[]) =>
    lines.length === 0
      ? 1
      : lines.length > MAX_LINES
        ? 4
        : lines.length + (scene.isPartial ? 1 : 0);
  const rows = 48 + (rowsOf(users) + rowsOf(used)) * 21 + (node.unresolved > 0 ? 22 : 0);
  const middle = { x: at.x * zoom + x, y: at.y * zoom + y };
  const r = at.r * zoom;
  const isLow = middle.y + r + 34 + rows > height - 60;
  const left = Math.min(Math.max(middle.x - WIDTH / 2, 12), Math.max(12, width - WIDTH - 12));
  // Above it, the card ends where the box begins, however high it is.
  const place = isLow ? { bottom: height - (middle.y - r - 12) } : { top: middle.y + r + 34 };

  return (
    <div aria-hidden="true" className="dm-card" style={{ left, width: WIDTH, ...place }}>
      <p className="flex items-baseline justify-between gap-3">
        <bdi className="truncate text-sm font-semibold">{displayText(node.name)}</bdi>
        <span className="shrink-0 text-muted">
          {node.kind === "folder" || node.steps !== undefined ? contentText(node) : ""}
        </span>
      </p>
      <Side end="source" lines={users} paths={own.usedBy} scene={scene} title="Used by" />
      <Side end="target" lines={used} paths={own.uses} scene={scene} title="Uses" />
      {node.unresolved > 0 && (
        <p className="mt-1.5 text-muted">{unresolvedText(node.unresolved)}</p>
      )}
    </div>
  );
}
