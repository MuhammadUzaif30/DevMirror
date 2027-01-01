import { count } from "../analysis-text";
import type {
  AccessLock,
  CodePlace,
  CodeRole,
  FileRole,
  FlowDetail,
  LooseEnd,
  OverviewLimit,
  PageSummary,
  ProjectApp,
  ProjectOverview,
  RouteSummary,
} from "@devmirror/shared";
import { type Closed, closedOf, isEnd } from "./closed";
import { askedIn, namesOf, plainNamesOf, readable } from "./naming";
import type { ProjectData, Purpose } from "./source";

export { readable };

/**
 * The territories, in the order of a request, and beside them what is on every page. The server
 * is one of them only if nothing of it can be read: then it stands for all that is in it.
 */
export const LANDS = [
  "pages",
  "api",
  "server",
  "checks",
  "controllers",
  "services",
  "models",
  "shared",
] as const;
export type LandKey = (typeof LANDS)[number];

export interface LandText {
  name: string;
  /** For somebody who has never seen a server. */
  meaning: string;
  /** What one of them is called. */
  one: string;
  role: CodeRole;
}

export const LAND_TEXT: Record<LandKey, LandText> = {
  pages: { name: "Pages", meaning: "What people see", one: "page", role: "page" },
  api: { name: "API", meaning: "Where pages send requests", one: "route", role: "api_route" },
  server: { name: "Server", meaning: "Answers the requests", one: "server", role: "other" },
  checks: { name: "Checks", meaning: "Can stop a request", one: "check", role: "check" },
  controllers: {
    name: "Controllers",
    meaning: "Decide what happens",
    one: "file",
    role: "controller",
  },
  services: { name: "Services", meaning: "Do the detailed work", one: "file", role: "service" },
  models: { name: "Models", meaning: "What gets saved", one: "model", role: "model" },
  shared: { name: "Shared UI", meaning: "On every page", one: "part", role: "shared" },
};

/** Without a server that can be read, only the pages say which addresses there are. */
const ASKED: LandText = { ...LAND_TEXT.api, meaning: "What the pages ask for", one: "address" };

export interface Address {
  path: string;
  lock: AccessLock;
}

/** One shape in a territory. */
export interface Item {
  key: string;
  /** Of the pages, the route, the model or the shared part behind it. */
  ids: readonly string[];
  /** What it is for. Null: nobody has written it yet. */
  purpose: Purpose | null;
  /** An AI wrote its name. */
  isNamedByAi: boolean;
  land: LandKey;
  /** What it is called on the whole page. */
  name: string;
  /** The same in the code. */
  code: string;
  /** Under the name, small: its address, or what is in it. */
  detail: string;
  sentence: string;
  path: string;
  fileId: string | null;
  place: CodePlace | null;
  /** How the API finds what a user changed about it. */
  personal: { path: string; role: CodeRole };
  /** Null: it has nothing to do with logins. */
  lock: AccessLock | null;
  /** Of a page: one file can be behind several addresses. */
  addresses: readonly Address[];
  /** Names of the functions that take part in requests, and in which. */
  functions: ReadonlyMap<string, ReadonlySet<string>>;
  /** The requests that it takes part in. */
  threads: ReadonlySet<string>;
  looseEnds: readonly LooseEnd[];
}

/**
 * Two shapes next to each other in a request. That is not the same as using each other: a check
 * comes before the controller, but it works without it.
 */
export interface Link {
  key: string;
  from: string;
  to: string;
  /** The requests that go on from one to the other. None: then it is not a line of the map. */
  threads: ReadonlySet<string>;
  /** The requests in which `from` needs `to`: if that breaks, `from` could, too. */
  uses: ReadonlySet<string>;
}

