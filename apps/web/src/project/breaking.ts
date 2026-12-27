import { count } from "../analysis-text";
import type { ChangeCheckResponse } from "./flows";
import type { Item, ProjectMap } from "./model";

/** What could break, and how far away it is. */
export interface Damage {
  /** The shape that was broken, and its function if only that was meant. */
  key: string;
  symbol: string | null;
  /** Steps away, without the broken shape itself. */
  items: ReadonlyMap<string, number>;
  /** Links from the nearer to the further end. */
  links: ReadonlyMap<string, number>;
  /** Files that are on the map only as a number: tests and others. */
  files: readonly { path: string; distance: number }[];
  requests: number;
  /** Other websites of the project, whose pages are not on this map. */
  elsewhere: readonly string[];
  sentence: string;
  /** How it was found out, and what may be missing. */
  basis: string;
}

/** Of every link that leads to something that could break. */
function linksOf(
  { links }: Pick<ProjectMap, "links">,
  start: string,
  items: ReadonlyMap<string, number>,
  threads?: ReadonlySet<string>,
) {
  const found = new Map<string, number>();
  const far = (key: string) => (key === start ? 0 : items.get(key));
  for (const { key, from, to, threads: own } of links) {
    const [user, used] = [far(from), far(to)];
    // The wave goes from what is used to what uses it.
    if (user === undefined || used === undefined || user <= used) continue;
    if (threads && ![...own].some((one) => threads.has(one))) continue;
    found.set(key, user);
  }
  return found;
}

/** The other websites that start one of these requests. */
const elsewhere = ({ starts, sites, site, siteNames }: ProjectMap, threads: ReadonlySet<string>) =>
  sites
    .filter(({ id }) => id !== site && [...threads].some((one) => starts.get(one)?.has(id)))
    .map(({ id, name }) => siteNames.get(id) ?? name);

/** Follows the traced requests backwards: for code that has no answer of its own. */
export function damageFrom(map: ProjectMap, item: Item, symbol: string | null): Damage {
  const threads = (symbol === null ? undefined : item.functions.get(symbol)) ?? item.threads;
  const items = new Map<string, number>();

  for (const thread of threads) {
    const own = map.links.filter((link) => link.threads.has(thread));
    const near = new Map([[item.key, 0]]);
    for (let step = 1, wave = [item.key]; wave.length > 0; step += 1) {
      wave = own.flatMap(({ from, to }) => {
        if (!wave.includes(to) || near.has(from)) return [];
        near.set(from, step);
        return [from];
      });
    }
    // The shortest way counts, whichever request it is in.
    for (const [key, distance] of near) {
      if (key !== item.key) items.set(key, Math.min(distance, items.get(key) ?? Infinity));
    }
  }
  const flows = new Set(
    [...threads].flatMap((one) => (one.startsWith("alone") ? [] : one.split(" ")[0])),
  );
  const requests = items.size === 0 ? 0 : flows.size;

  return {
    key: item.key,
    symbol,
    items,
    links: linksOf(map, item.key, items, threads),
    files: [],
    requests,
    elsewhere: elsewhere(map, items.size === 0 ? new Set() : threads),
    sentence: sentenceOf(symbol ?? item.name, items.size, "part"),
    basis:
      "Worked out from the requests on this map. Code that uses it in another way is not included.",
  };
}

/** The answer of the change check, on the shapes of this map. */
export function damageOf(map: ProjectMap, item: Item, answer: ChangeCheckResponse): Damage {
  const items = new Map<string, number>();
  const files = new Map<string, number>();
  const flows = new Set(answer.flows.map(({ flowId }) => flowId));
  const inFlows = ({ threads }: Item) =>
    [...threads].some((one) => flows.has(one.split(" ")[0] ?? ""));
  const reach = (key: string, distance: number) => {
    if (key !== item.key) items.set(key, Math.min(distance, items.get(key) ?? Infinity));
  };

  for (const { path, distance } of [...answer.affected, ...answer.tests]) {
    const found = [...map.items.values()].filter((one) => one.path === path);
    // A file with routes: only those that belong to a request that could break.
    const hit = found.filter((one) => one.land !== "api" || inFlows(one));
    for (const { key } of hit) reach(key, distance);
    if (hit.length === 0) files.set(path, Math.min(distance, files.get(path) ?? Infinity));
  }
  // Pages are named by their requests only.
  for (const { from, to, threads } of map.links) {
    const distance = items.get(to);
    const start = map.items.get(from);
    const isStart =
      start?.land === "pages" || (start?.land === "shared" && map.items.get(to)?.land === "api");
    if (
      isStart &&
      distance !== undefined &&
      [...threads].some((one) => flows.has(one.split(" ")[0] ?? ""))
    ) {
      reach(from, distance + 1);
    }
  }

  const paths = new Set(answer.affected.map(({ path }) => path));
  return {
    key: item.key,
    symbol: answer.target.symbol,
    items,
    links: linksOf(map, item.key, items),
    files: [...files].map(([path, distance]) => ({ path, distance })),
    requests: flows.size,
    elsewhere: elsewhere(
      map,
      new Set([...map.starts.keys()].filter((one) => flows.has(one.split(" ")[0] ?? ""))),
    ),
    sentence: sentenceOf(answer.target.symbol ?? item.name, paths.size, "file", flows.size),
    basis: [
      answer.unaffected.sentence,
      answer.untraced.sentence,
      ...(answer.truncated ? ["The list was cut: there can be more."] : []),
    ].join(" "),
  };
}

function sentenceOf(name: string, n: number, noun: string, requests = 0): string {
  if (n === 0 && requests === 0) return `Nothing was found that could break with ${name}`;
  return `${name} could break ${count(n, noun)}${requests > 0 ? ` and ${count(requests, "request")}` : ""}`;
}
