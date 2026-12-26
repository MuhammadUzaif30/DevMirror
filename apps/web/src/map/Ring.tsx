import type { AnalysisRelation, AnalysisSymbol } from "@devmirror/shared";
import { useState } from "react";
import { count, displayText } from "../analysis-text";
import type { Hue } from "./hues";
import type { Lines } from "./source-text";
import { DEGREE, INNER, ORIGIN, type Part, RING_RADIUS, ringParts } from "./ring-parts";
import { at, polar, wedgePath } from "./shape";
import { DASHES } from "./words";

/** Calls and base types between two parts of the same file. */
function chordsOf(parts: readonly Part[], relations: readonly AnalysisRelation[], fileId: string) {
  const byName = new Map(parts.map((part) => [part.symbol.qualifiedName, part]));
  return relations.flatMap(({ source, target, confidence }) => {
    if (target.kind !== "file" || target.fileId !== fileId || !target.symbol) return [];
    const from = source.symbol && byName.get(source.symbol.qualifiedName);
    const to = byName.get(target.symbol.qualifiedName);
    return from && to && from !== to ? [{ from, to, confidence }] : [];
  });
}

const middleOf = ({ start, end }: Part) => (start + end) / 2;

/**
 * The inside of the selected file, where its disc was. The details list the same as
 * text and links, so for a screen reader this is only a picture.
 */
export function Ring({
  name,
  fileId,
  hue,
  symbols,
  total,
  relations,
  hasAllRelations,
  onLines,
}: {
  name: string;
  fileId: string;
  hue: Hue;
  symbols: readonly AnalysisSymbol[];
  /** Also those that were not loaded. */
  total: number;
  relations: readonly AnalysisRelation[];
  hasAllRelations: boolean;
  onLines: (lines: Lines) => void;
}) {
  const [active, setActive] = useState<Part>();
  const parts = ringParts(symbols);
  const chords = chordsOf(parts, relations, fileId);
  const classes = parts.filter(({ symbol }) => symbol.kind === "class").length;
  const functions = parts.filter((part) => part.isFunction).length - classes;
  const contents = [
    ...(functions > 0 ? [count(functions, "function")] : []),
    ...(classes > 0 ? [classes === 1 ? "1 class" : `${classes} classes`] : []),
  ].join(", ");
  const hidden = total - parts.length;

  return (
    <g aria-hidden="true" className={`dm-ring hue-${hue} ${active ? "has-active" : ""}`}>
      <circle className="dm-ring-ground" r={INNER} />
      {chords.map(({ from, to, confidence }, index) => {
        const start = polar(ORIGIN, middleOf(from), INNER - 3);
        const end = polar(ORIGIN, middleOf(to), INNER - 5);
        const bend = 0.32;
        const near = { x: end.x * bend, y: end.y * bend };
        const angle = Math.atan2(end.y - near.y, end.x - near.x);
        return (
          <g
            className={`dm-chord ${active && (from === active || to === active) ? "is-near" : ""}`}
            key={index}
          >
            <path
              d={`M${at(start)}C${at({ x: start.x * bend, y: start.y * bend })} ${at(near)} ${at(end)}`}
              strokeDasharray={DASHES[confidence]}
            />
            {confidence === "uncertain" && (
              <text
                dominantBaseline="central"
                textAnchor="middle"
                x={(start.x + end.x) * (0.125 + 0.375 * bend)}
                y={(start.y + end.y) * (0.125 + 0.375 * bend)}
              >
                ?
              </text>
            )}
            <path
              d={`M${at(polar(end, angle + 2.6, 7))}L${at(end)}L${at(polar(end, angle - 2.6, 7))}`}
            />
          </g>
        );
      })}
      {parts.map((part) => {
        const { symbol, start, end } = part;
        const angle = middleOf(part);
        const isLeft = Math.cos(angle) < 0;
        const isNamed = (end - start) * RING_RADIUS >= 10.5 || part === active;
        const text = displayText(symbol.qualifiedName);
        return (
          <g
            className={`dm-part ${part.isFunction ? "" : "is-other"} ${part === active ? "is-near" : ""}`}
            key={symbol.id}
            onClick={() => onLines(symbol)}
            onMouseEnter={() => setActive(part)}
            onMouseLeave={() => setActive(undefined)}
          >
            <path
              d={wedgePath(
                INNER,
                part.isFunction ? RING_RADIUS : INNER + 7,
                start + Math.min(0.012, (end - start) / 6),
                end - Math.min(0.012, (end - start) / 6),
              )}
            />
            {/* Easier to hit than the part itself. */}
            <path
              d={wedgePath(INNER - 14, RING_RADIUS + 10, start, end)}
              fill="transparent"
              stroke="none"
            />
            {isNamed && (
              <text
                dominantBaseline="central"
                textAnchor={isLeft ? "end" : "start"}
                transform={`rotate(${((angle / DEGREE) % 360).toFixed(1)}) translate(${RING_RADIUS + 10} 0) rotate(${isLeft ? 180 : 0})`}
              >
                {text.length > 26 ? `${text.slice(0, 25)}…` : text}
              </text>
            )}
          </g>
        );
      })}
      <text className="dm-ring-name" textAnchor="middle" y="-3">
        {name.length > 26 ? `${name.slice(0, 25)}…` : name}
      </text>
      <text className="dm-ring-note" textAnchor="middle" y="17">
        {active
          ? `${displayText(active.symbol.qualifiedName).slice(0, 26)}, ${count(active.symbol.endLine - active.symbol.startLine + 1, "line")}`
          : `${contents || count(parts.length, "symbol")} inside`}
      </text>
      {hidden > 0 && !active && (
        <text className="dm-ring-note" textAnchor="middle" y="33">
          {hidden.toLocaleString()} more in the details
        </text>
      )}
      {!hasAllRelations && !active && (
        <text className="dm-ring-note" textAnchor="middle" y={hidden > 0 ? 49 : 33}>
          not all calls are drawn
        </text>
      )}
    </g>
  );
}