export interface ProjectMap {
  items: ReadonlyMap<string, Item>;
  byLand: ReadonlyMap<LandKey, readonly Item[]>;
  /** What the territories of this project are called. */
  texts: Readonly<Record<LandKey, LandText>>;
  /** The server, if nothing of it can be read. */
  closed: Closed | null;
  /** The API is only what the pages ask for: no server was read. */
  isAsked: boolean;
  links: readonly Link[];
  /** By request: its route, its checks in the order in which they run, and its controller. */
  paths: ReadonlyMap<string, readonly string[]>;
  /** Websites that can be chosen. */
  sites: readonly ProjectApp[];
  /** By request: the websites that start it. */
  starts: ReadonlyMap<string, ReadonlySet<string>>;
  site: string | undefined;
  /** What to call each website. */
  siteNames: ReadonlyMap<string, string>;
  tests: readonly FileRole[];
  others: readonly FileRole[];
  limits: ReadonlyMap<LandKey, OverviewLimit>;
}

export const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/**
 * The websites. The one that visitors see comes first: with the most pages that nobody has to log
 * in for, then with the most pages. The API promises no order.
 */
export function sitesOf({ apps, pages }: ProjectOverview): ProjectApp[] {
  const pagesIn = (id: string) => pages.filter(({ appId }) => appId === id);
  const openIn = (id: string) =>
    pagesIn(id).filter(({ lock, path }) => lock.login === "not_required" && path !== "*").length;
  return apps
    .filter(({ kind, id }) => kind === "frontend" && pagesIn(id).length > 0)
    .sort(
      (a, b) =>
        openIn(b.id) - openIn(a.id) ||
        pagesIn(b.id).length - pagesIn(a.id).length ||
        a.folder.localeCompare(b.folder),
    );
}

/** What it takes to open one of these addresses, if they differ. */
function lockOf(addresses: readonly Address[]): AccessLock | null {
  const [first, ...others] = addresses.map(({ lock }) => lock);
  if (!first) return null;
  if (others.every(({ login, role }) => login === first.login && role === first.role)) return first;
  const all = [first, ...others];
  const roles = [...new Set(all.flatMap(({ role }) => role ?? []))];
  return {
    login: all.every(({ login }) => login === "required") ? "required" : "partly",
    role: roles.length > 0 ? roles.join(" or ") : null,
    sentence: "It depends on the URL.",
    place: null,
  };
}

/** "/doctors", or what a page answers that is shown for everything else. */
export const urlOf = (path: string) => (path === "*" ? "Any other URL" : path);

/**
 * "Patient website", if the project itself says so: by its folder or name, or because all of
 * its requests need the same role. Otherwise the name that it has.
 */
export function nameSites(
  { pages, shared, routes }: ProjectOverview,
  sites: readonly ProjectApp[],
) {
  const roles = new Set(routes.flatMap(({ lock }) => lock.role ?? []));
  const names = new Map<string, string>();
  for (const { id, name, folder } of sites) {
    const words = `${folder} ${name}`.toLowerCase().split(/[^a-z\d]+/);
    const flows = new Set(
      [...pages, ...shared].flatMap((one) => (one.appId === id ? one.flowIds : [])),
    );
    const own = new Set(
      routes.flatMap(({ lock, flowIds }) =>
        lock.role !== null && flowIds.some((flow) => flows.has(flow)) ? [lock.role] : [],
      ),
    );
    const role =
      [...roles].find((one) => words.includes(one.toLowerCase())) ??
      (own.size === 1 ? [...own][0] : undefined);
    names.set(id, role === undefined || sites.length < 2 ? name : `${readable(role)} website`);
  }
  // Two with the same name would be worse than none.
  const all = [...names.values()];
  return new Set(all).size === all.length
    ? names
    : new Map(sites.map(({ id, name }) => [id, name]));
}

/** "name, email, password and 4 more" */
function some(all: readonly string[]): string {
  const rest = all.length - 3;
  return all.slice(0, 3).join(", ") + (rest > 0 ? ` and ${rest} more` : "");
}

