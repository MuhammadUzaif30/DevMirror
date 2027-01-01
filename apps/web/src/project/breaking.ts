import { count } from "../analysis-text";
import type { AffectedCode, ChangeCheckResponse, FlowSummary } from "@devmirror/shared";
import { type Item, type LandKey, type ProjectMap, fileName } from "./model";

/** One part that could be affected, and why. */
export interface Affected {
  id: string;
  name: string;
  reason: string;
  /** Its shapes on the map. None: it is not there. */
  shapes: readonly string[];
  land: LandKey | undefined;
}

export interface AffectedStory {
  /** Of the flow. */
  id: string;
  title: string | undefined;
  reason: string;
  shapes: readonly string[];
}

/** What could break, and how far away it is. */
export interface Damage {
  /** The shape that was broken, and its function if only that was meant. */
  key: string;
  symbol: string | null;
  /** What to call it. */
  name: string;
  /** Steps away, without the broken shape itself. */
  items: ReadonlyMap<string, number>;
  /** Links from the nearer to the further end. */
  links: ReadonlyMap<string, number>;
  /** "Could affect 2 pages and 3 flows" */
  sentence: string;
  /** Nearest first. */
  parts: readonly Affected[];
  flows: readonly AffectedStory[];
  /** Requests that only possibly go through it. They are in no number and have no colour. */
  possible: readonly AffectedStory[];
  /** Null: nobody looked for them. */
  tests: readonly Affected[] | null;
  /** Other websites of the project, whose pages are not on this map. */
  elsewhere: readonly string[];
  /** There is more than is listed. */
  isCut: boolean;
  unaffected: string;
  /** What cannot be seen from the code, so that it may be affected, too. */
  unseen: string;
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
  for (const { key, from, to, uses: own } of links) {
    const [user, used] = [far(from), far(to)];
    // The wave goes from what is used to what uses it, not to what only comes before it.
    if (own.size === 0) continue;
    if (user === undefined || used === undefined || user <= used) continue;
    if (threads && ![...own].some((one) => threads.has(one))) continue;
    found.set(key, user);
  }
  return found;
}

const flowOf = (thread: string) => thread.split(" ")[0] ?? "";

/** The other websites that start one of these requests. */
const elsewhere = ({ starts, sites, site, siteNames }: ProjectMap, threads: ReadonlySet<string>) =>
  sites
    .filter(({ id }) => id !== site && [...threads].some((one) => starts.get(one)?.has(id)))
    .map(({ id, name }) => siteNames.get(id) ?? name);

/** The shapes of a request that turn red. */
const shapesOf = (map: ProjectMap, flow: string, hurt: ReadonlySet<string>) =>
  [...map.items.values()].flatMap(({ key, threads }) =>
    hurt.has(key) && [...threads].some((one) => flowOf(one) === flow) ? [key] : [],
  );

/** Requests that possibly go to one of these routes. */
const possiblyIn = (
  { items }: ProjectMap,
  flows: readonly FlowSummary[],
  hurt: ReadonlySet<string>,
): AffectedStory[] => {
  const routes = new Set(
    [...hurt].flatMap((key) => (items.get(key)?.land === "api" ? (items.get(key)?.ids ?? []) : [])),
  );
  return flows
    .filter(({ possibleRouteIds }) => possibleRouteIds.some((id) => routes.has(id)))
    .map(({ id }) => ({ id, title: undefined, reason: "", shapes: [] }));
};

/** In the words of the change check. */
const usesIt = (what: string, isDirect: boolean) =>
  isDirect ? `It uses ${what} directly.` : `It uses ${what}, which could be affected.`;

/** Two with the same name: then something else tells them apart. */
function tellApart<T extends { name: string }>(all: readonly T[], where: (one: T) => string): T[] {
  const names = all.map(({ name }) => name);
  return all.map((one) =>
    names.filter((name) => name === one.name).length > 1
      ? { ...one, name: `${one.name} ${where(one)}` }
      : one,
  );
}

function sentenceOf(pages: number, flows: number, parts: number): string {
  const all = [
    ...(pages > 0 ? [count(pages, "page")] : []),
    ...(flows > 0 ? [count(flows, "flow")] : []),
  ];
  if (all.length > 0) return `Could affect ${all.join(" and ")}`;
  return parts > 0 ? `Could affect ${count(parts, "part")}` : "Nothing was found that uses it";
}

const pagesIn = (map: ProjectMap, items: ReadonlyMap<string, number>) =>
  [...items.keys()].filter((key) => map.items.get(key)?.land === "pages").length;

/** Nothing is known about what is in a server that cannot be read. */
const insideOf = ({ closed }: ProjectMap) =>
  closed === null
    ? ""
    : closed.isHere
      ? ` Nor is anything inside the ${closed.name}: ${closed.why}.`
      : " Nor is anything on the server: it is not in this repository.";

