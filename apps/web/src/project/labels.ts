import { LANDS, type ProjectMap, flowsOf } from "./model";

/** In one territory, however large it is. The map shows fewer: those that have room. */
const MOST = 8;

/**
 * Which dots are named all the time, the most important one first. It follows only from the
 * code: where the app is entered, then how many requests stop working without the part, then
 * how many parts it is directly connected to. Equal ones go by name, so it is always the same.
 *
 * Every territory gets its first name before one gets a second, and at least half of the dots
 * of a territory stay without: they are named when somebody points at them.
 */
export function importantOf(
  { byLand, links }: Pick<ProjectMap, "byLand" | "links">,
  /** Files that the analysis says to read first. */
  startHere: ReadonlySet<string>,
): ReadonlyMap<string, number> {
  const joined = new Map<string, number>();
  for (const { from, to } of links) {
    for (const key of [from, to]) joined.set(key, (joined.get(key) ?? 0) + 1);
  }
  // A server alone: nobody starts a request, and what most routes need is still important.
  const isAlone = [...byLand.values()].every((items) =>
    items.every((item) => flowsOf(item).size === 0),
  );
  const ranks = new Map<string, number>();
  for (const [at, land] of LANDS.entries()) {
    // Its territory has the same name already.
    if (land === "server") continue;
    const items = byLand.get(land) ?? [];
    const best = items
      .map((item) => ({
        key: item.key,
        // The file of a route says where it is registered, not that it is the way in.
        isEntry:
          item.addresses.some(({ path }) => path === "/") ||
          (land !== "api" && startHere.has(item.path)),
        requests: isAlone ? item.threads.size : flowsOf(item).size,
        parts: joined.get(item.key) ?? 0,
      }))
      .filter(({ isEntry, requests }) => isEntry || requests > 0)
      .sort(
        (a, b) =>
          Number(b.isEntry) - Number(a.isEntry) ||
          b.requests - a.requests ||
          b.parts - a.parts ||
          // Not by the name: a better one must not change which dots have one.
          (a.key < b.key ? -1 : 1),
      );
    // Shared UI stands beside the requests: one name is enough, and it comes last.
    const most = land === "shared" ? 1 : Math.min(MOST, Math.max(1, Math.floor(items.length / 2)));
    for (const [round, { key }] of best.slice(0, most).entries()) {
      ranks.set(key, (land === "shared" ? MOST : round) * LANDS.length + at);
    }
  }
  return ranks;
}