/** Instead of a request: a route that no page is known to use. */
const ALONE = "alone";

type Plain = Omit<Item, "threads" | "functions" | "looseEnds" | "purpose" | "isNamedByAi">;

interface Draft extends Plain {
  purpose: Purpose | null;
  isNamedByAi: boolean;
  threads: Set<string>;
  functions: Map<string, Set<string>>;
  looseEnds: LooseEnd[];
}

const purposes: Record<RouteSummary["purpose"], string> = {
  api: "",
  webhook: "Another service calls it, not a page.",
  health: "It tells other systems that the server runs.",
  website: "It answers with a text or a page.",
};

/**
 * The way of every request through its checks. What is hidden is left out, and the way goes on
 * behind it: a hidden check does not tear a request apart.
 */
export function followPaths(
  links: readonly Link[],
  paths: ReadonlyMap<string, readonly string[]>,
  isShown: (key: string) => boolean,
): Link[] {
  const all = new Map(links.map((link) => [link.key, { ...link, threads: new Set(link.threads) }]));
  for (const [thread, path] of paths) {
    const shown = path.filter(isShown);
    for (const [i, to] of shown.entries()) {
      const from = shown[i - 1];
      if (from === undefined || from === to) continue;
      const key = `${from}\0${to}`;
      const link = all.get(key) ?? { key, from, to, threads: new Set<string>(), uses: new Set() };
      link.threads.add(thread);
      all.set(key, link);
    }
  }
  return [...all.values()];
}

