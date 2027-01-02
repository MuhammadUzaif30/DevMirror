import type { Spot } from "./facts.js";
import { type Elem, type Val, HOLE, isStr, itemsOf, obj, optionsOf, truth } from "./values.js";

/** Lists of pages, as elements or as plain objects. */

export interface RouteRecord {
  path: string;
  isIndex: boolean;
  /** What is shown; null for a route that only groups others. */
  elem: Val | null;
  children: RouteRecord[];
  place: Spot | null;
}

const MAX_NESTING = 8;

function own(value: Val, name: string): Val | undefined {
  const holder = value.k === "elem" ? value.props : value;
  return holder.k === "obj" ? holder.props.get(name) : undefined;
}

const isRoute = (elem: Elem) =>
  elem.type !== null &&
  typeof elem.type !== "string" &&
  optionsOf(elem.type).some((one) => one.k === "lib" && one.chain.at(-1) === "Route");

/** The routes in a value: elements, arrays, `{isAdmin && <Route … />}`. */
export function recordsOf(value: Val | undefined, depth = 0): RouteRecord[] {
  if (!value || depth > MAX_NESTING) return [];
  switch (value.k) {
    case "any":
      return value.options.flatMap((one) => recordsOf(one, depth));
    case "arr":
      return itemsOf(value).items.flatMap((one) => recordsOf(one, depth));
    case "elem":
      if (value.type === null) return recordsOf(own(value, "children"), depth + 1);
      if (!isRoute(value)) return guarded(value, depth);
      return [recordOf(value, own(value, "children"), depth)];
    case "obj":
      if (value.tag === "child") return recordsOf(value.props.get("value"), depth);
      return value.tag === undefined &&
        (value.props.has("path") || value.props.has("element") || value.props.has("children"))
        ? [recordOf(value, own(value, "children"), depth)]
        : [];
    default:
      return [];
  }
}

/** Older apps: `<PrivateRoute path="/orders" component={Orders} />` in the list itself. */
function guarded(value: Elem, depth: number): RouteRecord[] {
  const path = own(value, "path");
  if (!path) return recordsOf(own(value, "children"), depth + 1);
  return [
    { path: textOfPath(path), isIndex: false, elem: value, children: [], place: value.place },
  ];
}

function recordOf(value: Val, children: Val | undefined, depth: number): RouteRecord {
  const path = own(value, "path");
  const index = own(value, "index");
  const place = value.k === "elem" ? value.place : null;
  const inner = recordsOf(children, depth + 1);
  return {
    path: path ? textOfPath(path) : "",
    isIndex: index !== undefined && truth(index) !== false,
    elem: shownIn(value, inner.length > 0 ? undefined : children, place),
    children: inner,
    place,
  };
}

function textOfPath(path: Val): string {
  const [first] = optionsOf(path).filter(isStr);
  const inner = path.k === "arr" ? itemsOf(path).items.find(isStr) : undefined;
  return (first ?? inner)?.v ?? HOLE;
}

/** `element={<Page />}`, `component={Page}`, `Component`, `lazy`, `render={() => <Page />}` */
function shownIn(value: Val, children: Val | undefined, place: Spot | null): Val | null {
  const element = own(value, "element");
  if (element) return element;
  for (const name of ["component", "Component"]) {
    const type = own(value, name);
    if (type) {
      const at: Spot = place ?? ["", 1, 1];
      return {
        k: "elem",
        type,
        props: obj(),
        place: at,
        key: "",
        attrs: new Map(),
        owner: value.k === "elem" ? value.owner : null,
        isRouted: true,
      };
    }
  }
  return own(value, "render") ?? children ?? null;
}

/** The address of a page from the routes that lead to it. */
export function joinRoute(base: string, chain: readonly Pick<RouteRecord, "path">[]): string {
  let path = base;
  for (const { path: part } of chain) {
    if (part === "") continue;
    path =
      part.startsWith("/") && (part.startsWith(path) || path === "")
        ? part
        : `${path.replace(/\/?\*?$/, "")}/${part.replace(/^\//, "")}`;
  }
  const clean = path.replaceAll(/\/{2,}/g, "/").replace(/(.)\/$/, "$1");
  if (clean === "*" || clean === "/*") return "*";
  return clean === "" ? "/" : clean.startsWith("/") ? clean : `/${clean}`;
}

/** Whether an address fits a pattern; undefined if it can. */
export function matchRoute(pattern: string, path: string): boolean | undefined {
  if (path === HOLE || pattern.includes(HOLE)) return undefined;
  const wanted = pattern.split("/").filter(Boolean);
  const parts = path.split("/").filter(Boolean);
  let isSure = true;
  for (const [at, one] of wanted.entries()) {
    if (one === "*") return isSure ? true : undefined;
    const part = parts[at];
    if (part === undefined) return one.endsWith("?") ? isSure : false;
    if (one.startsWith(":")) continue;
    if (part.includes(HOLE)) isSure = false;
    else if (part !== one) return false;
  }
  return parts.length > wanted.length ? false : isSure ? true : undefined;
}
