import {
  Controls,
  type Edge,
  EdgeLabelRenderer,
  type EdgeProps,
  Handle,
  type Node,
  type NodeProps,
  Position,
  ReactFlow,
  type ReactFlowInstance,
  ViewportPortal,
} from "@xyflow/react";
import "@xyflow/react/base.css";
import {
  createContext,
  memo,
  useCallback,
  useEffect,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";
import { displayText } from "../analysis-text";
import { Icon } from "./icons";
import {
  BOX_HEIGHT,
  BOX_WIDTH,
  type Drawn,
  type Point,
  layoutMap,
  middleOf,
  smoothPath,
} from "./layout";
import "./map.css";
import { type MapArrow, type MapNode, folderOf, nameOf } from "./model";
import { DASHES, arrowText, confidenceText, contentText, unresolvedText } from "./words";

type BoxNode = Node<
  { node: MapNode; near: boolean; selected: boolean; uses: number; usedBy: number },
  "box"
>;
type ArrowEdge = Edge<{ arrow: MapArrow; points: Point[]; near: boolean }, "arrow">;

const Actions = createContext<{
  onOpen: (node: MapNode) => void;
  onActive: (key: string | undefined) => void;
}>({ onOpen: () => undefined, onActive: () => undefined });

/** There is little room in a box; the exact number is in its title and in the list. */
const COMPACT = new Intl.NumberFormat("en", { notation: "compact" });

const prefersLessMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The whole box is one button: Tab reaches it, Enter opens it. */
const Box = memo(function Box({ data }: NodeProps<BoxNode>) {
  const { node, near, selected, uses, usedBy } = data;
  const { onOpen, onActive } = useContext(Actions);
  const name = displayText(node.name);
  // Around a file, the boxes come from many folders: the second line says which.
  const isAround = node.steps !== undefined;

  return (
    <>
      <button
        aria-label={[
          `${node.kind === "folder" ? "Folder" : "File"} ${name}`,
          ...(node.kind === "folder" || isAround ? [contentText(node)] : []),
          `uses ${uses}, used by ${usedBy} on this map`,
          ...(node.unresolved > 0 ? [unresolvedText(node.unresolved)] : []),
        ].join(", ")}
        aria-pressed={node.kind === "file" ? selected : undefined}
        className={`dm-box nopan flex size-full items-center gap-2.5 rounded-xl border bg-surface px-3 text-left text-sm shadow-sm outline-none hover:border-accent focus-visible:ring-2 focus-visible:ring-accent ${near ? "is-near" : ""} ${selected ? "border-accent ring-2 ring-accent" : "border-line-strong"}`}
        data-file={node.id}
        data-node={node.key}
        onBlur={() => onActive(undefined)}
        onClick={() => onOpen(node)}
        onFocus={() => onActive(node.key)}
        onMouseEnter={() => onActive(node.key)}
        onMouseLeave={() => onActive(undefined)}
        title={node.unresolved > 0 ? `${name}\n${unresolvedText(node.unresolved)}` : name}
        type="button"
      >
        <Icon className={node.kind === "folder" ? "text-folder" : "text-muted"} name={node.kind} />
        <span className="min-w-0 flex-1">
          <bdi className="block truncate font-medium">
            {isAround ? displayText(nameOf(node.path)) : name}
          </bdi>
          <span className="block truncate text-xs text-muted">
            {node.steps === 0
              ? contentText(node)
              : isAround
                ? displayText(folderOf(node.path)) || "Top folder"
                : contentText(node)}
            {node.unresolved > 0 && (
              <>
                {" · "}
                <span className="border-b border-dotted border-muted">
                  {COMPACT.format(node.unresolved)} unresolved
                </span>
              </>
            )}
          </span>
        </span>
      </button>
      {/* React Flow asks the page where arrows start and end. */}
      <Handle className="dm-handle" isConnectable={false} position={Position.Left} type="target" />
      <Handle className="dm-handle" isConnectable={false} position={Position.Right} type="source" />
    </>
  );
});

const Arrow = memo(function Arrow({ data }: EdgeProps<ArrowEdge>) {
  if (!data) return null;

  const { arrow, points, near } = data;
  const center = middleOf(points);

  return (
    <>
      <path
        className="dm-arrow"
        d={smoothPath(points)}
        markerEnd={`url(#${near ? "dm-head-near" : "dm-head"})`}
        strokeDasharray={DASHES[arrow.confidence]}
        strokeLinecap={arrow.confidence === "uncertain" ? "round" : "butt"}
        strokeWidth={Math.min(3.5, 1.25 + Math.log10(arrow.count) * 0.75)}
      />
      {arrow.confidence === "uncertain" && !near && (
        <g className="dm-arrow-sign" transform={`translate(${center.x} ${center.y})`}>
          <circle r="8" />
          <text dominantBaseline="central" textAnchor="middle">
            ?
          </text>
        </g>
      )}
      {near && (
        <EdgeLabelRenderer>
          <span
            className="pointer-events-none absolute z-10 rounded-md border border-accent bg-surface px-1.5 py-0.5 text-[11px] whitespace-nowrap text-ink shadow-sm"
            style={{
              transform: `translate(-50%, -50%) translate(${center.x}px, ${center.y}px)`,
            }}
          >
            {arrowText(arrow)}
            {arrow.confidence !== "detected" &&
              ` (${confidenceText(arrow)}${arrow.confidence === "uncertain" ? "?" : ""})`}
          </span>
        </EdgeLabelRenderer>
      )}
    </>
  );
});

const nodeTypes = { box: Box };
const edgeTypes = { arrow: Arrow };
// The same places as those of the Handle elements, known before the page is measured.
const HANDLES = (["source", "target"] as const).map((type) => ({
  type,
  position: type === "source" ? Position.Right : Position.Left,
  x: type === "source" ? BOX_WIDTH : 0,
  y: BOX_HEIGHT / 2,
  width: 1,
  height: 1,
}));

function Heads() {
  return (
    <svg aria-hidden="true" className="absolute size-0">
      <defs>
        {(["dm-head", "dm-head-near"] as const).map((id) => (
          <marker
            id={id}
            key={id}
            markerHeight="9"
            markerUnits="userSpaceOnUse"
            markerWidth="10"
            orient="auto"
            refX="9"
            refY="4.5"
          >
            <path
              d="M0 0 10 4.5 0 9z"
              fill={id === "dm-head" ? "var(--line-strong)" : "var(--accent)"}
            />
          </marker>
        ))}
      </defs>
    </svg>
  );
}

/** Draws the boxes and arrows it is given; it leaves nothing out and adds nothing. */
export function GraphView({
  drawn,
  selected,
  label,
  onOpen,
}: {
  drawn: Drawn;
  /** Key of the selected box. */
  selected: string | undefined;
  label: string;
  onOpen: (node: MapNode) => void;
}) {
  const [hovered, setHovered] = useState<string>();
  const frame = useRef<HTMLDivElement>(null);
  const flow = useRef<ReactFlowInstance<BoxNode, ArrowEdge>>(undefined);
  const { nodes, arrows } = drawn;
  const layout = useMemo(() => layoutMap(nodes, arrows), [nodes, arrows]);
  const active = hovered ?? selected;

  const boxes = useMemo(() => {
    const near = new Set(
      active === undefined
        ? []
        : [
            active,
            ...arrows.flatMap(({ source, target }) =>
              source === active ? [target] : target === active ? [source] : [],
            ),
          ],
    );
    const uses = new Map<string, number>();
    const usedBy = new Map<string, number>();

    for (const { source, target } of arrows) {
      uses.set(source, (uses.get(source) ?? 0) + 1);
      usedBy.set(target, (usedBy.get(target) ?? 0) + 1);
    }

    return nodes.map((node): BoxNode => ({
      id: node.key,
      type: "box",
      position: layout.boxes.get(node.key) ?? { x: 0, y: 0 },
      width: BOX_WIDTH,
      height: BOX_HEIGHT,
      handles: HANDLES,
      data: {
        node,
        near: near.has(node.key),
        selected: node.key === selected,
        uses: uses.get(node.key) ?? 0,
        usedBy: usedBy.get(node.key) ?? 0,
      },
    }));
  }, [nodes, arrows, layout, active, selected]);

  const edges = useMemo(
    () =>
      arrows.map((arrow): ArrowEdge => {
        const near = arrow.source === active || arrow.target === active;
        return {
          id: arrow.key,
          type: "arrow",
          source: arrow.source,
          target: arrow.target,
          className: near ? "is-near" : "",
          // Without one, React Flow would put the names in as they are.
          ariaLabel: `${displayText(arrow.source)} uses ${displayText(arrow.target)}: ${arrowText(arrow)}, ${confidenceText(arrow)}`,
          zIndex: near ? 1 : 0,
          data: { arrow, points: layout.lines.get(arrow.key) ?? [], near },
        };
      }),
    [arrows, layout, active],
  );

  const onActive = useCallback((key: string | undefined) => {
    setHovered(key);

    // With the keyboard, a box outside of the window comes into view.
    if (key !== undefined && document.activeElement?.matches(".dm-box:focus-visible")) {
      const box = document.activeElement.getBoundingClientRect();
      const view = document.activeElement.closest(".react-flow")?.getBoundingClientRect();

      if (
        view &&
        (box.left < view.left ||
          box.right > view.right ||
          box.top < view.top ||
          box.bottom > view.bottom)
      ) {
        void flow.current?.fitView({
          nodes: [{ id: key }],
          minZoom: 0.7,
          maxZoom: 1,
          duration: prefersLessMotion() ? 0 : 200,
        });
      }
    }
  }, []);

  // The selected box may be far away: chosen in the tree or the details, or the
  // start of a large neighborhood.
  const reveal = useCallback(() => {
    const place = selected === undefined ? undefined : layout.boxes.get(selected);
    const view = frame.current?.getBoundingClientRect();

    if (!flow.current || !place || !view || view.width === 0) return;

    const { x, y, zoom } = flow.current.getViewport();
    const center = { x: place.x + BOX_WIDTH / 2, y: place.y + BOX_HEIGHT / 2 };
    const left = center.x * zoom + x;
    const top = center.y * zoom + y;

    if (left < 0 || top < 0 || left > view.width || top > view.height) {
      void flow.current.setCenter(center.x, center.y, {
        zoom: Math.max(zoom, 0.7),
        duration: prefersLessMotion() ? 0 : 200,
      });
    }
  }, [selected, layout]);

  // Only for a new selection: a filter must not move a map that the reader has moved.
  const revealed = useRef<string>(undefined);

  useEffect(() => {
    if (revealed.current !== selected) reveal();
    revealed.current = selected;
  }, [reveal, selected]);

  const actions = useMemo(() => ({ onOpen, onActive }), [onOpen, onActive]);

  return (
    <Actions value={actions}>
      <Heads />
      <ReactFlow
        aria-label={label}
        className={`dm-map ${active === undefined ? "" : "has-active"}`}
        deleteKeyCode={null}
        edgeTypes={edgeTypes}
        edges={edges}
        edgesFocusable={false}
        elementsSelectable={false}
        fitView
        fitViewOptions={{ padding: "32px", minZoom: 0.5, maxZoom: 1.1 }}
        maxZoom={2}
        minZoom={0.05}
        multiSelectionKeyCode={null}
        nodeTypes={nodeTypes}
        nodes={boxes}
        nodesConnectable={false}
        nodesDraggable={false}
        nodesFocusable={false}
        onInit={(instance) => {
          flow.current = instance;
          reveal();
        }}
        panActivationKeyCode={null}
        ref={(element) => {
          // React Flow says "application", for which screen readers stop reading text.
          element?.setAttribute("role", "group");
          frame.current = element;
        }}
        selectionKeyCode={null}
        zoomActivationKeyCode={null}
      >
        <Controls position="bottom-left" showInteractive={false} />
        {layout.apartFrom !== undefined && (
          <ViewportPortal>
            <p
              className="absolute w-max text-sm text-muted"
              style={{ transform: `translate(0px, ${layout.apartFrom - 36}px)` }}
            >
              No relationships shown with the rest of this map:
            </p>
          </ViewportPortal>
        )}
      </ReactFlow>
    </Actions>
  );
}