/** The map of one website and of all of the server. */
export function buildMap(data: ProjectData, chosen?: string): ProjectMap {
  const { overview, flows, looseEnds } = data;
  const sites = sitesOf(overview);
  const site = sites.find(({ id }) => id === chosen)?.id ?? sites[0]?.id;
  const items = new Map<string, Draft>();
  const links = new Map<
    string,
    { key: string; from: string; to: string; threads: Set<string>; uses: Set<string> }
  >();
  const paths = new Map<string, readonly string[]>();

  const names = namesOf(data);
  const old = plainNamesOf(data);
  const plain = ({ ids: [id = ""], land, name }: Plain) =>
    land === "pages" || land === "shared" ? old.page(id) : land === "api" ? old.route(id) : name;
  const purposeOf = ({ personal: { path, role }, code }: Plain) =>
    data.purposes.find(
      (one) => one.role === role && one.path === path && (one.name === null || one.name === code),
    ) ?? null;
  const add = (one: Plain) => {
    const found = items.get(one.key);
    if (found) return found;
    const draft: Draft = {
      ...one,
      purpose: purposeOf(one),
      isNamedByAi: one.ids.some((id) => names.isByAi.page(id) || names.isByAi.route(id)),
      threads: new Set(),
      functions: new Map(),
      looseEnds: [],
    };
    items.set(one.key, draft);
    return draft;
  };
  const ofFile = (land: LandKey, { path, fileId, place, role, reason }: FileRole) =>
    add({
      ids: [],
      key: `${land}:${path}`,
      land,
      name: fileName(path),
      code: fileName(path),
      detail: path.slice(0, Math.max(0, path.lastIndexOf("/"))),
      sentence: reason,
      path,
      fileId,
      place,
      personal: { path, role },
      lock: null,
      addresses: [],
    });

  // Pages: one shape for each file, as one page can have many addresses.
  const pageKeys = new Map<string, string>();
  const pages = new Map<string, PageSummary[]>();
  for (const page of overview.pages) {
    if (page.appId !== site) continue;
    const key = `pages:${page.place?.path ?? page.id}:${page.name}`;
    pageKeys.set(page.id, key);
    pages.set(key, [...(pages.get(key) ?? []), page]);
  }
  for (const [key, all] of pages) {
    const [page] = all as [PageSummary, ...PageSummary[]];
    const addresses = all.map(({ path, lock }) => ({ path, lock }));
    add({
      key,
      land: "pages",
      name: names.page(page.id),
      code: page.name,
      ids: all.map(({ id }) => id),
      detail: all.length === 1 ? urlOf(page.path) : `${all.length} URLs`,
      sentence: "",
      path: page.place?.path ?? "",
      fileId: page.place?.fileId ?? null,
      place: page.place,
      personal: { path: page.place?.path ?? page.name, role: "page" },
      lock: lockOf(addresses),
      addresses,
    });
  }

  for (const role of overview.roles) {
    if (role.role === "controller") ofFile("controllers", role);
    else if (role.role === "service") ofFile("services", role);
  }

  // Shared UI: what is on every page of the website.
  const sharedKeys = new Map<string, string>();
  for (const part of overview.shared) {
    if (part.appId !== site) continue;
    const path = part.place?.path ?? part.name;
    const key = `shared:${path}`;
    sharedKeys.set(part.id, key);
    add({
      key,
      land: "shared",
      name: names.page(part.id),
      code: part.name,
      ids: [part.id],
      detail: part.name,
      sentence: "It is on every page.",
      path,
      fileId: part.place?.fileId ?? null,
      place: part.place,
      personal: { path, role: "shared" },
      lock: null,
      addresses: [],
    });
  }
  for (const role of overview.roles) {
    if (role.role !== "check") continue;
    const item = ofFile("checks", role);
    if (role.detail !== null) item.detail = readable(role.detail);
  }

  for (const model of overview.models) {
    add({
      key: `models:${model.name}`,
      land: "models",
      name: model.name,
      code: model.name,
      ids: [model.id],
      detail: some(model.fields) || count(0, "field"),
      sentence: "",
      path: model.place.path,
      fileId: model.place.fileId,
      place: model.place,
      personal: { path: model.place.path, role: "model" },
      lock: null,
      addresses: [],
    });
  }

  /** The shape of the file that a step is in. */
  const byFile = (path: string | undefined) =>
    path === undefined
      ? undefined
      : (items.get(`controllers:${path}`) ??
        items.get(`services:${path}`) ??
        items.get(`checks:${path}`));
  const need = (from: Draft, to: Draft, thread: string) => {
    if (from === to) return undefined;
    const key = `${from.key}\0${to.key}`;
    const link = links.get(key) ?? {
      key,
      from: from.key,
      to: to.key,
      threads: new Set<string>(),
      uses: new Set<string>(),
    };
    link.uses.add(thread);
    links.set(key, link);
    from.threads.add(thread);
    to.threads.add(thread);
    return link;
  };
  /** The request goes from one to the other, because one calls the other. */
  const join = (from: Draft, to: Draft, thread: string) =>
    void need(from, to, thread)?.threads.add(thread);
  const runs = (item: Draft, name: string, thread: string) => {
    if (name === "") return;
    item.threads.add(thread);
    item.functions.set(name, (item.functions.get(name) ?? new Set()).add(thread));
  };

  const appOf = new Map(
    [...overview.pages, ...overview.shared].map(({ id, appId }) => [id, appId]),
  );
  const startedBy = new Map<string, ReadonlySet<string>>();
  const details = new Map(flows.map((flow) => [flow.id, flow]));
  for (const route of overview.routes) {
    const item = add({
      ids: [route.id],
      key: `api:${route.method} ${route.path}`,
      land: "api",
      name: names.route(route.id),
      code: `${route.method} ${route.path}`,
      detail: `${route.method} ${route.path}`,
      sentence:
        purposes[route.purpose] ||
        (route.flowIds.length > 0
          ? ""
          : route.possibleFlowIds.length > 0
            ? "A page possibly calls it, but the code does not say that for sure."
            : "No page of this project was found that calls it."),
      path: route.place.path,
      fileId: route.place.fileId,
      place: route.place,
      personal: { path: `${route.method} ${route.path}`, role: "api_route" },
      lock: route.lock,
      addresses: [],
    });
    const controller = byFile(route.controller?.place?.path);
    // A request that only possibly comes here is no line of the map, and in no number.
    const summaries = overview.flows.filter(({ id }) => route.flowIds.includes(id));
    const threads = summaries.length === 0 ? [undefined] : summaries;

    for (const flow of threads) {
      const starts = (flow ? [...flow.pageIds, ...flow.sharedIds] : []).flatMap(
        (id) => items.get(pageKeys.get(id) ?? sharedKeys.get(id) ?? "") ?? [],
      );
      const thread = `${flow?.id ?? ALONE} ${route.id}`;
      item.threads.add(thread);
      if (flow) {
        startedBy.set(
          thread,
          new Set([...flow.pageIds, ...flow.sharedIds].flatMap((id) => appOf.get(id) ?? [])),
        );
      }
      for (const start of starts) join(start, item, thread);
      // The route needs all of them. The request passes one after the other.
      const path = [item.key];
      for (const { name, place } of route.checks) {
        const check = byFile(place?.path);
        if (check) {
          need(item, check, thread);
          runs(check, name, thread);
          path.push(check.key);
        }
      }
      if (controller) {
        need(item, controller, thread);
        path.push(controller.key);
        runs(controller, route.controller?.name ?? "", thread);
      }
      paths.set(thread, path);
      const target = details
        .get(flow?.id ?? route.possibleFlowIds[0] ?? "")
        ?.targets.find(({ routeId }) => routeId === route.id);
      const used = target
        ? followSteps(target.steps, thread, { byFile, items, join, runs })
        : new Set();
      // The functions in between are not known, but what they save is.
      for (const name of route.models) {
        const model = items.get(`models:${name}`);
        if (model && controller && !used.has(name)) join(controller, model, thread);
      }
    }
  }

  // Requests that surely no route answers. They are sent all the same, so their pages are not dark.
  const isAsked = overview.routes.length === 0;
  const closed = closedOf(overview);
  const server =
    closed &&
    add({
      ids: [],
      key: "server:",
      land: "server",
      name: closed.name,
      code: closed.name,
      detail: closed.why,
      sentence: `${closed.why}.`,
      path: "",
      fileId: null,
      place: null,
      personal: { path: "server", role: "other" },
      lock: null,
      addresses: [],
    });
  for (const flow of overview.flows) {
    if (flow.routeIds.length > 0) continue;
    const starts = [...flow.pageIds, ...flow.sharedIds].flatMap(
      (id) => items.get(pageKeys.get(id) ?? sharedKeys.get(id) ?? "") ?? [],
    );
    const apps = new Set([...flow.pageIds, ...flow.sharedIds].flatMap((id) => appOf.get(id) ?? []));
    if (!isAsked) {
      startedBy.set(`${flow.id} -`, apps);
      for (const start of starts) start.threads.add(`${flow.id} -`);
      continue;
    }
    for (const { address, method, path } of askedIn(flow)) {
      const thread = `${flow.id} ${address}`;
      const item = add({
        ids: [],
        key: `api:${address}`,
        land: "api",
        name: names.asked(address),
        code: address,
        detail: path === "" ? `${method}, to an address that is not known` : address,
        // Only what is different from the others: it does not go to the server.
        sentence: isEnd(flow.gap) ? "" : (flow.gap?.sentence ?? ""),
        path: "",
        fileId: null,
        place: null,
        personal: { path: address, role: "api_route" },
        lock: null,
        addresses: [],
      });
      item.threads.add(thread);
      startedBy.set(thread, apps);
      for (const start of starts) join(start, item, thread);
      if (server && isEnd(flow.gap)) join(item, server, thread);
    }
  }

  for (const end of looseEnds) {
    const route = overview.routes.find(({ id }) => id === end.routeId);
    const flow = overview.flows.find(({ id }) => id === end.flowId);
    const starts = [end.pageId, ...(flow?.pageIds ?? []), ...(flow?.sharedIds ?? [])];
    const item =
      (route && items.get(`api:${route.method} ${route.path}`)) ??
      starts.flatMap(
        (id) => items.get(pageKeys.get(id ?? "") ?? sharedKeys.get(id ?? "") ?? "") ?? [],
      )[0];
    item?.looseEnds.push(end);
  }

  // What is in a file says more than the folder that all of them are in.
  for (const item of items.values()) {
    const inIt = some([...item.functions.keys()]);
    if (inIt !== "" && item.land !== "shared") item.detail = inIt;
  }
  tellApart([...items.values()]);

  const byLand = new Map(
    LANDS.map((land) => [
      land,
      [...items.values()]
        .filter((item) => item.land === land)
        // Most connected first: these are the main ones.
        // By the name from the code: a better name must not move a dot.
        .sort((a, b) => b.threads.size - a.threads.size || (plain(a) < plain(b) ? -1 : 1)),
    ]),
  );
  const lists = { pages: "pages", routes: "api", models: "models" } as const;

  return {
    items,
    byLand,
    texts: {
      ...LAND_TEXT,
      ...(isAsked
        ? { api: ASKED }
        : sites.length === 0
          ? { api: { ...LAND_TEXT.api, meaning: "Where requests arrive" } }
          : {}),
      ...(closed
        ? { server: { ...LAND_TEXT.server, name: closed.name, meaning: closed.why } }
        : {}),
    },
    closed,
    isAsked,
    links: followPaths([...links.values()], paths, () => true),
    paths,
    sites,
    starts: startedBy,
    site,
    siteNames: nameSites(overview, sites),
    tests: overview.roles.filter(({ role }) => role === "test"),
    others: overview.roles.filter(
      ({ role, path }) =>
        role === "other" || (role === "shared" && !items.has(`shared:${path}`) && sites.length < 2),
    ),
    limits: new Map(
      overview.limits.flatMap((limit) =>
        limit.list in lists ? [[lists[limit.list as keyof typeof lists], limit] as const] : [],
      ),
    ),
  };
}