/** Follows the traced requests backwards: for code that has no answer of its own. */
export function damageFrom(
  map: ProjectMap,
  item: Item,
  symbol: string | null,
  requests: readonly FlowSummary[] = [],
): Damage {
  const threads = (symbol === null ? undefined : item.functions.get(symbol)) ?? item.threads;
  const items = new Map<string, number>();
  /** The nearer part that each of them uses. */
  const uses = new Map<string, string>();

  for (const thread of threads) {
    const own = map.links.filter((link) => link.uses.has(thread));
    const near = new Map([[item.key, 0]]);
    for (let step = 1, wave = [item.key]; wave.length > 0; step += 1) {
      wave = own.flatMap(({ from, to }) => {
        if (!wave.includes(to) || near.has(from)) return [];
        near.set(from, step);
        // The shortest way counts, whichever request it is in.
        if (step < (items.get(from) ?? Infinity)) {
          items.set(from, step);
          uses.set(from, to);
        }
        return [from];
      });
    }
  }
  const name = symbol ?? (item.land === "server" ? `the ${item.name}` : item.name);
  const flows = new Set(
    items.size === 0
      ? []
      : [...threads].flatMap((one) => (one.startsWith("alone") ? [] : flowOf(one))),
  );
  const hurt = new Set([item.key, ...items.keys()]);
  const parts = [...items]
    .sort(([, a], [, b]) => a - b)
    .flatMap(([key, distance]) => {
      const one = map.items.get(key);
      const used = map.items.get(uses.get(key) ?? "");
      if (!one) return [];
      const reason = usesIt(distance === 1 ? name : (used?.name ?? name), distance === 1);
      return [{ id: key, name: one.name, reason, shapes: [key], land: one.land }];
    });

  return {
    key: item.key,
    symbol,
    name,
    items,
    links: linksOf(map, item.key, items, threads),
    sentence: sentenceOf(pagesIn(map, items), flows.size, items.size),
    parts: tellApart(parts, ({ land }) => `(${map.texts[land].name})`),
    flows: [...flows].map((id) => ({
      id,
      title: undefined,
      reason: `${name} is a part of it.`,
      shapes: shapesOf(map, id, hurt),
    })),
    possible: possiblyIn(map, requests, hurt),
    tests: null,
    elsewhere: elsewhere(map, items.size === 0 ? new Set() : threads),
    isCut: false,
    unaffected: `${count(map.items.size - hurt.size, "other part")} of this map`,
    unseen:
      "Code that uses it outside of the requests on this map is not listed here." + insideOf(map),
  };
}

/** The answer of the change check, on the shapes of this map. */
export function damageOf(map: ProjectMap, item: Item, answer: ChangeCheckResponse): Damage {
  const items = new Map<string, number>();
  const flows = new Set(answer.flows.map(({ flowId }) => flowId));
  const isIn = (threads: ReadonlySet<string>) => [...threads].some((one) => flows.has(flowOf(one)));
  const reach = (key: string, distance: number) => {
    if (key !== item.key) items.set(key, Math.min(distance, items.get(key) ?? Infinity));
  };

  const lineOf = ({ distance, path, sentence, symbol }: AffectedCode) => {
    const found = [...map.items.values()].filter((one) => one.path === path);
    // A file with routes: only those that belong to a request that could break.
    const hit = found.filter((one) => one.land !== "api" || isIn(one.threads));
    for (const { key } of hit) reach(key, distance);
    return {
      id: `${path} ${symbol ?? ""}`,
      name: symbol ?? fileName(path),
      reason: sentence,
      shapes: hit.map(({ key }) => key),
      land: hit[0]?.land,
      path,
      distance,
    };
  };
  const inFile = ({ path }: { path: string }) => `in ${fileName(path)}`;
  // The file as a whole says nothing new next to what is in it.
  const code = answer.affected.filter(
    ({ path, symbol }) =>
      symbol !== null || !answer.affected.some((one) => one.path === path && one.symbol !== null),
  );
  const affected = tellApart(code.map(lineOf), inFile);
  const tests = tellApart(answer.tests.map(lineOf), inFile);
  const isNamed = new Set([...affected, ...tests].flatMap(({ shapes }) => shapes));

  // Pages are named by their requests only.
  const reasons = new Map<string, string>();
  for (const { from, to, uses: threads } of map.links) {
    const distance = items.get(to);
    const start = map.items.get(from);
    const isStart =
      start?.land === "pages" || (start?.land === "shared" && map.items.get(to)?.land === "api");
    if (!isStart || distance === undefined || !isIn(threads)) continue;
    if (distance + 1 < (items.get(from) ?? Infinity)) reasons.set(from, to);
    reach(from, distance + 1);
  }
  const starts = [...reasons].flatMap(([key, used]) => {
    const one = map.items.get(key);
    if (!one || isNamed.has(key)) return [];
    const reason = usesIt(map.items.get(used)?.name ?? "", false);
    const distance = items.get(key) ?? 0;
    return [{ id: key, name: one.name, reason, shapes: [key], land: one.land, distance }];
  });

  const hurt = new Set([item.key, ...items.keys()]);
  const { unaffected, untraced } = answer;
  // Pages that the map does not have, such as those of another website.
  const others = new Set(
    answer.affected.flatMap(({ path, role }) =>
      role === "page" && ![...map.items.values()].some((one) => one.path === path) ? [path] : [],
    ),
  );

  return {
    key: item.key,
    symbol: answer.target.symbol,
    name: answer.target.symbol ?? item.name,
    items,
    links: linksOf(map, item.key, items),
    sentence: sentenceOf(pagesIn(map, items) + others.size, flows.size, affected.length),
    parts: [...affected, ...starts].sort(
      (a, b) =>
        a.distance - b.distance || Number(a.shapes.length === 0) - Number(b.shapes.length === 0),
    ),
    flows: answer.flows.map(({ flowId, sentence, title }) => ({
      id: flowId,
      title,
      reason: sentence,
      shapes: shapesOf(map, flowId, hurt),
    })),
    possible: answer.possibleFlows.map(({ flowId, sentence, title }) => ({
      id: flowId,
      title,
      reason: sentence,
      shapes: [],
    })),
    tests,
    elsewhere: elsewhere(
      map,
      new Set([...map.starts.keys()].filter((one) => flows.has(flowOf(one)))),
    ),
    isCut: answer.truncated,
    unaffected: `${count(unaffected.files, "other file")} and ${count(unaffected.flows, "other flow")}`,
    unseen: untraced.sentence + insideOf(map),
  };
}
