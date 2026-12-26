/**
 * Where the reader is on the map, as the address says it, so that Back, reload
 * and bookmarks work. Anything in it may have been typed by hand.
 */
export interface MapAddress {
  /** The folder that is shown, "" for the whole repository. Undefined: not chosen yet. */
  within: string | undefined;
  view: "map" | "list";
  /** The selected file. */
  file: string | undefined;
}

const ID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const PATH = new RegExp(`^/map/(${ID})$`);
const FILE = new RegExp(`^${ID}$`);

export const mapPath = (runId: string) => `/map/${runId}`;

export function mapRunId(pathname: string): string | undefined {
  return PATH.exec(pathname)?.[1];
}

export function parseAddress(search: string): MapAddress {
  const query = new URLSearchParams(search);
  const file = query.get("file") ?? "";

  return {
    within: query.get("in") ?? undefined,
    view: query.get("view") === "list" ? "list" : "map",
    file: FILE.test(file) ? file : undefined,
  };
}

export function formatAddress(runId: string, { within, view, file }: MapAddress): string {
  const query = new URLSearchParams();

  if (within !== undefined) query.set("in", within);
  if (view === "list") query.set("view", view);
  if (file !== undefined) query.set("file", file);

  const text = query.toString();
  return mapPath(runId) + (text === "" ? "" : `?${text}`);
}
