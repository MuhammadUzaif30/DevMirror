import type { FlowSummary, PageSummary, RouteSummary, SharedPart } from "@devmirror/shared";
import type { ProjectData } from "./source";

/**
 * What a page, an action and a route are called. This is the only place that decides it, so that
 * the same thing has the same name on the map, in a request, in a list and in the search. A name
 * that somebody has written comes first. Without one it is built from the code by general rules.
 */
export interface Names {
  /** A page, or a part that is on every page. */
  page: (id: string) => string;
  route: (id: string) => string;
  /** What a page asks for, if no route is known for it: by its method and its path. */
  asked: (address: string) => string;
  /** A request, whoever starts it. */
  flow: (id: string) => string;
  /** What somebody does on a page, or what the page does by itself. */
  action: (flow: string, start: string) => string;
  /** An AI wrote the name: that has to be said where the thing is opened. */
  isByAi: {
    page: (id: string) => boolean;
    route: (id: string) => boolean;
    action: (flow: string, start: string) => boolean;
  };
}

/** What the names are made of. The requests in detail are not needed. */
type Known = Pick<ProjectData, "overview" | "pages" | "actions" | "routes" | "unnamed">;

const split = (name: string) =>
  name
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[\s_.-]+/)
    .filter((word) => word !== "")
    .map((word) => word.toLowerCase());

const start = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** "registerUser" as people read it: "Register user". */
export const readable = (name: string) => start(split(name).join(" "));

/** "a doctor", "an appointment", "a user" */
export const one = (name: string) => `${/^([aeio]|un(?!i))/.test(name) ? "an" : "a"} ${name}`;

/** "stories", "users" */
export const several = (name: string) =>
  /[^aeiou]y$/.test(name)
    ? `${name.slice(0, -1)}ies`
    : /(s|x|ch|sh)$/.test(name)
      ? `${name}es`
      : `${name}s`;

/** "stories" is one "story". A word that only looks like several stays. */
const single = (name: string) =>
  /(calorie|cookie|movie)s$/.test(name)
    ? name.slice(0, -1)
    : /(ss|us|is|news|series|stats|settings|analytics|details|credentials|statistics)$/.test(name)
      ? name
      : /ies$/.test(name)
        ? `${name.slice(0, -3)}y`
        : /(x|ch|sh|ss)es$/.test(name)
          ? name.slice(0, -2)
          : name.replace(/s$/, "");

const isSeveral = (name: string) => single(name) !== name;

/* ------------------------------------------------------------------- Pages */

/** Says nothing about a page: then its address says more. */
const EMPTY_WORDS = new Set([
  "index",
  "main",
  "view",
  "screen",
  "app",
  "root",
  "info",
  "content",
  "default",
  "container",
]);
/** Short, and still a word. Others with two letters are an abbreviation. */
const SHORT_WORDS = new Set([
  "my",
  "me",
  "us",
  "in",
  "on",
  "to",
  "of",
  "up",
  "by",
  "go",
  "no",
  "ai",
  "qr",
  "tv",
  "id",
  "do",
]);

