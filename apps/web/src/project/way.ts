import type { LandKey, ProjectMap } from "./model";

/** The way of a request through the territories that this project has. */
export function wayOf({ byLand, closed, isAsked }: ProjectMap): string {
  const has = (land: LandKey) => (byLand.get(land)?.length ?? 0) > 0;
  if (isAsked) {
    if (!has("api")) return "";
    const end =
      closed === null
        ? "Where it goes from there is not known."
        : closed.isHere
          ? `The ${closed.name} answers. ${closed.why}, so nothing is shown of what happens inside.`
          : "The server that answers is not in this repository, so nothing is shown of it.";
    return `a page asks for an address. ${end}`;
  }
  const way = [
    has("pages") ? "a page calls a route" : "it arrives at a route",
    ...(has("checks") ? ["checks can stop it"] : []),
    ...(has("controllers") ? ["a controller decides"] : []),
    ...(has("services") ? ["a service does the work"] : []),
    ...(has("models") ? ["a model keeps the data"] : []),
  ];
  return way.length === 1 ? `${way[0]}.` : `${way.slice(0, -1).join(", ")}, and ${way.at(-1)}.`;
}
