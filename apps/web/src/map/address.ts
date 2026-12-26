/**
 * Where the reader is on the map, as the address says it, so that Back, reload
 * and bookmarks work. Anything in it may have been typed by hand.
 */
import type { Lines } from "./source-text";

export interface MapAddress {
  /** The folder that is shown, "" for the whole repository. Undefined: not chosen yet. */
  within: string | undefined;
  view: "map" | "list";
  /** The selected file. */
  file: string | undefined;
  /** What a change to the selected file can reach is shown. */
  reach: boolean;
  /** Instead of the folder: the files around this one, up to so many steps away. */
  around: { file: string; steps: number } | undefined;
  /** The file whose source is open, and the lines to mark. */
  source: { file: string; lines: Lines | undefined } | undefined;
}

const ID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const PATH = new RegExp(`^/map/(${ID})$`);
const FILE = new RegExp(`^${ID}$`);
const LINES = /^([1-9]\d{0,6})(?:-([1-9]\d{0,6}))?$/;
export const MAX_STEPS = 5;

export const mapPath = (runId: string) => `/map/${runId}`;

export function mapRunId(pathname: string): string | undefined {
  return PATH.exec(pathname)?.[1];
}

function parseLines(text: string): Lines | undefined {
  const [, first, last] = LINES.exec(text) ?? [];
  const startLine = Number(first);
  const endLine = last === undefined ? startLine : Number(last);

  return first !== undefined && endLine >= startLine ? { startLine, endLine } : undefined;
}

export const formatLines = ({ startLine, endLine }: Lines) =>
  startLine === endLine ? String(startLine) : `${startLine}-${endLine}`;

export function parseAddress(search: string): MapAddress {
  const query = new URLSearchParams(search);
  const id = (name: string) => {
    const value = query.get(name);
    return value !== null && FILE.test(value) ? value : undefined;
  };
  const around = id("around");
  const source = id("source");
  const steps = Number(query.get("steps"));

  return {
    within: query.get("in") ?? undefined,
    view: query.get("view") === "list" ? "list" : "map",
    file: id("file"),
    reach: id("file") !== undefined && query.get("reach") === "1",
    around:
      around === undefined
        ? undefined
        : {
            file: around,
            steps: Number.isInteger(steps) && steps >= 1 && steps <= MAX_STEPS ? steps : 1,
          },
    source:
      source === undefined
        ? undefined
        : { file: source, lines: parseLines(query.get("line") ?? "") },
  };
}

export function formatAddress(
  runId: string,
  { within, view, file, reach, around, source }: MapAddress,
): string {
  const query = new URLSearchParams();

  if (within !== undefined) query.set("in", within);
  if (view === "list") query.set("view", view);
  if (file !== undefined) query.set("file", file);
  if (file !== undefined && reach) query.set("reach", "1");
  if (around) {
    query.set("around", around.file);
    query.set("steps", String(around.steps));
  }
  if (source) {
    query.set("source", source.file);
    if (source.lines) query.set("line", formatLines(source.lines));
  }

  const text = query.toString();
  return mapPath(runId) + (text === "" ? "" : `?${text}`);
}