/**
 * Files with the same name say where they are: "users.js (admin)". In different territories
 * they say what they are: "stats.js (service)". Pages and routes have their own names already.
 */
function tellApart(items: readonly Draft[]): void {
  const groups = (keyOf: (item: Draft) => string) => {
    const found = new Map<string, Draft[]>();
    for (const item of items) {
      const key = keyOf(item);
      found.set(key, [...(found.get(key) ?? []), item]);
    }
    return [...found.values()].filter((same) => same.length > 1);
  };

  for (const same of groups(({ land, name }) => `${land} ${name}`)) {
    for (const item of same) {
      const where = fileName(item.path.slice(0, Math.max(0, item.path.lastIndexOf("/"))));
      if (where !== "") item.name += ` (${where})`;
    }
  }
  for (const same of groups(({ name }) => name)) {
    for (const item of same) {
      const { role } = item.personal;
      if (role === "controller" || role === "service" || role === "check") {
        item.name += ` (${role})`;
      }
    }
  }
}

/** Joins the files of a request in the order in which they call each other. */
function followSteps(
  steps: FlowDetail["targets"][number]["steps"],
  thread: string,
  {
    byFile,
    items,
    join,
    runs,
  }: {
    byFile: (path: string | undefined) => Draft | undefined;
    items: ReadonlyMap<string, Draft>;
    join: (from: Draft, to: Draft, thread: string) => void;
    runs: (item: Draft, name: string, thread: string) => void;
  },
): Set<string> {
  const used = new Set<string>();
  /** By depth: who calls what comes next. */
  const callers: (Draft | undefined)[] = [];

  for (const step of steps) {
    const caller = callers.slice(0, step.depth).findLast((one) => one !== undefined);
    let own: Draft | undefined;

    if (step.kind === "database") {
      const name = step.name.slice(0, Math.max(0, step.name.indexOf(".")));
      const model = items.get(`models:${name}`);
      if (model && caller) {
        join(caller, model, thread);
        used.add(name);
      }
    } else if (step.kind === "service" || step.kind === "controller" || step.kind === "check") {
      own = byFile(step.place?.path);
      if (own) {
        runs(own, step.name, thread);
        if (caller) join(caller, own, thread);
      }
    }
    callers.length = step.depth;
    callers[step.depth] = own;
  }
  return used;
}

