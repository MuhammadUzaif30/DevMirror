import {
  type Edge,
  EdgeLabelRenderer,
  type EdgeProps,
  Handle,
  type Node,
  type NodeProps,
  Position,
} from "@xyflow/react";
import { type CSSProperties, type ReactNode, memo, useContext } from "react";
import { displayText } from "../analysis-text";
import { type Side, dotsIn } from "./arrange";
import { Actions, useLook } from "./look";
import { folderOf, nameOf } from "./model";
import { type Box, type Dot, type Land, type Line, isCode } from "./scene";
import {
  type Curve,
  type Outline,
  curvePath,
  dotsPath,
  headPath,
  outlinePath,
  pointOn,
} from "./shape";
import { DASHES, areaText, arrowText, confidenceText, contentText, unresolvedText } from "./words";

/** How many things of each sort are in a file: the small strokes around its disc. */
export interface Ticks {
  functions: number;
  others: number;
}

/** What it uses and what uses it, in words. */
type Named = { box: Box; uses: string; usedBy: string; isUsed: boolean; selected: boolean };

export type LandNode = Node<
  { land: Land; outline: Outline; filled: boolean; opens: boolean },
  "land"
>;
export type NameNode = Node<
  { land: Land; align: "start" | "middle" | "end" } & Partial<Named>,
  "name"
>;
export type BoxNode = Node<
  Named & {
    r: number;
    open: boolean;
    side: Side;
    ticks: Ticks | undefined;
    step: number | undefined;
  },
  "box"
>;
export type TextNode = Node<{ text: string; side: "under" | "beside" }, "text">;
export type LineEdge = Edge<
  { line: Line; curve: Curve; hue: Box["hue"]; focused: boolean; order: number },
  "line"
>;

/** "JS" on a large disc: what a file is without a color for it. */
function letters(path: string): string {
  const [, sign = "", kind = ""] = /\.([cm]?)([a-z]{1,4})$/i.exec(path) ?? [];
  const text = (/^[jt]sx?$/i.test(kind) ? kind : sign + kind).toUpperCase();
  return text.length <= 3 ? text : "";
}

/** Everything that opens or selects something is a button with the same words. */
function useButton({ box, uses, usedBy, selected }: Named) {
  const { onOpen, onSource, onLook } = useContext(Actions);
  const isNear = useLook(({ near }) => near?.boxes.has(box.key) ?? false);
  const { node } = box;
  const name = displayText(node.name);
  const isAround = node.steps !== undefined;

  return {
    isNear,
    name,
    props: {
      "aria-label": [
        `${node.kind === "folder" ? "Folder" : "File"} ${name}`,
        ...(node.kind === "folder" || isAround ? [contentText(node)] : []),
        `uses ${uses}, used by ${usedBy} on this map`,
        ...(node.unresolved > 0 ? [unresolvedText(node.unresolved)] : []),
      ].join(", "),
      "aria-pressed": node.kind === "file" ? selected : undefined,
      "data-file": node.id,
      "data-node": node.key,
      onBlur: () => onLook(undefined),
      onClick: () => onOpen(node),
      onFocus: () => onLook(node.key),
      // Once more on what is selected: go on into it.
      onKeyDown: (event: { key: string; repeat: boolean; preventDefault: () => void }) => {
        if (event.key !== "Enter" || !(selected || event.repeat)) return;
        event.preventDefault();
        // A key that is held down is pressed once.
        if (!event.repeat) onSource(node);
      },
      onMouseEnter: () => onLook(node.key),
      onMouseLeave: () => onLook(undefined),
      // In a large area, its name is the stop of the keyboard; arrow keys go on from there.
      tabIndex: box.home === undefined || box.home.startsWith("\u0001") || selected ? 0 : -1,
      type: "button" as const,
    },
  };
}

function Dots({ dots, files, r }: { dots: Dot[] | undefined; files: number; r: number }) {
  const places = dotsIn(files, r);
  // Where it is not known what the files are, they are all drawn alike.
  const isOther = (index: number) => dots !== undefined && !(dots[index]?.code ?? true);
  const full = places.filter((_, index) => !isOther(index));
  const open = places.filter((_, index) => isOther(index));

  return (
    <>
      {full.length > 0 && <path className="dm-dots" d={dotsPath(full, 2.4)} />}
      {open.length > 0 && <path className="dm-dots is-open" d={dotsPath(open, 1.9)} />}
    </>
  );
}

