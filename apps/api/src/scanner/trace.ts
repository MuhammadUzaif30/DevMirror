import { type BuildSettings, isBuildSettings, readBuildSettings } from "./aliases.js";
import { Browser } from "./browser.js";
import { installBuiltins } from "./builtins.js";
import { claimsOf, namesOf } from "./claims.js";
import type { Code } from "./code.js";
import { type ConfigReader, folderOf, readConfigs } from "./configs.js";
import { Backend, type FoundRoute } from "./express.js";
import { FACT_LIMITS, emptyFacts } from "./factcheck.js";
import type {
  AppFact,
  FlowFact,
  FlowFacts,
  GapCode,
  ReasonFact,
  RouteFact,
  Spot,
} from "./facts.js";
import { appKey, flowKey } from "./keys.js";
import { type FileLinks, filesUsedBy, readLinks, usesOf } from "./links.js";
import { Machine, type Resolved } from "./machine.js";
import { beginningsOf, type Knowledge, targetsOf } from "./match.js";
import { createModuleResolver } from "./modules.js";
import {
  type Technologies,
  appFolder,
  appName,
  packageOf,
  readTechnologies,
  testReason,
} from "./project.js";
import { React } from "./react.js";
import { rolesOf } from "./roles.js";
import { type Request, clientsOf, requestsIn } from "./strays.js";
import { HOLE, type Obj, UNDEF } from "./values.js";
import { type Website, Walk } from "./web.js";

/** From the code of a repository to the facts about its pages, routes and requests. */

/** Steps of the machine for loading one file with everything it needs. */
const LOAD_STEPS = 1_000_000;

export interface TraceInput {
  /** Every file of the repository. */
  paths: readonly string[];
  /** package.json, tsconfig.json and what they extend. */
  configs: ReadonlyMap<string, Buffer>;
  /** Files that list the packages of other languages. */
  manifests: ReadonlyMap<string, string>;
  /** Files with code, also those whose code was left out. */
  sources: readonly string[];
  /** The code of one of them. */
  code(path: string): Code[] | null;
  /** Code was left out because there is too much of it. */
  isCut: boolean;
  /** Nothing is too large: there was no time to read all files. */
  isUnread?: boolean;
  /** Whether the time is over, or this part of it. */
  isLate(part?: number): boolean;
}

type Resolve = (from: string, module: string) => Resolved;

export function traceProject(input: TraceInput): FlowFacts {
  const configs = readConfigs(new Map(input.configs));
  const technologies = readTechnologies(
    configs.packages,
    (path) => input.configs.get(path)?.toString("utf8") ?? null,
    input.manifests,
  );
  const files = new Files(input, configs);
  const isOther = technologies.website !== null && !files.hasReactEntry();
  const servers = traceServers(files, configs, input);

  // Not everything was read: what is missing here may be in the rest.
  const isShort = input.isCut || input.isLate();
  const short: ReasonFact[] = isShort ? [{ code: "limit_reached", detail: cutBy(input) }] : [];

  if (isOther && servers.apps.length === 0) {
    return nothing("unsupported", technologies, [
      { code: "unsupported_framework", detail: technologies.website ?? "" },
      ...short,
    ]);
  }

  const entries = isOther ? [] : files.reactEntries();

  if (entries.length === 0 && servers.apps.length === 0) {
    const server = technologies.server;
    if (input.sources.length === 0) return nothing("empty", technologies, []);
    return nothing(isShort && !server ? "partial" : "unsupported", technologies, [
      ...(server ? [{ code: "unsupported_framework" as const, detail: server.language }] : []),
      ...short,
    ]);
  }

  return new Assembly(input, configs, technologies, files, servers).run(entries, isOther);
}

const cutBy = ({ isUnread }: TraceInput) => (isUnread ? "time" : "code");

function nothing(
  state: "unsupported" | "empty" | "partial",
  { evidence }: Technologies,
  reasons: ReasonFact[],
): FlowFacts {
  return emptyFacts({ state, reasons, evidence, apps: [] });
}

/* ------------------------------------------------------------------- Files */

interface Entry {
  path: string;
  folder: string;
}

class Files {
  readonly links = new Map<string, FileLinks>();
  readonly clients = new Map<string, Map<string, string>>();
  readonly tests = new Set<string>();
  readonly settings: BuildSettings[] = [];
  readonly resolve: Resolve;