/* ------------------------------------------------------------ What lights up */

export interface Focus {
  /** Steps away from what is pointed at. */
  items: ReadonlyMap<string, number>;
  /** Links, by the nearer end. */
  links: ReadonlyMap<string, number>;
}

const shares = (a: ReadonlySet<string>, b: ReadonlySet<string>) => {
  for (const one of a) if (b.has(one)) return true;
  return false;
};

/** Shared UI is on every page: only the lines of what is meant are drawn. */
const isClear = ({ from, to }: Link, key: string) =>
  from === key || to === key || !(from.startsWith("shared:") || to.startsWith("shared:"));

/** Everything that takes part in a request together with this shape. */
export function focusOn({ items, links }: Pick<ProjectMap, "items" | "links">, key: string): Focus {
  const start = items.get(key);
  const near = new Map<string, number>(start ? [[key, 0]] : []);
  if (!start) return { items: near, links: new Map() };
  const own = links.filter(
    ({ threads, uses }) => shares(threads, start.threads) || shares(uses, start.threads),
  );
  for (let step = 0, wave = [key]; wave.length > 0; step += 1) {
    const next: string[] = [];
    for (const { from, to } of own) {
      for (const [a, b] of [
        [from, to],
        [to, from],
      ] as const) {
        if (wave.includes(a) && !near.has(b)) {
          near.set(b, step + 1);
          next.push(b);
        }
      }
    }
    wave = next;
  }
  return {
    items: near,
    links: new Map(
      own
        .filter((link) => isClear(link, key) && shares(link.threads, start.threads))
        .map(({ key: link, from, to }) => [link, Math.min(near.get(from) ?? 0, near.get(to) ?? 0)]),
    ),
  };
}

