import type { AnalysisSymbol } from "@devmirror/shared";
import type { Point } from "./shape";
import type { Lines } from "./source-text";

/** On the screen, at the zoom that it opens with. */
export const RING_RADIUS = 172;
/** With the names around it. */
export const RING_ROOM = 262;
export const INNER = 158;
const MAX_PARTS = 60;
export const ORIGIN: Point = { x: 0, y: 0 };
export const DEGREE = Math.PI / 180;

const FUNCTIONS: ReadonlySet<string> = new Set(["function", "method", "class"]);
export const isFunction = ({ kind }: Pick<AnalysisSymbol, "kind">) => FUNCTIONS.has(kind);

export interface Part {
  symbol: AnalysisSymbol;
  isFunction: boolean;
  start: number;
  end: number;
}

/**
 * What a file defines, as parts of a ring: functions on the right, each as long as
 * its code, everything else thin on the left.
 */
export function ringParts(symbols: readonly AnalysisSymbol[]): Part[] {
  const sizeOf = ({ startLine, endLine }: Lines) => endLine - startLine + 1;
  // A class is there as its methods, if it has some.
  const isAround = (outer: AnalysisSymbol) =>
    outer.kind === "class" &&
    symbols.some(
      (one) =>
        one !== outer &&
        isFunction(one) &&
        one.startLine >= outer.startLine &&
        one.endLine <= outer.endLine,
    );
  const largest = [...symbols]
    .filter((symbol) => !isAround(symbol))
    .sort((a, b) => Number(isFunction(b)) - Number(isFunction(a)) || sizeOf(b) - sizeOf(a))
    .slice(0, MAX_PARTS)
    .sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);
  const functions = largest.filter(isFunction);
  const others = largest.filter((symbol) => !isFunction(symbol));

  const spread = (some: readonly AnalysisSymbol[], from: number, to: number): Part[] => {
    // A small one is still wide enough for its name.
    const sizes = some.map((symbol) => Math.sqrt(sizeOf(symbol)) + 1.2);
    const sum = sizes.reduce((all, size) => all + size, 0);
    let start = from;
    return some.map((symbol, index) => {
      const end = start + ((sizes[index] ?? 0) / sum) * (to - from);
      const part = { symbol, isFunction: isFunction(symbol), start, end };
      start = end;
      return part;
    });
  };

  if (functions.length === 0) return spread(others, 150 * DEGREE, 390 * DEGREE);
  const wide = Math.min(270, 60 + functions.length * 15);
  const thin = others.length === 0 ? 0 : Math.min(300 - wide, 14 + others.length * 5);
  return [
    ...spread(functions, (-wide / 2 + 5) * DEGREE, (wide / 2 + 5) * DEGREE),
    ...spread(others, (185 - thin / 2) * DEGREE, (185 + thin / 2) * DEGREE),
  ];
}