  constructor(
    readonly input: TraceInput,
    readonly configs: ConfigReader,
  ) {
    const positions = new Map(input.paths.map((path, at) => [path, at]));
    const resolver = createModuleResolver([...input.paths], configs, input.isLate);
    const plain = (from: string, module: string): Resolved => {
      const at = positions.get(from);
      if (at === undefined) return null;
      const target = resolver(at, module);
      if ("files" in target) {
        const path = input.paths[target.files[0] as number];
        return path === undefined ? null : { path };
      }
      return "package" in target ? { pkg: target.package.replace(/^node:/, "") } : null;
    };

    for (const path of input.sources) {
      if (input.isLate()) break;
      const code = input.code(path);
      if (!code) continue;
      const links = readLinks(code);
      this.links.set(path, links);
      this.clients.set(path, clientsOf(code, links));
      if (testReason(path, links.loads.keys())) this.tests.add(path);
      if (isBuildSettings(path)) this.settings.push(readBuildSettings(path, code));
    }

    this.settings.sort((a, b) => b.folder.length - a.folder.length);
    const known = new Map<string, Resolved>();
    this.resolve = (from, module) => {
      const key = `${from}\0${module}`;
      const before = known.get(key);
      if (before !== undefined) return before;
      const target = this.#alias(from, module, plain) ?? plain(from, module);
      if (known.size < 200_000) known.set(key, target);
      return target;
    };
  }

  #alias(from: string, module: string, plain: Resolve): Resolved {
    if (module.startsWith(".")) return null;
    for (const { folder, aliases } of this.settings) {
      if (folder !== "" && !from.startsWith(`${folder}/`)) continue;
      for (const { name, target } of aliases) {
        if (module !== name && !module.startsWith(`${name}/`)) continue;
        const up = "../".repeat(folderOf(from) === "" ? 0 : folderOf(from).split("/").length);
        const found = plain(from, `./${up}${target}${module.slice(name.length)}`);
        if (found) return found;
      }
    }
    return null;
  }

  /** Files that put a React app into a page, one for each package. */
  reactEntries(): Entry[] {
    const best = new Map<string, string>();
    const rank = (path: string) =>
      (/(^|\/)(main|index)\.[jt]sx?$/.test(path) ? 0 : 100) + path.split("/").length;
    for (const [path, { calls, loads }] of this.links) {
      if (this.tests.has(path)) continue;
      const isEntry =
        ["react-dom", "react-dom/client"].some((name) => loads.has(name)) &&
        ["createRoot", "hydrateRoot", "render", "hydrate"].some((name) => calls.has(name));
      if (!isEntry) continue;
      const folder = appFolder(this.configs.packages, path);
      const known = best.get(folder);
      if (known === undefined || rank(path) < rank(known)) best.set(folder, path);
    }
    return [...best]
      .map(([folder, path]) => ({ folder, path }))
      .sort((a, b) => (a.folder < b.folder ? -1 : 1));
  }

  hasReactEntry = () => this.reactEntries().length > 0;

  /** These files, and everything that they load. */
  reachedFrom(from: readonly string[]): Set<string> {
    const seen = new Set(from);
    for (const path of seen) {
      for (const module of this.links.get(path)?.loads.keys() ?? []) {
        const target = this.resolve(path, module);
        if (target && "path" in target) seen.add(target.path);
      }
    }
    return seen;
  }

  /** Files with one of these packages, and all files that lead to them. */
  leadingTo(packages: readonly string[]): string[] {
    const users = new Map<string, string[]>();
    const seen = new Set<string>();
    for (const [path, { loads }] of this.links) {
      if (this.tests.has(path)) continue;
      if (packages.some((name) => loads.has(name))) seen.add(path);
      for (const module of loads.keys()) {
        const target = this.resolve(path, module);
        if (!target || !("path" in target)) continue;
        const list = users.get(target.path);
        if (list) list.push(path);
        else users.set(target.path, [path]);
      }
    }
    for (const path of seen) for (const user of users.get(path) ?? []) seen.add(user);
    // Those that nothing loads come first: an app starts there.
    return [...seen].sort(
      (a, b) => Number(users.has(a)) - Number(users.has(b)) || (a < b ? -1 : 1),
    );
  }
}

/* ----------------------------------------------------------------- Servers */

interface Servers {
  host: Backend;
  machine: Machine;
  apps: { folder: string; place: Spot; routes: FoundRoute[] }[];
  isCut: boolean;
}

