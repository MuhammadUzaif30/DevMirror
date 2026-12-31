import type { MapNode } from "./model";

/** The names of the colors in index.css. */
export type Hue =
  "blue" | "gold" | "coral" | "teal" | "orchid" | "sky" | "lime" | "rose" | "plain" | "hub";

/** What many repositories have gets the same color in each of them. */
const USUAL: readonly [Hue, RegExp][] = [
  ["blue", /^(?:__tests__|tests?|specs?|e2e|integration|cypress)$/i],
  ["gold", /^(?:examples?|samples?|demos?|docs?|website|playground)$/i],
  ["coral", /^(?:lib|src|source|packages|apps?|server|core)$/i],
];
const OTHERS: readonly Hue[] = ["teal", "orchid", "sky", "lime", "rose"];

/**
 * A color for each folder at the top: it tells folders apart, and says nothing about
 * them. The largest get their colors first, always in the same order.
 */
export function pickHues(nodes: readonly MapNode[]): Map<string, Hue> {
  const folders = nodes
    .filter(({ kind }) => kind === "folder")
    .sort((a, b) => b.files - a.files || (a.path < b.path ? -1 : 1));
  const hues = new Map<string, Hue>();

  for (const [hue, names] of USUAL) {
    const folder = folders.find(({ name }) => names.test(name));
    if (folder) hues.set(folder.path, hue);
  }

  const used = new Set(hues.values());
  const free = [...OTHERS, ...USUAL.map(([hue]) => hue).filter((hue) => !used.has(hue))];
  folders
    .filter(({ path }) => !hues.has(path))
    .forEach(({ path }, index) => hues.set(path, free[index % free.length] ?? "plain"));

  return hues;
}

/** The color of the folder at the top that a path lies in. */
export function hueOf(hues: ReadonlyMap<string, Hue>, path: string, top: string): Hue {
  const start = top === "" ? 0 : top.length + 1;
  const end = path.indexOf("/", start);
  return hues.get(end === -1 ? path : path.slice(0, end)) ?? "plain";
}

/** How many of some paths are in each folder at the top. Colors can repeat, folders cannot. */
export function byFolder(
  all: readonly { path: string; hue: Hue }[],
  top = "",
): { folder: string; hue: Hue; count: number }[] {
  const start = top === "" ? 0 : top.length + 1;
  const found = new Map<string, { folder: string; hue: Hue; count: number }>();
  for (const { path, hue } of all) {
    const end = path.indexOf("/", start);
    const folder = end === -1 ? top : path.slice(0, end);
    const one = found.get(folder) ?? { folder, hue, count: 0 };
    one.count += 1;
    found.set(folder, one);
  }
  return [...found.values()];
}
