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
      const [start = ""] = part.split(GAP);
      if (!one.startsWith(start) && !one.includes(GAP)) return false;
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

/** The routes that can answer. More than one only if the code leaves it open. */
function answering(routes: readonly RouteFact[], method: string, path: string): RouteFact[] {
  const possible: RouteFact[] = [];
  for (const route of routes) {
    if (route.purpose === "website" || !takes(route, method)) continue;
    const isFit = fits(route.path, path);
    if (isFit === false) continue;
    if (possible.length < MAX_TARGETS) possible.push(route);
    if (isFit) break;
  }
  return possible;
}

export interface Knowledge {
  routes: readonly RouteFact[];
  /** Routes may be missing: "no matching route" would be a guess. */
  isPartial: boolean;
  /** Why there is no route at all. */
  noServer: "unsupported_backend" | "no_backend" | null;
  /** Beginnings of paths that a development server may take away. */
  renamed: readonly string[];
}

export function targetsOf(
  { routes, isPartial, noServer, renamed }: Knowledge,
  method: string,
  urls: readonly string[],
): Target[] {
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
    const found = answering(routes, method, path);
    if (found.length > 0) {
      for (const route of found) add({ route, path, gap: null, certain: found.length === 1 });
      continue;
    }

    const start = renamed.find((one) => path.startsWith(`${one}/`));
    const inner = start === undefined ? [] : answering(routes, method, path.slice(start.length));
    if (inner.length > 0) {
      for (const route of inner) add({ route, path, gap: null, certain: false });
      continue;
    }

    // `${import.meta.env.VITE_API}/users/login`: the address may already contain "/api".
    if (isOpen) {
      const ends = routes.filter(
        (route) =>
          route.purpose !== "website" && takes(route, method) && endsWith(route.path, path),
      );
      if (ends.length === 1) {
        add({ route: ends[0] as RouteFact, path, gap: null, certain: false });
        continue;
      }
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
  return (known.length > 0 ? known : all).slice(0, MAX_TARGETS);
}

function endsWith(route: string, path: string): boolean {
  const wanted = partsOf(route);
  const parts = partsOf(path);
  return (
    parts.length > 0 &&
    wanted.length > parts.length &&
    fits(wanted.slice(-parts.length).join("/"), path) === true &&
    // At least one word has to be the same.
    parts.some((part) => wanted.includes(part))
  );
}