function traceServers(files: Files, configs: ConfigReader, input: TraceInput): Servers {
  const isFive = [...configs.packages.values()].some(({ dependencies }) =>
    /^\D*5/.test(dependencies.get("express") ?? ""),
  );
  const host = new Backend(isFive);
  const machine = new Machine(
    { code: (path) => input.code(path), resolve: files.resolve },
    host,
    input.isLate,
  );
  installBuiltins(machine);
  host.start(machine);
  /** One file after the other: all of them at once can be too much. */
  function* code(
    isMeant: (path: string) => boolean = () => true,
  ): Generator<readonly [string, readonly Code[]]> {
    for (const path of input.sources) {
      if (input.isLate()) return;
      if (!isMeant(path)) continue;
      const own = files.tests.has(path) ? null : input.code(path);
      if (own) yield [path, own];
    }
  }
  host.claims = claimsOf(code());
  // `window` and a polyfill of the website make no names for the server.
  const website = files.reachedFrom(files.reactEntries().map(({ path }) => path));
  const server = files.reachedFrom(files.leadingTo(["express", "mongoose"]));
  const names = namesOf(code((path) => server.has(path) || !website.has(path)));
  // Something that could not be read can make a name as well.
  if (!input.isCut && !input.isLate()) Object.assign(host, names);
  let isCut = false;

  for (const path of files.leadingTo(["express", "mongoose"])) {
    isCut = machine.attempt(LOAD_STEPS, () => machine.load(path)).isOver || isCut;
  }

  // An app that is made twice, for example by a script, is still one app.
  const apps = new Map<string, Servers["apps"][number]>();
  for (const app of host.mainApps as Obj[]) {
    const place = app.data.place as Spot;
    const routes = host.routesOf(app);
    const known = apps.get(place.join(":"));
    if (!known || known.routes.length < routes.length) {
      apps.set(place.join(":"), { folder: appFolder(configs.packages, place[0]), place, routes });
    }
  }

  const all = [...apps.values()];
  const used = all.filter(({ routes }) => routes.length > 0);
  return { host, machine, apps: used.length > 0 ? used : all, isCut };
}

/* ---------------------------------------------------------------- Assembly */

class Assembly {
  readonly #flows: FlowFact[] = [];
  readonly #websites: Website[] = [];
  readonly #apps: AppFact[] = [];
  readonly #routes: RouteFact[] = [];
  /** Which `express()` a route belongs to: one folder can have several. */
  readonly #serverOf = new Map<string, number>();
  readonly #cut = new Set<string>();
  #untraced = 0;

  constructor(
    readonly input: TraceInput,
    readonly configs: ConfigReader,
    readonly technologies: Technologies,
    readonly files: Files,
    readonly servers: Servers,
  ) {}