const isParameter = (part: string) => /^[:*…]|\{|…/.test(part);
const partsOf = (path: string) => path.split("/").filter((part) => part !== "");

function pageName(code: string, paths: readonly string[]): string {
  // Not a name that code can have: it is shown as it is.
  if (!/^[\w$]+$/.test(code)) return code;
  if (paths.every((path) => path.endsWith("*")) || /^(not_?found|error_?404|404)/i.test(code)) {
    return "Page not found";
  }
  if (paths.includes("/")) return "Front page";
  const all = split(code);
  while (all.length > 1 && /^(page|screen|view|route|container)$/.test(all.at(-1) ?? "")) all.pop();
  const isClear =
    !all.every((word) => EMPTY_WORDS.has(word)) &&
    all.every((word) => word.length > 2 || SHORT_WORDS.has(word));
  if (isClear) return start(all.join(" "));
  if (paths.length > 1) return `${start(all.join(" "))} pages`;
  const address = partsOf(paths[0] ?? "").findLast((part) => !isParameter(part));
  return address === undefined ? start(all.join(" ")) : readable(address);
}

/** Words that people who write code use for things that everybody knows. */
const PARTS: Record<string, string> = {
  navbar: "navigation bar",
  nav: "navigation bar",
  auth: "login state",
  toast: "pop-up messages",
};

function partName(code: string): string {
  if (!/^[\w$]+$/.test(code)) return code;
  const all = split(code);
  while (
    all.length > 1 &&
    /^(provider|context|wrapper|component|container)$/.test(all.at(-1) ?? "")
  )
    all.pop();
  return start(all.map((word) => PARTS[word] ?? word).join(" "));
}

/* ------------------------------------------------------------------ Routes */

const LOGIN: Record<string, string> = {
  login: "Log in",
  signin: "Log in",
  logout: "Log out",
  signout: "Log out",
  register: "Create an account",
  signup: "Create an account",
};

/** At the end of an address, these say what is done. */
const DOING = new Set(
  (
    "accept activate add approve archive ask assign block book buy calculate cancel close complete confirm " +
    "consume create deactivate decline delete disable download edit enable estimate export follow generate import initiate invite join leave like " +
    "mark move open pause pay publish purchase refresh reject remove rename reorder reply report request resend " +
    "reset restore resume retry return save scan schedule search send share start stop submit subscribe " +
    "sync toggle track trigger unfollow unlike unsubscribe update upload verify vote"
  ).split(" "),
);
const OWN = new Set(["me", "mine", "my", "self", "own", "current"]);
const PEOPLE = new Set(["user", "users", "account", "accounts", "auth"]);

/** "PATCH /api/appointments/:id/cancel" in words: "Cancel an appointment". */
export function routeWords(
  method: string,
  path: string,
  { controller, people = [] }: { controller?: string | undefined; people?: readonly string[] } = {},
): string {
  const all = partsOf(path).filter((part, i) => i > 1 || !/^(api|rest|v\d+)$/i.test(part));
  const known = all.filter((part) => !isParameter(part));
  const last = known.at(-1);
  if (last === undefined) return "Check that the server runs";
  const words = split(last);
  const [first = ""] = words;
  const login = LOGIN[words.join("")];
  if (login !== undefined) return login;
  const before = known.at(-2);
  // "/orders/:id/status" is about an order, not about the server.
  if (
    /^(health|healthz|healthcheck|ping)$/.test(last) ||
    (before === undefined && /^(status|ready|live)$/.test(last))
  ) {
    return "Check that the server runs";
  }
  /** What the address before the last part is about. */
  const about =
    before === undefined || PEOPLE.has(before.toLowerCase())
      ? "account"
      : single(split(before).join(" "));
  if (words.length > 1 && (DOING.has(first) || /^(get|fetch|list|make|set|change)$/.test(first))) {
    return start(words.join(" "));
  }
  if (first === "webhook" || first === "webhooks") return `Hear from another service (${about})`;
  if (first === "verify" && about === "account") return "Check who is logged in";
  if (first === "checkout") return "Start a payment";
  if (words.length > 1 && first === "register" && about !== "account") {
    return `Register ${one(about)}`;
  }
  if (words.length === 1 && DOING.has(first)) return `${start(first)} ${one(about)}`;

  // "POST /auth/google"
  if (method === "POST" && about === "account" && /^o?auth$/.test(before ?? "")) {
    return `Log in with ${readable(last)}`;
  }
  const isOwn = OWN.has(first);
  const name = isOwn
    ? before === undefined
      ? "account"
      : split(before).join(" ")
    : words.join(" ");
  const isPeople = PEOPLE.has(name) || (isOwn && people.includes(name));
  const thing = isPeople && isOwn ? "account" : single(name);
  const own = (word: string) => (isOwn ? `own ${word}` : undefined);
  /** The part of the address that names one of several. */
  const isOne = all.length > 0 && isParameter(all.at(-1) ?? "");
  // "/doctors/:id/slots": the slots of one doctor.
  const parent =
    !isOwn && !isOne && all.length > 2 && isParameter(all.at(-2) ?? "") && before !== undefined
      ? ` of ${one(single(split(before).join(" ")))}`
      : "";
  // "config" alone says nothing: "google config".
  const isVague =
    /^(config|configuration|status|info|data|settings|options|code|stream|today|day|week|month|year)$/.test(
      name,
    );
  const whose = isVague && before !== undefined && about !== "account" ? `${about} ` : "";
  const isAbout = before !== undefined && about !== "account";
  if (method === "GET" && isAbout && !isOwn) {
    // "/plans/public": the word before says what they are.
    if (/^(public|active|latest|recent|featured|popular)$/.test(name) && isSeveral(before)) {
      return `List ${name} ${split(before).join(" ")}`;
    }
    // "/payments/member/:id" opens the payments, not the member.
    if (isOne && !isSeveral(name) && !isPeople && before !== "admin") {
      return `See ${split(before).join(" ")} of ${one(thing)}`;
    }
  }
  // "PATCH /messages/:id/handled"
  if (method !== "GET" && parent !== "" && words.length === 1 && /[^e]ed$/.test(name)) {
    return `Mark ${one(about)} as ${name}`;
  }
  switch (method) {
    case "GET":
    case "HEAD":
      return isOne
        ? `Open ${one(thing)}`
        : isSeveral(name) && !(isPeople && isOwn)
          ? `List ${own(name) ?? name}${parent}`
          : `See ${own(thing) ?? whose + name}${parent}`;
    case "POST":
      // Not one more of several: then the code has the better word for it.
      if (!isOwn && !isOne && !isSeveral(name) && controller !== undefined) {
        return readable(controller);
      }
      return `Add ${own(thing) ?? one(thing)}${parent}`;
    case "PUT":
    case "PATCH":
      return `Change ${own(thing) ?? (parent === "" ? one(thing) : `the ${thing}`)}${parent}`;
    case "DELETE":
      return `Delete ${own(thing) ?? one(thing)}${parent}`;
    default:
      return `Answer at ${path}`;
  }
}

/** What is different about a route. Nothing: it is the plain one of them. */
type Told = Pick<RouteSummary, "path"> & { lock: Pick<RouteSummary["lock"], "login" | "role"> };

function difference(route: Told, others: readonly Told[]): string {
  const known = (path: string) => partsOf(path).filter((part) => !isParameter(part));
  const { role } = route.lock;
  if (role !== null && others.every((other) => other === route || other.lock.role !== role)) {
    return `as ${role.toLowerCase()}`;
  }
  const own = known(route.path).find((part) =>
    others.every((other) => other === route || !known(other.path).includes(part)),
  );
  if (own === undefined || PEOPLE.has(own.toLowerCase())) return "";
  // "Open a member" is about members already.
  if (known(route.path).length === 1 && others.length > 1) return "";
  return others.some(({ lock }) => lock.role !== null) || route.lock.login === "not_required"
    ? `as ${split(own).join(" ")}`
    : split(own).join(" ");
}

/** Every address that a request without a route can go to. An empty path: it is not known. */
export function askedIn({ id, gap, method, paths, routeIds }: FlowSummary) {
  if (routeIds.length > 0) return [];
  const known = [...new Set(paths)].filter((path) => path !== "" && gap?.code !== "path_unknown");
  return known.length === 0
    ? [{ address: `${method} ${id}`, method, path: "" }]
    : known.map((path) => ({ address: `${method} ${path}`, method, path }));
}

/** Two with the same name: each says what is different about it. */
function tellApart<T>(
  all: readonly { key: string; name: string; address: string; one: T }[],
  what: (one: T, same: readonly T[]) => string,
): Map<string, string> {
  return new Map(
    all.map(({ address, key, name, one: own }) => {
      const same = all.filter((other) => other.name === name).map((other) => other.one);
      if (same.length === 1) return [key, name];
      const word = what(own, same);
      const isOnly = same.filter((other) => what(other, same) === word).length === 1;
      if (isOnly) return [key, word === "" ? name : `${name} (${word})`];
      return [key, `${name} (${address})`];
    }),
  );
}

/* ------------------------------------------------------------ All together */

/** "book an appointment", in the middle of a sentence. */
export const inside = (name: string) =>
  /^[A-Z][a-z]/.test(name) || /^A /.test(name)
    ? name.charAt(0).toLowerCase() + name.slice(1)
    : name;

const only = <T>(all: readonly T[]) => {
  const [first, ...others] = new Set(all);
  return others.length === 0 ? first : undefined;
};

/** The names, and which of them an AI wrote. */
function namePages({ overview, pages }: Known): { found: Map<string, string>; byAi: Set<string> } {
  const byAi = new Set<string>();
  // One page can have many addresses.
  const groups = new Map<string, PageSummary[]>();
  for (const page of overview.pages) {
    const key = `${page.appId} ${page.place?.path ?? page.id} ${page.name}`;
    groups.set(key, [...(groups.get(key) ?? []), page]);
  }
  const written = (all: readonly { id: string }[]) => {
    const own = pages.find(({ pageId }) => all.some(({ id }) => id === pageId));
    if (own?.writtenBy === "ai") for (const { id } of all) byAi.add(id);
    return own?.name;
  };
  const found = new Map<string, string>();
  for (const { id } of overview.apps) {
    const own = [...groups.values()].filter(([first]) => first?.appId === id);
    const names = tellApart(
      own.map((all) => ({
        key: all[0]?.id ?? "",
        name:
          written(all) ??
          pageName(
            all[0]?.name ?? "",
            all.map(({ path }) => path),
          ),
        address: all[0]?.path ?? "",
        one: all,
      })),
      () => "",
    );
    for (const all of own) {
      for (const page of all) found.set(page.id, names.get(all[0]?.id ?? "") ?? page.name);
    }
  }
  const parts: readonly SharedPart[] = overview.shared;
  for (const part of parts) found.set(part.id, written([part]) ?? partName(part.name));
  return { found, byAi };
}

function build(data: Known): Names {
  const { actions, overview, routes: written, unnamed } = data;
  const { found: pages, byAi: pagesByAi } = namePages(data);
  const labels = (flow: string) =>
    unnamed?.has(flow)
      ? []
      : actions.flatMap(({ flowId, label }) => (flowId === flow && label !== null ? [label] : []));
  const isLabelByAi = (flow: string, name: string) =>
    actions.some(
      ({ flowId, label, writtenBy }) => flowId === flow && label === name && writtenBy === "ai",
    );
  const routesByAi = new Set<string>();
  const flows = new Map(overview.flows.map((flow) => [flow.id, flow]));

  const people = overview.routes.flatMap(({ lock }) => lock.role?.toLowerCase() ?? []);
  // A route that one action uses is called like it.
  const plain = new Map(
    overview.routes.map((route) => {
      const own = written.find(({ path }) => path === `${route.method} ${route.path}`);
      const [flow, ...others] = route.flowIds;
      const isAlone =
        flow !== undefined && others.length === 0 && flows.get(flow)?.routeIds.length === 1;
      const label = isAlone ? only(labels(flow)) : undefined;
      if (own ? own.writtenBy === "ai" : label !== undefined && isLabelByAi(flow ?? "", label)) {
        routesByAi.add(route.id);
      }
      return [
        route.id,
        own?.name ??
          label ??
          (route.purpose === "website"
            ? "Open the address of the server"
            : routeWords(route.method, route.path, { controller: route.controller?.name, people })),
      ];
    }),
  );
  const routes = tellApart(
    overview.routes.map((route) => ({
      key: route.id,
      name: plain.get(route.id) ?? "",
      address: `${route.method} ${route.path}`,
      one: route,
    })),
    difference,
  );

  // Without any route, the addresses are named by the same rules.
  const asked = new Map<string, { name: string; address: string; path: string }>();
  for (const flow of overview.routes.length === 0 ? overview.flows : []) {
    for (const { address, method, path } of askedIn(flow)) {
      // Its address belongs to somebody else, or is not known: then only its name in the code.
      const isOwn = path !== "" && flow.gap?.code !== "outside_request";
      const name = isOwn ? routeWords(method, path) : readable(flow.title);
      if (!asked.has(address)) asked.set(address, { name, address: path || flow.title, path });
    }
  }
  const nobody = { login: "unknown", role: null } as const;
  const addresses = tellApart(
    [...asked].map(([key, { address, name, path }]) => ({
      key,
      name,
      address: path === "" ? address : key,
      one: { path, lock: nobody },
    })),
    difference,
  );

  const flowName = (flow: FlowSummary) => {
    const { id, routeIds, title } = flow;
    const own = labels(id);
    const [route, ...others] = routeIds;
    if (routeIds.length === 0 && overview.routes.length === 0) {
      const all = askedIn(flow).flatMap(({ address }) => addresses.get(address) ?? []);
      return only(own) ?? either([...new Set(all)]) ?? readable(title);
    }
    if (route !== undefined && others.length === 0) return routes.get(route) ?? readable(title);
    const names = [...new Set(routeIds.flatMap((one) => plain.get(one) ?? []))];
    return only(own) ?? either(names) ?? readable(title);
  };
  const requests = new Map(overview.flows.map((flow) => [flow.id, flowName(flow)]));

  const actionOf = (flow: string, begin: string) =>
    actions.find((one) => one.flowId === flow && one.startId === begin && one.label !== null) ??
    actions.find((one) => one.flowId === flow && one.startId === null && one.label !== null);
  const isFlowByAi = (flow: string) => {
    const all = flows.get(flow)?.routeIds ?? [];
    const own = only(labels(flow));
    // As in `flowName`: the route has the first word, if there is only one.
    return all.length === 1 || own === undefined
      ? all.some((id) => routesByAi.has(id))
      : isLabelByAi(flow, own);
  };

  return {
    isByAi: {
      page: (id) => pagesByAi.has(id),
      route: (id) => routesByAi.has(id),
      action: (flow, begin) => {
        const own = actionOf(flow, begin);
        const request = requests.get(flow) ?? "";
        return own === undefined || request.startsWith(`${own.label} (`)
          ? isFlowByAi(flow)
          : own.writtenBy === "ai";
      },
    },
    page: (id) => pages.get(id) ?? "A page",
    route: (id) => routes.get(id) ?? "A route",
    asked: (address) => addresses.get(address) ?? "A request",
    flow: (id) => requests.get(id) ?? "A request",
    action: (flow, begin) => {
      const label = actionOf(flow, begin)?.label;
      const request = requests.get(flow) ?? "A request";
      // Its route says which of several it is: "Cancel an appointment (admin)".
      return label == null || request.startsWith(`${label} (`) ? request : label;
    },
  };
}

/** "Cancel or complete an appointment" */
export function either(names: readonly string[]): string | undefined {
  const [first, second, ...others] = names;
  if (first === undefined || others.length > 0) return undefined;
  if (second === undefined) return first;
  const [verb = "", ...rest] = first.split(" ");
  const [other = "", ...same] = second.split(" ");
  return rest.join(" ") === same.join(" ")
    ? `${verb} or ${other.toLowerCase()} ${rest.join(" ")}`
    : `${first} or ${second.charAt(0).toLowerCase()}${second.slice(1)}`;
}

const plain = new WeakMap<ProjectData["overview"], Names>();

/** What everything is called without anybody's words: the search knows these names, too. */
export function plainNamesOf({ overview }: Pick<ProjectData, "overview">): Names {
  const names = plain.get(overview) ?? build({ overview, pages: [], actions: [], routes: [] });
  plain.set(overview, names);
  return names;
}

const known = new WeakMap<ProjectData["overview"], { from: Known; names: Names }>();

/** The names of a project. They are worked out once. */
export function namesOf(data: Known): Names {
  const before = known.get(data.overview);
  if (
    before &&
    before.from.pages === data.pages &&
    before.from.actions === data.actions &&
    before.from.routes === data.routes
  )
    return before.names;
  const names = build(data);
  known.set(data.overview, { from: data, names });
  return names;
}
