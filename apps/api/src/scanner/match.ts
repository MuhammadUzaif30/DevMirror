import type { RouteFact } from "./facts.js";
import { HOLE } from "./values.js";
import type { Target } from "./web.js";

/** Finds the route that answers a request, the way Express does: the first one that fits. */

const MAX_TARGETS = 8;
const GAP = "…";

interface Address {
  path: string;
  /** The server is one that the code names, but not this machine. */
  isElsewhere: boolean;
  /** The part before the path is only known when the app runs. */
  isOpen: boolean;
}

/** `http://localhost:3000/api/x?y=1` and `…/api/x` are both `/api/x`. */
export function readUrl(url: string): Address | null {
  const text = url.replace(/\s/g, "");
  const origin = /^([a-z][a-z\d+.-]*:)?\/\/([^/?#]*)/i.exec(text);
  let rest = text;
  let isElsewhere = false;
  let isOpen = false;

  if (origin) {
    const host = origin[2] ?? "";
    rest = text.slice(origin[0].length);
    isElsewhere =
      !/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:|$)/i.test(host) && !host.startsWith(HOLE);
    isOpen = host.startsWith(HOLE);
  } else if (text.startsWith(HOLE)) {
    rest = text.slice(1);
    isOpen = true;
    if (!rest.startsWith("/")) return null;
  }

  const [path = ""] = rest.split(/[?#]/);
  const clean = `/${path}`
    .replaceAll(HOLE, GAP)
    .replace(/\/{2,}/g, "/")
    .replace(/(.)\/$/, "$1");
  return /[\p{L}\p{N}]/u.test(clean) || clean === "/" ? { path: clean, isElsewhere, isOpen } : null;
}

const partsOf = (path: string) => path.split("/").filter(Boolean);

/** The ways to write a part of a route: in Express 4, `users?` is `users` and `user`. */
function written(part: string): string[] {
  const text = part.toLowerCase();
  const at = text.indexOf("?");
  if (at < 1) return [text];
  const rest = text.slice(at + 1);
  return [text.slice(0, at) + rest, text.slice(0, at - 1) + rest];
}

/** `…-report` can be `sales-report`, but never `sales-list`. */
function canBe(part: string, name: string): boolean {
  const pieces = part.toLowerCase().split(GAP);
  const [start = "", end = ""] = [pieces[0], pieces.at(-1)];
  return name.startsWith(start) && name.endsWith(end) && name.length >= start.length + end.length;
}

/** Undefined: it can fit, depending on a value that is only known when the app runs. */
function fits(route: string, path: string): boolean | undefined {
  const wanted = partsOf(route);
  const parts = partsOf(path);
  let isSure = true;

  for (const [at, one] of wanted.entries()) {
    if (/^(\*|\/?\{?\*)/.test(one)) return isSure ? true : undefined;
    const part = parts[at];
    if (part === undefined) {
      if ((one.startsWith(":") && one.endsWith("?")) || one.startsWith("{")) continue;
      return false;
    }
    if (/^:\w+\??$/.test(one)) continue;
    // `:id(\\d+)` and `:name.pdf` take some values only.
    if (one.startsWith(":")) {
      isSure = false;
      continue;
    }
    if (one.includes(GAP) || part.includes(GAP)) {
      if (!one.includes(GAP) && !written(one).some((name) => canBe(part, name))) return false;
      if (!part.includes(GAP) && !canBe(one, part.toLowerCase())) return false;
      isSure = false;
    } else if (!written(one).includes(part.toLowerCase())) {
      return false;
    }
  }

  return parts.length > wanted.length ? false : isSure ? true : undefined;
}

const takes = (route: RouteFact, method: string) =>
  route.method === method ||
  route.method === "ALL" ||
  method === "ANY" ||
  (method === "HEAD" && route.method === "GET");

/** With a method that is not known, a route for GET does not keep the others from answering. */
const isLast = (route: RouteFact, method: string) => method !== "ANY" || route.method === "ALL";

/**
 * The routes that can answer, in their order. More than one only if the code
 * leaves it open. `isSure`: it is one route, and it fits whatever the unknown
 * values are. A single route that only can fit is still only possible.
 */
function answering(
  { routes, serverOf }: Pick<Knowledge, "routes" | "serverOf">,
  method: string,
  path: string,
): { possible: RouteFact[]; isSure: boolean } {
  const possible: RouteFact[] = [];
  /** Servers that surely answer. Nothing says which of several is asked. */
  const over = new Set<number | undefined>();
  for (const route of routes) {
    const server = serverOf.get(route.key);
    if (route.purpose === "website" || over.has(server) || !takes(route, method)) continue;
    const isFit = fits(route.path, path);
    if (isFit === false) continue;
    possible.push(route);
    if (isFit && isLast(route, method)) over.add(server);
  }
  return { possible, isSure: possible.length === 1 && over.size === 1 };
}

export interface Knowledge {
  routes: readonly RouteFact[];
  /** By the key of the route. */
  serverOf: ReadonlyMap<string, number>;
  /** Routes may be missing: "no matching route" would be a guess. */
  isPartial: boolean;
  /** Why there is no route at all. */
  noServer: "unsupported_backend" | "no_backend" | null;
  /** Beginnings of paths that a development server may take away. */
  renamed: readonly string[];
}

export function targetsOf(knowledge: Knowledge, method: string, urls: readonly string[]): Target[] {
  const { isPartial, noServer, renamed } = knowledge;
  const targets = new Map<string, Target>();
  const add = (target: Target) => {
    const known = targets.get(`${target.path}|${target.route?.key ?? ""}`);
    if (!known) targets.set(`${target.path}|${target.route?.key ?? ""}`, target);
    else known.certain ||= target.certain;
  };

  for (const url of urls) {
    const address = readUrl(url);
    if (!address) {
      add({ route: null, path: "", gap: "path_unknown", certain: false });
      continue;
    }
    const { path, isElsewhere, isOpen } = address;
    if (noServer) {
      add({ route: null, path, gap: isElsewhere ? "outside_request" : noServer, certain: !isOpen });
      continue;
    }
    const { possible, isSure } = answering(knowledge, method, path);
    const longer = isOpen ? endingWith(knowledge, method, path, possible.length === 0) : [];
    if (possible.length > 0) {
      // Another machine can have the same path: nothing says that it is this server.
      const certain = isSure && !isElsewhere;
      for (const route of possible) add({ route, path, gap: null, certain });
      for (const route of longer) add({ route, path, gap: null, certain: false });
      continue;
    }

    const start = renamed.find((one) => path.startsWith(`${one}/`));
    const inner =
      start === undefined ? [] : answering(knowledge, method, path.slice(start.length)).possible;
    if (inner.length > 0) {
      for (const route of inner) add({ route, path, gap: null, certain: false });
      continue;
    }

    if (longer.length > 0) {
      for (const route of longer) add({ route, path, gap: null, certain: false });
      continue;
    }

    add({
      route: null,
      path,
      gap: isElsewhere ? "outside_request" : isPartial ? "dynamic_code" : "no_matching_route",
      certain: !isOpen && !isElsewhere,
    });
  }

  const all = [...targets.values()];
  // One of the ways to write the address is unknown, another one says where it goes.
  const known = all.filter(({ gap }) => gap !== "path_unknown");
  const found = known.length > 0 ? known : all;
  // One of several is never the answer.
  if (found.length > 1) for (const target of found) target.certain = false;
  const [next] = found.slice(MAX_TARGETS - 1);
  // The rest is not listed, but said to be there: those routes are not without a request.
  return found.length > MAX_TARGETS && next
    ? [
        ...found.slice(0, MAX_TARGETS - 1),
        { route: null, path: next.path, gap: "limit_reached", certain: false },
      ]
    : found;
}

/**
 * `${import.meta.env.VITE_API}/users/login`: the address may already contain "/api".
 * `isLoose`: also the routes that only can end like it.
 */
function endingWith(
  { routes, serverOf }: Pick<Knowledge, "routes" | "serverOf">,
  method: string,
  path: string,
  isLoose: boolean,
): RouteFact[] {
  const parts = partsOf(path);
  const found: RouteFact[] = [];
  /** Beginnings after which a route surely answers: Express never comes to the next one. */
  const over = new Set<string>();

  for (const route of routes) {
    const wanted = partsOf(route.path);
    if (route.purpose === "website" || !takes(route, method)) continue;
    if (parts.length === 0 || wanted.length <= parts.length) continue;
    const end = wanted.slice(-parts.length);
    const beginning = [serverOf.get(route.key), ...wanted.slice(0, -parts.length)].join("/");
    // At least one word has to be the same: `/answer/:id` does not end with "/answer".
    if (over.has(beginning) || !parts.some((part) => end.includes(part))) continue;
    const isFit = fits(end.join("/"), path);
    if (isFit === true || (isLoose && isFit === undefined)) found.push(route);
    if (isFit && isLast(route, method)) over.add(beginning);
  }

  return found;
}