  run(entries: readonly Entry[], isOther: boolean): FlowFacts {
    const { servers, technologies, input } = this;
    if (input.isCut) this.#cut.add(cutBy(input));
    if (servers.isCut) this.#cut.add("code");
    this.#server();

    const { server } = technologies;
    const hasServer = this.#apps.length > 0;
    const noServer: Knowledge["noServer"] = hasServer
      ? null
      : server
        ? "unsupported_backend"
        : "no_backend";

    if (server) {
      this.#apps.push({
        key: appKey("backend", server.folder),
        kind: "backend",
        name: appName(this.configs.packages, server.folder),
        folder: server.folder,
        technologies: server.technologies,
        supported: false,
        entry: null,
        list: null,
      });
    }

    const knowledge: Knowledge = {
      routes: this.#routes,
      serverOf: this.#serverOf,
      isPartial:
        servers.host.hasUnknownRoutes || this.#cut.size > 0 || (hasServer && server !== null),
      noServer,
      renamed: this.files.settings.flatMap(({ rewrites }) => rewrites),
    };
    for (const entry of entries) this.#website(entry, knowledge);
    this.#strays(entries, knowledge);
    this.#apps.sort((a, b) => (a.folder < b.folder ? -1 : a.folder > b.folder ? 1 : 0));

    const reasons: ReasonFact[] = [];
    if (isOther) {
      reasons.push({ code: "unsupported_framework", detail: technologies.website ?? "" });
    }
    if (server) reasons.push({ code: "unsupported_backend", detail: server.language });
    else if (noServer) reasons.push({ code: noServer, detail: "" });

    return this.#facts(reasons, entries);
  }

  #server(): void {
    const { host, machine, apps } = this.servers;
    const seen = new Map<string, number>();
    const folders = new Map<string, Spot>();
    for (const [server, { folder, place, routes }] of apps.entries()) {
      const key = appKey("backend", folder);
      if (!folders.has(folder)) folders.set(folder, place);
      for (const found of routes) {
        if (this.#routes.length >= FACT_LIMITS.routes) break;
        const id = `${key} ${found.method} ${found.path}`;
        const nth = seen.get(id) ?? 0;
        seen.set(id, nth + 1);
        const route = host.trace(found, key, nth);
        this.#routes.push(route);
        this.#serverOf.set(route.key, server);
      }
    }

    const hasModels = host.models.size > 0;
    for (const [folder, entry] of folders) {
      this.#apps.push({
        key: appKey("backend", folder),
        kind: "backend",
        name: appName(this.configs.packages, folder),
        folder,
        technologies: hasModels ? ["Express", "Mongoose"] : ["Express"],
        supported: true,
        entry,
        list: null,
      });
    }
    this.#untraced += machine.untraced.size;
  }

  #website({ path, folder }: Entry, knowledge: Knowledge): void {
    const { input, files, servers } = this;
    const key = appKey("frontend", folder);
    const browser = new Browser();
    const react = new React(browser);
    const machine = new Machine(
      { code: (file) => input.code(file), resolve: files.resolve },
      react,
      input.isLate,
    );
    machine.keepsSteps = false;
    installBuiltins(machine);
    react.start(machine);
    if (machine.attempt(LOAD_STEPS, () => machine.load(path)).isOver) this.#cut.add("code");
    let beginnings: ReadonlyMap<string, string> = new Map();
    const website = new Walk(browser, react, key, {
      learn: (sent) => {
        beginnings = beginningsOf(knowledge, sent, input.isLate);
      },
      targets: (method, urls) => targetsOf({ ...knowledge, beginnings }, method, urls),
      body: (ending) => servers.host.bodies.get(ending) ?? UNDEF,
      never: (route, proofs) => servers.host.neverEnding(route, proofs),
    }).run();
    if (website.isCut) this.#cut.add("code");
    this.#websites.push(website);
    this.#flows.push(...website.flows);
    this.#untraced += machine.untraced.size;
    this.#apps.push({
      key,
      kind: "frontend",
      name: appName(this.configs.packages, folder),
      folder,
      technologies: ["React"],
      supported: true,
      entry: website.entry,
      list: website.list,
    });
  }

  /** Requests in the code of a website that no page was seen to start. */
  #strays(entries: readonly Entry[], knowledge: Knowledge): void {
    const known = new Set(this.#flows.map(({ place }) => `${place[0]}:${place[1]}`));
    const reached = this.files.reachedFrom(entries.map(({ path }) => path));
    const servers = this.files.reachedFrom(this.servers.apps.map(({ place }) => place[0]));
    const packages = new Map(
      entries.map(({ path, folder }) => [
        packageOf(this.configs.packages, path),
        appKey("frontend", folder),
      ]),
    );
    const first = entries[0] && appKey("frontend", entries[0].folder);

    for (const path of this.files.links.keys()) {
      if (this.files.tests.has(path) || (servers.has(path) && !reached.has(path))) continue;
      const own = packages.get(packageOf(this.configs.packages, path));
      const app = own ?? (reached.has(path) ? first : undefined);
      const isOther =
        !reached.has(path) &&
        /(^|\/)(scripts?|server|api|backend|public|static|vendor)\/|\.min\.[cm]?js$/.test(path);
      if (app === undefined || isOther) continue;
      const code = this.input.code(path);
      if (!code) continue;

      for (const request of requestsIn(path, code, (name) => this.#client(path, name))) {
        if (known.has(`${path}:${request.place[1]}`)) continue;
        const flow = this.#stray(app, request, knowledge);
        // Neither where it goes nor what starts it: only that it is there.
        if (flow.targets.every(({ gap }) => gap === "path_unknown")) this.#untraced += 1;
        else this.#flows.push(flow);
      }
    }
  }

  #stray(app: string, { method, url, name, place }: Request, knowledge: Knowledge): FlowFact {
    const unknown = { effects: [], gap: "screen_unknown" as GapCode };
    const targets = targetsOf(knowledge, method, [{ text: url === "" ? HOLE : url }]);
    return {
      key: flowKey(
        place[0],
        name,
        method,
        targets.map(({ path }) => path),
      ),
      app,
      method,
      name,
      place,
      fields: [],
      more: false,
      starts: [],
      targets: targets.map(({ route, path, gap, certain }) => ({
        route: route?.key ?? null,
        path,
        gap,
        certain,
        screens: (route?.endings ?? []).map(() => unknown),
        offline: unknown,
        others: [],
      })),
    };
  }

  /** The base address, if this name stands for axios or for a client made with it. */
  #client(path: string, name: string, depth = 0): string | undefined {
    const file = this.files.links.get(path);
    const own = this.files.clients.get(path)?.get(name);
    if (!file || own !== undefined || depth > 6) return own;
    const imported = file.imports.get(name);
    if (!imported) return undefined;
    if (imported.from === "axios") return "";
    const target = this.files.resolve(path, imported.from);
    if (!target || !("path" in target)) return undefined;
    const exported = this.files.links.get(target.path)?.exports.get(imported.name);
    if (!exported) return undefined;
    if ("local" in exported) return this.#client(target.path, exported.local, depth + 1);
    return undefined;
  }

  #facts(reasons: ReasonFact[], entries: readonly Entry[]): FlowFacts {
    const { files, input } = this;
    const pages = this.#websites.flatMap((site) => site.pages);
    const shared = this.#websites.flatMap((site) => site.shared);
    const forms = this.#websites.flatMap((site) => site.forms);
    const models = this.servers.host.modelFacts();
    const flows = unique(this.#flows);
    const roles = rolesOf({
      files: input.sources,
      links: files.links,
      used: filesUsedBy(files.links, files.resolve),
      resolve: files.resolve,
      pages,
      shared,
      routes: this.#routes,
      models,
      flows,
      starts: this.#startFiles(entries),
    });
    const { uses, isCut } = usesOf(files.links, files.resolve, FACT_LIMITS.uses);
    if (isCut) this.#cut.add("uses");
    if (input.isLate()) this.#cut.add("code");

    const cap = <T>(name: "pages" | "routes" | "models" | "flows" | "roles", list: T[]): T[] => {
      if (list.length > FACT_LIMITS[name]) this.#cut.add(name);
      return list.slice(0, FACT_LIMITS[name]);
    };
    const facts = {
      pages: cap("pages", pages),
      shared: shared.slice(0, FACT_LIMITS.shared),
      routes: cap("routes", this.#routes),
      models: cap("models", models),
      flows: cap("flows", flows),
      forms: forms.slice(0, FACT_LIMITS.forms),
      roles: cap("roles", roles),
      uses,
    };
    const limits = [...this.#cut].map((detail): ReasonFact => ({ code: "limit_reached", detail }));
    const all = [...reasons, ...limits];
    return {
      project: {
        state: all.length > 0 ? "partial" : "ready",
        reasons: all,
        evidence: this.technologies.evidence,
        apps: this.#apps.slice(0, FACT_LIMITS.apps),
      },
      ...facts,
      untraced: this.#untraced,
      totals: {
        pages: pages.length,
        routes: this.#routes.length,
        models: models.length,
        flows: flows.length,
        roles: roles.length,
      },
    };
  }

  /** Files in which an app starts or that list its pages. */
  #startFiles(entries: readonly Entry[]): Set<string> {
    const starts = new Set(entries.map(({ path }) => path));
    for (const { list } of this.#websites) if (list) starts.add(list[0]);
    const servers = new Set(this.servers.apps.map(({ place }) => place[0]));
    for (const path of this.files.leadingTo(["express"])) {
      const { calls, loads } = this.files.links.get(path) as FileLinks;
      const isNear =
        servers.has(path) ||
        [...loads.keys()].some((module) => {
          const target = this.files.resolve(path, module);
          return target && "path" in target && servers.has(target.path);
        });
      if (calls.has("listen") && isNear) starts.add(path);
    }
    return starts;
  }
}

/** A request can be written twice in the same way: then the keys are numbered. */
function unique(flows: readonly FlowFact[]): FlowFact[] {
  const seen = new Map<string, number>();
  return flows.map((flow) => {
    const nth = seen.get(flow.key) ?? 0;
    seen.set(flow.key, nth + 1);
    const { place, name, method, targets } = flow;
    return nth === 0
      ? flow
      : {
          ...flow,
          key: flowKey(
            place[0],
            name,
            method,
            targets.map(({ path }) => path),
            nth,
          ),
        };
  });
}