/** The area of a folder: only a picture, its name is the button. */
export const LandMark = memo(function LandMark({ data }: NodeProps<LandNode>) {
  const { land, outline, filled, opens } = data;
  const { onLook } = useContext(Actions);
  const isNear = useLook(({ near }) => near?.boxes.has(land.key) ?? false);
  const local = { center: { x: 0, y: 0 }, reach: outline.reach };
  const inner = Math.min(...outline.reach) - 6;

  return (
    <svg
      aria-hidden="true"
      className={`dm-land hue-${land.hue} ${isNear ? "is-near" : ""} ${opens ? "opens" : ""}`}
    >
      {(land.outside ? [2, 1] : [3, 2, 1]).map((ring) => (
        <path
          className="dm-contour"
          d={outlinePath(local, ring * 12 + ring * ring * 1.5)}
          key={ring}
          style={{ opacity: [0, 0.16, 0.09, 0.045][ring] }}
        />
      ))}
      <path className="dm-ground" d={outlinePath(local)} />
      <path className="dm-glow" d={outlinePath(local)} />
      <path
        className="dm-shore"
        d={outlinePath(local)}
        fill={`url(#dm-tint-${land.hue})`}
        onMouseEnter={opens ? () => onLook(land.key) : undefined}
        onMouseLeave={opens ? () => onLook(undefined) : undefined}
      />
      {filled && <Dots dots={undefined} files={land.files} r={inner} />}
    </svg>
  );
});

/** Without an element for it, React Flow draws none of a node's lines once it has measured it. */
const Anchor = () => (
  <Handle className="dm-anchor" isConnectable={false} position={Position.Right} type="source" />
);

/** The name of an area. The area that is shown is nothing to open. */
export const NameMark = memo(function NameMark({ data }: NodeProps<NameNode>) {
  const { land, align, box, uses = "", usedBy = "", isUsed = false } = data;
  const className = `dm-name hue-${land.hue} is-${align} ${land.outside ? "is-outside" : ""}`;
  const note = areaText(land);
  const nudge = useLook(({ nudged }) => nudged.get(land.key));
  const style =
    nudge === undefined ? undefined : { translate: `calc(${nudge}px * var(--unit, 1))` };
  const text = (
    <>
      <bdi className="dm-name-text">{displayText(land.name)}</bdi>
      {note !== "" && <span className="dm-name-note">{note}</span>}
    </>
  );

  return (
    <>
      {box ? (
        <NameButton
          className={className}
          named={{ box, uses, usedBy, isUsed, selected: false }}
          style={style}
        >
          {text}
        </NameButton>
      ) : (
        <p className={className} style={style}>
          {text}
        </p>
      )}
      <Anchor />
    </>
  );
});

const titleOf = (name: string, unresolved: number) =>
  unresolved > 0 ? `${name}\n${unresolvedText(unresolved)}` : name;

function NameButton({
  className,
  named,
  style,
  children,
}: {
  className: string;
  named: Named;
  style: CSSProperties | undefined;
  children: ReactNode;
}) {
  const { isNear, name, props } = useButton(named);
  return (
    <button
      {...props}
      className={`dm-box ${className} ${isNear ? "is-near" : ""}`}
      style={style}
      title={titleOf(name, named.box.node.unresolved)}
    >
      {children}
    </button>
  );
}

/** Long strokes for functions and types, short ones for variables. */
function ticksPath({ functions, others }: Ticks, r: number): [string, string] {
  const all = Math.min(functions + others, 48);
  const part = (from: number, to: number, long: number) => {
    let path = "";
    for (let i = from; i < to; i += 1) {
      const angle = -2.6 + (i / Math.max(all, 14)) * 2 * Math.PI;
      const [x, y] = [Math.cos(angle), Math.sin(angle)];
      path += `M${(x * (r + 4)).toFixed(1)} ${(y * (r + 4)).toFixed(1)}L${(x * (r + 4 + long)).toFixed(1)} ${(y * (r + 4 + long)).toFixed(1)}`;
    }
    return path;
  };
  const long = Math.round((functions / Math.max(1, functions + others)) * all);
  return [part(0, long, 7), part(long, all, 3)];
}

