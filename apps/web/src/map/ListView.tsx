import { useMemo } from "react";
import { displayText } from "../analysis-text";
import { Icon } from "./icons";
import type { MapArrow, MapModel, MapNode } from "./model";
import { arrowText, confidenceText, contentText, unresolvedText } from "./words";

/** One end of the arrows of a box: what it uses, or what uses it. */
function Arrows({
  title,
  arrows,
  end,
  nodes,
  onOpen,
}: {
  title: string;
  arrows: readonly MapArrow[];
  end: "source" | "target";
  nodes: ReadonlyMap<string, MapNode>;
  onOpen: (node: MapNode) => void;
}) {
  return (
    arrows.length > 0 && (
      <div className="min-w-0">
        <h3 className="text-xs font-medium text-muted">{title}</h3>
        <ul className="mt-1 space-y-0.5">
          {arrows.map((arrow) => {
            const node = nodes.get(arrow[end]);
            return (
              node && (
                <li className="flex flex-wrap items-baseline gap-x-2 text-sm" key={arrow.key}>
                  <button
                    className="max-w-full rounded py-0.5 text-left break-all text-accent underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent"
                    onClick={() => onOpen(node)}
                    type="button"
                  >
                    <bdi>{displayText(node.name)}</bdi>
                  </button>
                  <span className="text-xs text-muted">
                    {arrowText(arrow)}, {confidenceText(arrow)}
                  </span>
                </li>
              )
            );
          })}
        </ul>
      </div>
    )
  );
}

/** The same boxes and arrows as the map, all of them, as text. */
export function ListView({
  model,
  selected,
  label,
  onOpen,
}: {
  model: MapModel;
  selected: string | undefined;
  label: string;
  onOpen: (node: MapNode) => void;
}) {
  const { nodes, byKey, uses, usedBy } = useMemo(() => {
    const group = (end: "source" | "target") => {
      const groups = new Map<string, MapArrow[]>();
      for (const arrow of model.arrows) {
        const known = groups.get(arrow[end]);
        if (known) known.push(arrow);
        else groups.set(arrow[end], [arrow]);
      }
      return groups;
    };
    return {
      // Folders first, as in a file browser.
      nodes: [
        ...model.nodes.filter(({ kind }) => kind === "folder"),
        ...model.nodes.filter(({ kind }) => kind === "file"),
      ],
      byKey: new Map(model.nodes.map((node) => [node.key, node])),
      uses: group("source"),
      usedBy: group("target"),
    };
  }, [model]);

  return (
    <ul aria-label={label} className="mx-auto flex max-w-4xl flex-col gap-2 p-4">
      {nodes.map((node) => (
        <li
          className={`rounded-xl border bg-surface p-3 ${node.key === selected ? "border-accent" : "border-line"}`}
          data-list-node={node.key}
          key={node.key}
        >
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Icon
              className={node.kind === "folder" ? "text-folder" : "text-muted"}
              name={node.kind}
            />
            <h2 className="min-w-0 font-medium">
              <button
                aria-label={`${node.kind === "folder" ? "Folder" : "File"} ${displayText(node.name)}`}
                aria-pressed={node.kind === "file" ? node.key === selected : undefined}
                className="rounded text-left break-all underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent"
                data-file={node.id}
                data-node={node.key}
                onClick={() => onOpen(node)}
                type="button"
              >
                <bdi>{displayText(node.name)}</bdi>
              </button>
            </h2>
            <span className="text-xs text-muted">
              {(node.kind === "folder" || node.steps !== undefined) && contentText(node)}
              {(node.kind === "folder" || node.steps !== undefined) && node.unresolved > 0 && ", "}
              {node.unresolved > 0 && unresolvedText(node.unresolved)}
            </span>
          </div>
          {(uses.has(node.key) || usedBy.has(node.key)) && (
            <div className="mt-2 grid gap-3 sm:grid-cols-2 sm:pl-6">
              <Arrows
                arrows={uses.get(node.key) ?? []}
                end="target"
                nodes={byKey}
                onOpen={onOpen}
                title="Uses"
              />
              <Arrows
                arrows={usedBy.get(node.key) ?? []}
                end="source"
                nodes={byKey}
                onOpen={onOpen}
                title="Used by"
              />
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}
