import { count } from "../analysis-text";
import type { AccessLock } from "./flows";
import { type Focus, type Item, LANDS, LAND_TEXT, type LandKey, type ProjectMap } from "./model";

/** In two or three words, for a row. Null: nothing to say. */
export function lockWords(lock: AccessLock | null): string | null {
  if (!lock) return null;
  if (lock.role !== null) return `Only ${lock.role}`;
  switch (lock.login) {
    case "required":
      return "Login needed";
    case "partly":
      return "Login for some parts";
    case "unknown":
      return "Login unknown";
    case "not_required":
      return null;
  }
}

/** "2 addresses, 1 model" */
export function amounts(items: Iterable<Item>): string {
  const byLand = new Map<LandKey, number>();
  for (const { land } of items) byLand.set(land, (byLand.get(land) ?? 0) + 1);
  const NOUNS: Record<LandKey, string> = {
    pages: "page",
    api: "address",
    controllers: "controller",
    services: "service",
    models: "model",
    shared: "shared part",
  };
  const parts = LANDS.flatMap((land) => {
    const n = byLand.get(land);
    if (n === undefined) return [];
    return n > 1 && land === "api" ? `${n} addresses` : count(n, NOUNS[land]);
  });
  return parts.length < 2
    ? (parts[0] ?? "")
    : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1) ?? ""}`;
}

/** What a shape is connected to, in one sentence. */
export function connected(map: Pick<ProjectMap, "items">, item: Item, focus: Focus): string {
  const others = [...focus.items.keys()].flatMap((key) =>
    key === item.key ? [] : (map.items.get(key) ?? []),
  );
  return others.length === 0
    ? `${item.name} takes part in no request that was found.`
    : `${item.name} works together with ${amounts(others)}.`;
}

export const landName = (land: LandKey) => LAND_TEXT[land].name;