/** A file, as a disc or an open ring; or a small folder, as a circle with dots. */
export const BoxMark = memo(function BoxMark({ data }: NodeProps<BoxNode>) {
  const { box, r, side, open, ticks, step, selected, usedBy, isUsed } = data;
  const { node, shape, hue, dots } = box;
  const { isNear, name, props } = useButton(data);
  const isNamed = useLook(({ named }) => named.has(box.key));
  const movedTo = useLook(({ moved }) => moved.get(box.key));
  const note = useLook(({ near }) => near?.notes?.get(box.key));
  const isFolder = shape !== "disc";
  const isLit = !isFolder && r >= 10.5;
  const code = isCode(node.path);
  const [long, short] = ticks && !open ? ticksPath(ticks, r) : ["", ""];
  const isAround = node.steps !== undefined;

  return (
    <>
      <button
        {...props}
        className={[
          "dm-box nopan",
          `hue-${hue}`,
          isFolder ? "dm-circle" : code ? "dm-disc" : "dm-disc is-open",
          open && "is-spread",
          isLit && code && "is-lit",
          isNear && "is-near",
          selected && "is-selected",
          step !== undefined && "is-reached",
        ]
          .filter(Boolean)
          .join(" ")}
        style={{ "--r": `${r}px` } as CSSProperties}
        title={titleOf(name, node.unresolved)}
      >
        {isFolder && !open && (
          <svg aria-hidden="true" className="dm-inside">
            <Dots dots={dots} files={node.files} r={r} />
          </svg>
        )}
        {!open && r >= 13.5 && code && (
          <span aria-hidden="true" className="dm-letters">
            {letters(node.path)}
          </span>
        )}
        {(long || short) && (
          <svg aria-hidden="true" className="dm-ticks">
            <path d={long} />
            <path d={short} opacity="0.5" />
          </svg>
        )}
        <span
          className={`dm-label is-${movedTo ?? side} ${isNamed || selected ? "" : "is-hidden"}`}
        >
          <bdi>{isAround ? displayText(nameOf(node.path)) : name}</bdi>
          {hue === "hub" && !isAround && isUsed && (
            <span className="dm-label-note">used by {usedBy}</span>
          )}
          {note !== undefined && <span className="dm-label-note">{note}</span>}
          {isAround && (
            <span className="dm-label-note">
              {displayText(folderOf(node.path)) || "Top folder"}
            </span>
          )}
        </span>
      </button>
      <Anchor />
    </>
  );
});

/** Words on the map that do nothing. */
export const TextMark = memo(function TextMark({ id, data }: NodeProps<TextNode>) {
  const isNamed = useLook(({ named }) => named.has(id));
  return (
    <p className={`dm-text-mark is-${data.side} ${isNamed ? "" : "is-hidden"}`}>
      <bdi>{displayText(data.text)}</bdi>
    </p>
  );
});

/** Three weights are told apart; more are not. */
const weightOf = (n: number) => (n >= 15 ? 2.8 : n >= 3 ? 1.9 : 1.3);

export function LineShape({ line, curve }: { line: Line; curve: Curve }) {
  const isThread = !line.inside && line.count < 15;
  const middle = pointOn(curve, 0.5);

  return (
    <>
      <path
        className="dm-stroke"
        d={curvePath(curve)}
        strokeDasharray={DASHES[line.confidence]}
        strokeLinecap={line.confidence === "uncertain" ? "round" : "butt"}
        strokeWidth={isThread ? 1.2 : weightOf(line.count)}
      />
      <path className="dm-head" d={headPath(curve, isThread ? 6 : 9)} strokeWidth="1.7" />
      {line.confidence === "uncertain" && (
        <g className="dm-doubt" transform={`translate(${middle.x} ${middle.y})`}>
          <circle r="8" />
          <text dominantBaseline="central" textAnchor="middle">
            ?
          </text>
        </g>
      )}
    </>
  );
}

export const LineMark = memo(function LineMark({ id, data }: EdgeProps<LineEdge>) {
  /** Among how many it is looked at; 0: it is not. */
  const near = useLook((look) => (look.near?.lines.has(id) ? look.near.lines.size : 0));
  const hasText = useLook(({ near: { notes } = {} }) => notes === undefined);
  if (!data) return null;

  const { line, curve, hue, focused, order } = data;
  const middle = pointOn(curve, 0.5);

  return (
    <g
      className={`dm-line hue-${hue} ${line.inside ? "is-inside" : line.count >= 15 ? "is-strong" : ""} ${near > 0 ? "is-near" : ""} ${near > 0 && near <= 40 ? "is-gliding" : ""} ${focused ? "is-reached" : ""}`}
      style={{ "--order": order } as CSSProperties}
    >
      <LineShape curve={curve} line={line} />
      {near > 0 && near <= 6 && hasText && (
        <EdgeLabelRenderer>
          <LineText line={line} x={middle.x} y={middle.y} />
        </EdgeLabelRenderer>
      )}
    </g>
  );
});

const LineText = ({ line, x, y }: { line: Line; x: number; y: number }) => (
  <span
    className="dm-line-text"
    style={{ transform: `translate(${x}px, ${y}px) scale(var(--unit, 1)) translate(-50%, -50%)` }}
  >
    {arrowText(line)}
    {line.confidence !== "detected" &&
      ` (${confidenceText(line)}${line.confidence === "uncertain" ? "?" : ""})`}
  </span>
);
