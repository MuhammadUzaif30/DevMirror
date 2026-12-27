import { type CSSProperties, useMemo } from "react";
import { displayText } from "../analysis-text";
import { type Corner, HEAD, PAD, SIMPLE, edgesOf, layoutOf } from "./flow-layout";
import { colorOf, fitting } from "./flow-look";
import { Shape, StepIcon } from "./FlowParts";
import { AREA_COLOR } from "./flow-stage";
import { AREA_TEXT, type Texts, placeWords } from "./flow-text";
import { type Way, journeyOf } from "./journey";

const FOOT = 18;
const ROUND = 9;
const STEP = SIMPLE.h + SIMPLE.gapY;

const yOf = ({ dy, row }: Corner) => HEAD + row * STEP + dy;

const heightOf = (rows: number) => HEAD + rows * STEP - SIMPLE.gapY + FOOT;

/** A line with soft corners. */
function lineOf(corners: readonly Corner[]): string {
  const points = corners.map((corner) => ({ x: corner.x, y: yOf(corner) }));
  return points
    .map((point, at) => {
      const [before, after] = [points[at - 1], points[at + 1]];
      if (!before) return `M${point.x} ${point.y}`;
      if (!after) return `L${point.x} ${point.y}`;
      const toward = (other: { x: number; y: number }) => {
        const far = Math.hypot(other.x - point.x, other.y - point.y) || 1;
        const by = Math.min(ROUND, far / 2) / far;
        return `${point.x + (other.x - point.x) * by} ${point.y + (other.y - point.y) * by}`;
      };
      return `L${toward(before)}Q${point.x} ${point.y} ${toward(after)}`;
    })
    .join("");
}

/**
 * The whole way in small, standing where the stage will have it: the same seven boxes stay and
 * only move when another action is pointed at.
 */
export function FlowPicture({
  way,
  texts,
  frame,
}: {
  way: Way;
  texts: Texts;
  frame: { width: number; rows: number };
}) {
  const { edges, journey, layout } = useMemo(() => {
    const own = journeyOf(way, "simple");
    const places = layoutOf(own, SIMPLE);
    return { journey: own, layout: places, edges: edgesOf(own, places) };
  }, [way]);
  const height = heightOf(layout.rows);

  return (
    <svg
      aria-hidden="true"
      className="df-picture"
      preserveAspectRatio="xMidYMin meet"
      viewBox={`-4 -4 ${frame.width + 8} ${heightOf(frame.rows) + 8}`}
    >
      <g
        className="df-picture-world"
        style={{ transform: `translate(${(frame.width - layout.width) / 2}px, 0)` }}
      >
        {layout.areas.map(({ key, w, x }) => (
          <g key={key} style={{ "--own": AREA_COLOR[key] } as CSSProperties}>
            <rect className="df-picture-area" rx={40} style={{ height, width: w, x }} />
            <text className="df-picture-head" textAnchor="middle" x={x + w / 2} y={PAD + 14}>
              {AREA_TEXT[key].name}
            </text>
          </g>
        ))}
        {edges.map(({ corners, isBack, key }) => {
          const line = lineOf(corners);
          return (
            <path
              className={`df-picture-line ${isBack ? "is-back" : ""}`}
              d={line}
              key={key + line}
            />
          );
        })}
        {[...journey.places.values()].map((place) => {
          const cell = layout.cells.get(place.key);
          if (!cell) return null;
          const { name } = placeWords(place, texts, journey.ending);
          return (
            <g
              className="df-picture-place"
              data-kind={place.kind}
              key={place.key}
              style={
                {
                  "--own": colorOf(place),
                  transform: `translate(${cell.x}px, ${HEAD + cell.row * STEP}px)`,
                } as CSSProperties
              }
            >
              {place.area === null ? (
                <>
                  <circle className="df-picture-gap" cx={cell.w / 2} cy={cell.h / 2} r={17} />
                  <text
                    className="df-picture-name"
                    fontSize={20}
                    textAnchor="middle"
                    x={cell.w / 2}
                    y={cell.h / 2 + 7}
                  >
                    ?
                  </text>
                </>
              ) : (
                <>
                  <Shape h={cell.h} kind={place.kind} w={cell.w} />
                  <g style={{ transform: `translate(20px, ${cell.h / 2 - 11}px) scale(1.4)` }}>
                    <StepIcon kind={place.kind} />
                  </g>
                  <text
                    className="df-picture-name"
                    fontSize={fitting(name, cell.w - 74, 21)}
                    x={54}
                    y={cell.h / 2 + 7}
                  >
                    {displayText(name)}
                  </text>
                </>
              )}
            </g>
          );
        })}
      </g>
    </svg>
  );
}

/** The same way for a narrow screen: one thing after the other, like words in a sentence. */
export function FlowPath({ way, texts }: { way: Way; texts: Texts }) {
  const journey = useMemo(() => journeyOf(way, "simple"), [way]);
  return (
    <ol aria-label="The path" className="df-path">
      {[...journey.places.values()].map((place) => (
        <li key={place.key} style={{ "--own": colorOf(place) } as CSSProperties}>
          <StepIcon kind={place.kind} />
          {displayText(placeWords(place, texts, journey.ending).name)}
        </li>
      ))}
    </ol>
  );
}