/** A whole territory: only what is directly next to it. */
export function focusOnLand(
  { items, links }: Pick<ProjectMap, "items" | "links">,
  land: LandKey,
): Focus {
  const near = new Map<string, number>();
  for (const item of items.values()) if (item.land === land) near.set(item.key, 0);
  const own = links.filter(
    ({ from, to, threads }) => threads.size > 0 && (near.get(from) === 0 || near.get(to) === 0),
  );
  for (const { from, to } of own) {
    for (const key of [from, to]) if (!near.has(key)) near.set(key, 1);
  }
  return {
    items: near,
    links: new Map(
      own
        .filter(({ from, to }) => land === "shared" || !`${from} ${to}`.includes("shared:"))
        .map(({ key }) => [key, 0]),
    ),
  };
}

/** The shape in the Overview for a step of a request: by its model, its function or its file. */
export function itemFor(
  { byLand, items }: ProjectMap,
  { kind, name, path }: { kind: string; name: string; path: string },
): Item | undefined {
  if (kind === "database") {
    const model = name.slice(0, name.indexOf("."));
    const found = byLand.get("models")?.find((item) => item.code === model);
    if (found) return found;
  }
  const own = [...items.values()].filter((item) => item.path === path);
  return (
    own.find(({ functions }) => functions.has(name)) ??
    own.find((item) => item.code === name) ??
    own[0]
  );
}

/** The requests that an item takes part in. */
export const flowsOf = ({ threads }: Item): ReadonlySet<string> =>
  new Set(
    [...threads].map((thread) => thread.slice(0, thread.indexOf(" "))).filter((id) => id !== ALONE),
  );
