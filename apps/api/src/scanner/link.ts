import { folderOf, foldersUp, readConfigs } from "./configs.js";
import type { ScanLimits } from "./limits.js";
import { type ModuleTarget, createModuleResolver } from "./modules.js";
import {
  type ExportFact,
  type FileReferences,
  HTTP_METHODS,
  type HttpMethod,
  MODULE_NAMESPACE,
  MODULE_VALUE,
  type Outcome,
  type Ref,
  type UseFact,
  encodeReferences,
  isRoutePath,
} from "./references.js";
import {
  type Confidence,
  type FileOutcome,
  type Links,
  MAX_CANDIDATES,
  MAX_LINK_BYTES,
  RELATION_BYTES,
  ROUTE_BYTES,
  type RelationFact,
  type RelationMethod,
  type RouteRecord,
  isParsed,
} from "./relations.js";
import type { ScannedFile } from "./scan.js";
import { type SymbolFact, isSymbolName } from "./symbols.js";

/**
 * Resolves the references of all files once every file is known (ADR 0006).
 * Runs in the scan child, without network, on facts that were checked before.
 * Everything here is bounded by the time limit, which is asked before each
 * reference, and by MAX_STEPS within one: what is left when the time is over is
 * counted, and the run still ends normally.
 */

/** Names followed for one reference: through re-exports, classes and candidates. */
const MAX_STEPS = 200;
/** Classes inside classes that have to be found first. */
const MAX_DEPTH = 5;
const MAX_KNOWN = 200_000;
/** References of all files together, in bytes of JSON; a file above that is only marked. */
const MAX_REFERENCE_BYTES = 20_000_000;
const MAX_PREFIXES = 5;
const MAX_MOUNT_DEPTH = 20;

/** Where a name leads. `symbol` null: to the file, but to no symbol of it. */
type Place = { file: number; symbol: number | null } | { package: string };

interface Found {
  places: Place[];
  method: RelationMethod;
  inferred: boolean;
}

/** Names that are looked for: something to call or extend, or a type. */
type Space = "values" | "types";

interface Search {
  steps: number;
  depth: number;
  space: Space;
}

/** One place where a name is looked up next. */
interface Step {
  file: number;
  ref: Ref;
  inferred: boolean;
  method: RelationMethod;
}

/** Later methods say more about how a name was found than earlier ones. */
const METHOD_ORDER: readonly RelationMethod[] = [
  "local",
  "imported",
  "reexport",
  "member",
  "this",
  "super",
  "instance",
  "inherited",
];
const stronger = (one: RelationMethod, other: RelationMethod) =>
  METHOD_ORDER.indexOf(other) > METHOD_ORDER.indexOf(one) ? other : one;

const placeKey = (place: Place) =>
  "package" in place ? `p${place.package}` : `${place.file} ${place.symbol}`;

/**
 * When resolving ends at the latest, counted from the start of the scan process:
 * the worker waits 200 s for the whole scan, and the answer still has to be sent.
 */
const LATEST_LINK_MS = 180_000;

/** The time at which resolving ends, for `now` in ms since the process started. */
export const linkDeadline = (now: number, maxResolveMs: number): number =>
  Math.min(now + maxResolveMs, LATEST_LINK_MS);

/** Collects what the scan finds, file by file, and links it at the end. */
export class Linker {
  readonly #limits: ScanLimits;
  readonly #files: ScannedFile[] = [];
  readonly #references: (FileReferences | null)[] = [];
  readonly #configs = new Map<string, Buffer>();
  #configBytes = 0;
  #referenceBytes = 0;

  constructor(limits: ScanLimits) {
    this.#limits = limits;
  }

  /** Files arrive in the order in which the worker receives them. */
  file(file: ScannedFile, references: FileReferences | null): void {
    // What is kept until the end of the scan is bounded as a whole as well.
    const bytes = references ? JSON.stringify(encodeReferences(references)).length : 0;
    const fits = this.#referenceBytes + bytes <= MAX_REFERENCE_BYTES;
    this.#referenceBytes += fits ? bytes : 0;
    this.#files.push(file);
    this.#references.push(fits ? references : null);
  }

  /** A configuration above a limit is treated like one that does not exist. */
  config(path: string, contents: Buffer): void {
    if (
      contents.length <= this.#limits.maxConfigFileBytes &&
      this.#configBytes + contents.length <= this.#limits.maxConfigBytes
    ) {
      this.#configBytes += contents.length;
      this.#configs.set(path, contents);
    }
  }

  /** `isLate` is asked before each reference. */
  link(isLate: () => boolean): Links {
    return linkFiles(this.#files, this.#references, this.#configs, this.#limits, isLate);
  }
}

function linkFiles(
  files: readonly ScannedFile[],
  references: readonly (FileReferences | null)[],
  configFiles: ReadonlyMap<string, Buffer>,
  limits: ScanLimits,
  isLate: () => boolean,
): Links {
  const configs = readConfigs(configFiles);
  const resolveModule = createModuleResolver(
    files.map(({ path }) => path),
    configs,
    isLate,
  );

  // --- What was found ------------------------------------------------------------
  const packages = new Map<string, number>();
  const routes: RouteRecord[] = [];
  const relations: RelationFact[] = [];
  const byKey = new Map<string, RelationFact[]>();
  const perFile = new Uint32Array(files.length);
  let groups = 0;
  let bytes = 0;
  const outcomes = files.map((file, index): FileOutcome | null =>
    isParsed(file)
      ? {
          status: references[index]?.complete !== true ? "limit_reached" : "resolved",
          counts: { ...references[index]?.counts },
        }
      : null,
  );

  function count(file: number, outcome: Outcome, times = 1): void {
    const { counts } = outcomes[file] as FileOutcome;
    counts[outcome] = Math.min((counts[outcome] ?? 0) + times, (files[file] as ScannedFile).size);
  }

  /** Room for these rows, given as the number of rows of each file and their bytes. */
  function takeRoom(rows: ReadonlyMap<number, number>, size: number): boolean {
    const total = [...rows.values()].reduce((sum, some) => sum + some, 0);

    if (
      [...rows].some(
        ([file, some]) => (perFile[file] as number) + some > limits.maxRelationsPerFile,
      ) ||
      routes.length + relations.length + total > limits.maxRelations ||
      bytes + size > MAX_LINK_BYTES
    ) {
      return false;
    }

    for (const [file, some] of rows) perFile[file] = (perFile[file] as number) + some;
    bytes += size;
    return true;
  }

  function mark(file: number, outcome: Outcome, times?: number): void {
    (outcomes[file] as FileOutcome).status = "limit_reached";
    count(file, outcome, times);
  }

  /** Bytes of the names that are not in the list yet. */
  const newPackageBytes = (places: readonly Place[]) =>
    places.reduce(
      (sum, place) =>
        sum + ("package" in place && !packages.has(place.package) ? place.package.length + 3 : 0),
      0,
    );

  function packageAt(name: string): number {
    const known = packages.get(name) ?? packages.size;
    packages.set(name, known);
    return known;
  }

  type Evidence = Pick<RelationFact, "startLine" | "endLine" | "count">;

  /**
   * Stores the relations from one source to each place; several places are the
   * candidates of one group. False if there is no room.
   */
  function relate(
    type: RelationFact["type"],
    file: number,
    symbol: number | null,
    { places, method, inferred }: Found,
    { startLine, endLine, count: times }: Evidence,
    typeOnly = false,
  ): boolean {
    const isGroup = places.length > 1;
    const confidence: Confidence = isGroup ? "uncertain" : inferred ? "inferred" : "detected";
    /** How a package was reached does not matter: `new Pool()` and `pool.query()` both lead to it. */
    const methodOf = (place: Place): RelationMethod =>
      "package" in place ? (place.package.startsWith("node:") ? "builtin" : "package") : method;
    // The same relation written in another way is one more occurrence. The key has
    // to say all that the rows will say: the worker accepts no relation twice.
    const key = [
      type,
      file,
      symbol,
      confidence,
      typeOnly,
      ...places.map((place) => `${placeKey(place)} ${methodOf(place)}`),
    ].join("|");
    const known = byKey.get(key);

    if (known) {
      const size = (files[file] as ScannedFile).size;
      for (const row of known) row.count = Math.min(row.count + times, size);
      return true;
    }

    const size = places.length * RELATION_BYTES + newPackageBytes(places);

    if (!takeRoom(new Map([[file, places.length]]), size)) {
      return false;
    }

    const rows = places.map((place): RelationFact => {
      const isPackage = "package" in place;
      return {
        type,
        file,
        symbol,
        target: isPackage
          ? { kind: "package", index: packageAt(place.package), symbol: null }
          : place.symbol === null
            ? { kind: "file", index: place.file, symbol: null }
            : { kind: "symbol", index: place.file, symbol: place.symbol },
        method: methodOf(place),
        confidence,
        group: isGroup ? groups : null,
        typeOnly,
        startLine,
        endLine,
        count: times,
      };
    });
    groups += isGroup ? 1 : 0;
    byKey.set(key, rows);
    relations.push(...rows);
    return true;
  }

  // --- Names -----------------------------------------------------------------------
  const symbolMaps = new Map<number, Map<string, number[]>>();
  const exportMaps = new Map<number, Map<string, ExportFact[]>>();
  const instanceMaps = new Map<number, Map<string, Ref>>();
  const staticSets = new Map<number, Set<number>>();
  const parentMaps = new Map<number, Map<number, Ref>>();

  function cached<T>(cache: Map<number, T>, file: number, create: () => T): T {
    let value = cache.get(file);

    if (value === undefined) {
      value = create();
      cache.set(file, value);
    }

    return value;
  }

  function grouped<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> {
    const groupsOf = new Map<string, T[]>();

    for (const item of items) {
      const list = groupsOf.get(keyOf(item));
      if (list) list.push(item);
      else groupsOf.set(keyOf(item), [item]);
    }

    return groupsOf;
  }

  const symbolsOf = (file: number) => (files[file] as ScannedFile).symbols;
  const symbolsNamed = (file: number, name: string): readonly number[] =>
    cached(symbolMaps, file, () => {
      const map = new Map<string, number[]>();
      symbolsOf(file).forEach(({ qualifiedName }, index) => {
        const list = map.get(qualifiedName);
        if (list) list.push(index);
        else map.set(qualifiedName, [index]);
      });
      return map;
    }).get(name) ?? [];
  const exportsOf = (file: number) =>
    cached(exportMaps, file, () => grouped(references[file]?.exports ?? [], ({ name }) => name));
  const instanceOf = (file: number, name: string) =>
    cached(
      instanceMaps,
      file,
      () => new Map((references[file]?.instances ?? []).map((made) => [made.name, made.ref])),
    ).get(name);
  const isStatic = (file: number, symbol: number) =>
    cached(staticSets, file, () => new Set(references[file]?.statics)).has(symbol);
  /** What a class extends. */
  const parentOf = (file: number, symbol: number) =>
    cached(
      parentMaps,
      file,
      () =>
        new Map(
          (references[file]?.uses ?? []).flatMap(({ type, from, ref }) =>
            type === "EXTENDS" && from !== null ? [[from, ref] as const] : [],
          ),
        ),
    ).get(symbol);

  const isType = ({ kind }: SymbolFact) => kind === "interface" || kind === "type_alias";

  /** The symbols of one name that can be meant: merged declarations have several. */
  function meant(file: number, name: string, space: Space): number[] {
    const all = [...symbolsNamed(file, name)];
    const symbol = (index: number) => symbolsOf(file)[index] as SymbolFact;
    const fitting = all.filter((index) =>
      space === "types"
        ? isType(symbol(index)) || symbol(index).kind === "class"
        : !isType(symbol(index)) && symbol(index).kind !== "namespace",
    );
    return fitting.length > 0 || space === "types"
      ? fitting
      : all.filter((i) => !isType(symbol(i)));
  }

  /**
   * A member of a class, looked up in the classes it extends as well. "unknown"
   * if it could be in a class that is not part of the repository.
   */
  function findMember(
    file: number,
    className: string,
    member: string,
    wantsStatic: boolean,
    search: Search,
  ): Found | undefined {
    let at = { file, name: className };
    let inferred = false;

    for (let level = 0; search.steps < MAX_STEPS; level += 1) {
      search.steps += 1;
      const places = symbolsNamed(at.file, `${at.name}.${member}`)
        .filter((index) => isStatic(at.file, index) === wantsStatic)
        .map((symbol) => ({ file: at.file, symbol }));

      if (places.length > 0) {
        return {
          places,
          method: level === 0 ? "member" : "inherited",
          inferred: inferred || level > 0,
        };
      }

      const above = parentClass(at.file, at.name, search);

      if (!above) {
        return undefined;
      }

      at = above;
      inferred ||= above.inferred;
    }

    return undefined;
  }

  /** Whatever is written after `extends`. */
  function parentPlaces(file: number, className: string, search: Search): Found | undefined {
    const own = symbolsNamed(file, className).find(
      (index) => symbolsOf(file)[index]?.kind === "class",
    );
    const ref = own === undefined ? undefined : parentOf(file, own);
    return ref && follow(file, ref, { ...search, depth: search.depth + 1 }, search);
  }

  /** The one class of the repository that a class extends. */
  function parentClass(
    file: number,
    className: string,
    search: Search,
  ): { file: number; name: string; inferred: boolean } | undefined {
    const found = parentPlaces(file, className, search);
    const place = found?.places.length === 1 ? found.places[0] : undefined;

    if (!found || !place || "package" in place || place.symbol === null) {
      return undefined;
    }

    const symbol = symbolsOf(place.file)[place.symbol] as SymbolFact;
    return symbol.kind === "class"
      ? { file: place.file, name: symbol.qualifiedName, inferred: found.inferred }
      : undefined;
  }

  /** A name that is declared in `file`, and what is written after it. */
  function findLocal(file: number, step: Step, search: Search): Found | undefined {
    const { path } = step.ref;
    const found = (indexes: readonly number[], method: RelationMethod): Found => ({
      places: indexes.map((symbol) => ({ file, symbol })),
      method: stronger(step.method, method),
      inferred: step.inferred,
    });
    const exact = meant(file, path.join("."), search.space);

    if (exact.length > 0) {
      // `Service.run()` is no call of the instance method of that name.
      const usable = exact.filter((index) => path.length === 1 || !isInstanceMember(file, index));
      return usable.length > 0 ? found(usable, path.length === 1 ? "local" : "member") : undefined;
    }

    if (path.length === 1) {
      return undefined;
    }

    const owner = path.slice(0, -1).join(".");
    const member = path.at(-1) as string;
    const made = instanceOf(file, owner);

    if (made) {
      return follow(
        file,
        { ...made, kind: "instance", path: [...made.path, member] },
        { ...search, depth: search.depth + 1 },
        search,
        step.inferred,
      );
    }

    if (meant(file, owner, "values").some((index) => symbolsOf(file)[index]?.kind === "class")) {
      const inherited = findMember(file, owner, member, true, search);
      return (
        inherited && {
          ...inherited,
          method: stronger(step.method, inherited.method),
          inferred: inherited.inferred || step.inferred,
        }
      );
    }

    return undefined;
  }

  function isInstanceMember(file: number, index: number): boolean {
    const symbol = symbolsOf(file)[index] as SymbolFact;
    const parent = symbol.parent === null ? undefined : symbolsOf(file)[symbol.parent];
    return parent?.kind === "class" && symbol.kind === "method" && !isStatic(file, index);
  }

  /** The class that `Ref.path` names, without its last name, which is a member. */
  function findInstanceMember(file: number, ref: Ref, search: Search): Found | undefined {
    const member = ref.path.at(-1) as string;
    const owner = follow(
      file,
      { ...ref, kind: "name", path: ref.path.slice(0, -1) },
      { ...search, depth: search.depth + 1 },
      search,
    );

    if (!owner) {
      return undefined;
    }

    const places: Place[] = [];

    for (const place of owner.places) {
      if ("package" in place) {
        places.push(place);
      } else if (place.symbol !== null) {
        const { kind, qualifiedName } = symbolsOf(place.file)[place.symbol] as SymbolFact;
        const found =
          kind === "class"
            ? findMember(place.file, qualifiedName, member, false, search)?.places
            : // Classes from before there were classes.
              symbolsNamed(place.file, `${qualifiedName}.prototype.${member}`).map((symbol) => ({
                file: place.file,
                symbol,
              }));
        places.push(...(found ?? []));
      }
    }

    return places.length > 0 ? { places, method: "instance", inferred: true } : undefined;
  }

  const followed = new Map<string, Found | null>();

  /**
   * Follows a name to its declarations, through any number of files. A list
   * instead of recursion, and a set of what was seen: re-exports can be long and
   * can go in circles. `shared` counts the steps of nested searches together.
   */
  function follow(
    file: number,
    ref: Ref,
    search: Search,
    shared: Search = search,
    inferred = false,
  ): Found | undefined {
    if (search.depth > MAX_DEPTH) {
      return undefined;
    }

    const key = `${file} ${search.space} ${ref.module} ${ref.kind} ${ref.path.join(".")}`;
    let found = followed.get(key);

    if (found === undefined) {
      const result =
        ref.kind === "name" ? followNames(file, ref, search) : findSpecial(file, ref, search);
      const places = new Map(result?.places.map((place) => [placeKey(place), place]));
      found = result ? { ...result, places: [...places.values()].slice(0, MAX_CANDIDATES) } : null;
      shared.steps = Math.max(shared.steps, search.steps);

      // A nested search may have ended early: only its success is worth keeping.
      if (followed.size < MAX_KNOWN && (found || search.depth === 0)) {
        followed.set(key, found);
      }
    }

    return found ? { ...found, inferred: found.inferred || inferred } : undefined;
  }

  /** `this`, `super` and instances: what is before the last name is a class. */
  function findSpecial(file: number, ref: Ref, search: Search): Found | undefined {
    const { kind, path } = ref;

    if (kind === "instance") {
      return findInstanceMember(file, ref, search);
    }

    const [owner = "", member] = path;

    if (kind === "this_object" && member === undefined) {
      // A function of `module.exports = { ... }`: another property of it.
      const found = exportsOf(file)
        .get(owner)
        ?.map(({ ref: value }) =>
          follow(file, value, { ...search, depth: search.depth + 1 }, search),
        );
      const places = found?.flatMap((one) => one?.places ?? []) ?? [];
      return places.length > 0 ? { places, method: "this", inferred: true } : undefined;
    }

    if (kind === "this_object") {
      const places = meant(file, path.join("."), "values").map((symbol) => ({ file, symbol }));
      return places.length > 0 ? { places, method: "this", inferred: true } : undefined;
    }

    if (kind === "super") {
      const above = parentClass(file, owner, search);

      if (!above) {
        const outside = parentPlaces(file, owner, search);
        return outside?.places.every((place) => "package" in place)
          ? { ...outside, method: "super" }
          : undefined;
      }

      const found =
        findMember(above.file, above.name, member ?? "constructor", false, search) ??
        (member === undefined
          ? undefined
          : findMember(above.file, above.name, member, true, search));
      const itself = meant(above.file, above.name, "values").map((symbol) => ({
        file: above.file,
        symbol,
      }));
      // A class without a constructor is what super() calls.
      return found
        ? {
            ...found,
            method: found.method === "inherited" ? "inherited" : "super",
            inferred: found.inferred || above.inferred,
          }
        : member === undefined
          ? { places: itself, method: "super", inferred: above.inferred }
          : undefined;
    }

    const found =
      member === undefined
        ? undefined
        : findMember(file, owner, member, kind === "this_static", search);
    return found && { ...found, method: found.method === "inherited" ? "inherited" : "this" };
  }

  function followNames(file: number, ref: Ref, search: Search): Found | undefined {
    const waiting: Step[] = [{ file, ref, inferred: false, method: "local" }];
    const seen = new Set<string>();
    const places = new Map<string, Place>();
    let method: RelationMethod = "local";
    let inferred = false;

    const add = (found: Found | undefined) => {
      for (const place of found?.places ?? []) places.set(placeKey(place), place);
      if (found) {
        method = stronger(method, found.method);
        inferred ||= found.inferred;
      }
    };

    for (let step = waiting.pop(); step; step = waiting.pop()) {
      const key = `${step.file} ${step.ref.module} ${step.ref.path.join(".")}`;
      search.steps += 1;

      if (search.steps > MAX_STEPS) {
        // Nothing is said about a name that was not followed to its end.
        return undefined;
      }

      if (seen.has(key)) {
        continue;
      }

      seen.add(key);

      if (step.ref.module === null) {
        const found = findLocal(step.file, step, search);
        add(found);

        if (
          !found &&
          step.ref.path.length === 1 &&
          step.method !== "local" &&
          symbolsNamed(step.file, step.ref.path[0] as string).length === 0
        ) {
          // Exported, but not a symbol: `export default create()`.
          add({
            places: search.space === "values" ? [{ file: step.file, symbol: null }] : [],
            method: step.method,
            inferred: true,
          });
        }

        continue;
      }

      const specifier = (references[step.file] as FileReferences).modules[step.ref.module];
      const target = resolveModule(step.file, specifier as string);

      if ("package" in target) {
        add({
          places: [{ package: target.package }],
          method: step.method,
          inferred: step.inferred || target.inferred,
        });
      } else if ("files" in target) {
        for (const next of target.files) {
          waiting.push(...inModule(next, step, target.inferred));
        }
      }
    }

    return places.size > 0 ? { places: [...places.values()], method, inferred } : undefined;
  }

  /** What to look up in a file for `step.ref`, which names something of that module. */
  function inModule(file: number, step: Step, isRule: boolean): Step[] {
    const [first, ...rest] = step.ref.path as [string, ...string[]];
    const found = exportsOf(file);
    const method: RelationMethod = step.method === "local" ? "imported" : "reexport";
    const go = (facts: readonly ExportFact[], after: string[], inferred = false): Step[] =>
      facts.map(({ ref }) => ({
        file,
        ref: { ...ref, path: [...ref.path, ...after] },
        inferred: step.inferred || isRule || inferred,
        method,
      }));
    const value = found.get(MODULE_VALUE);

    if (first === MODULE_VALUE || first === MODULE_NAMESPACE) {
      const [name, ...after] = rest;

      if (name === undefined) {
        // The module itself is called: require("x")().
        return value ? go(value, []) : go(found.get("default") ?? [], [], true);
      }

      return inExports(file, name, after, step, isRule, go);
    }

    return inExports(file, first, rest, step, isRule, go);
  }

  function inExports(
    file: number,
    name: string,
    after: string[],
    step: Step,
    isRule: boolean,
    go: (facts: readonly ExportFact[], after: string[], inferred?: boolean) => Step[],
  ): Step[] {
    const found = exportsOf(file);
    const named = found.get(name);

    if (named) {
      return go(named, after);
    }

    // CommonJS: a property of module.exports; `import x from` gets all of it.
    const value = found.get(MODULE_VALUE) ?? [];

    if (name === "default") {
      return go(value, after, true);
    }

    return [
      ...go(value, [name, ...after]),
      ...(references[file]?.stars ?? []).map((module) => ({
        file,
        ref: { module, kind: "name" as const, path: [name, ...after] },
        inferred: step.inferred || isRule,
        method: step.method === "local" ? ("imported" as const) : ("reexport" as const),
      })),
    ];
  }

  const find = (file: number, ref: Ref, space: Space = "values") =>
    follow(file, ref, { steps: 0, depth: 0, space });

  // --- Imports ----------------------------------------------------------------------
  function linkImports(file: number, { imports, modules }: FileReferences): void {
    for (const fact of imports) {
      if (isLate()) {
        count(file, "import_timeout", fact.count);
        continue;
      }

      const target: ModuleTarget = resolveModule(file, modules[fact.module] as string);

      if ("reason" in target) {
        count(file, target.reason, fact.count);
        continue;
      }

      const found: Found =
        "package" in target
          ? {
              places: [{ package: target.package }],
              method: "package",
              inferred: target.inferred,
            }
          : {
              places: target.files.map((index) => ({ file: index, symbol: null })),
              method: target.method,
              inferred: target.inferred,
            };

      if (
        !relate(
          fact.kind === "reexport" ? "RE_EXPORTS" : "IMPORTS",
          file,
          null,
          found,
          fact,
          fact.typeOnly,
        )
      ) {
        mark(file, "import_limit", fact.count);
      }
    }
  }

  // --- Calls and heritage -----------------------------------------------------------
  function linkUse(file: number, use: UseFact): void {
    const isCall = use.type === "CALLS";

    if (isLate()) {
      count(file, isCall ? "call_timeout" : "heritage_timeout", use.count);
      return;
    }

    const from = use.from === null ? undefined : symbolsOf(file)[use.from];
    const wantsType = use.type === "IMPLEMENTS" || (!isCall && from?.kind === "interface");
    const found = find(file, use.ref, wantsType ? "types" : "values");
    const places = isCall
      ? found?.places
      : found?.places.filter((place) => "package" in place || place.symbol !== null);

    if (!found || !places || places.length === 0) {
      count(file, isCall ? unresolvedCall(use.ref) : "heritage_unresolved", use.count);
    } else if (!relate(use.type, file, use.from, { ...found, places }, use)) {
      mark(file, isCall ? "call_limit" : "heritage_limit", use.count);
    }
  }

  /** A member of something known is another gap than a name that leads nowhere. */
  const unresolvedCall = ({ module, kind, path }: Ref): Outcome =>
    kind !== "name" || path.length > (module !== null && !isSymbolName(path[0] as string) ? 2 : 1)
      ? "call_member"
      : "call_not_found";

  // --- Express ------------------------------------------------------------------------
  interface Prefix {
    text: string;
    complete: boolean;
  }

  /** Mounted at, for each router: `file router` to its places. */
  const mounts = new Map<string, { file: number; router: number; path: string | null }[]>();

  /** A name before the router: functions come first and change no path. */
  const isMiddleware = (file: number, ref: Ref) => {
    const places = find(file, ref)?.places ?? [];
    return (
      places.length > 0 &&
      places.every(
        (place) =>
          "package" in place ||
          (place.symbol !== null && symbolsOf(place.file)[place.symbol]?.kind === "function"),
      )
    );
  };

  function readMounts(file: number, { mounts: facts }: FileReferences): void {
    for (const { router, path: written, target } of facts) {
      if (isLate()) {
        return;
      }

      const isName = typeof written === "object" && written !== null;
      const path = isName ? (isMiddleware(file, written) ? "" : null) : written;

      for (const key of typeof target === "number"
        ? [`${file} ${target}`]
        : routersAt(file, target)) {
        const list = mounts.get(key) ?? [];
        list.push({ file, router, path });
        mounts.set(key, list);
      }
    }
  }

  function routersAt(file: number, ref: Ref): string[] {
    return (find(file, ref)?.places ?? []).flatMap((place) => {
      if ("package" in place || place.symbol === null) {
        return [];
      }

      const name = symbolsOf(place.file)[place.symbol]?.qualifiedName;
      const router =
        references[place.file]?.routers.findIndex((known) => known.name === name) ?? -1;
      return router === -1 ? [] : [`${place.file} ${router}`];
    });
  }

  const joinRoute = (prefix: string, path: string) =>
    prefix === "" || prefix === "/"
      ? path || prefix
      : prefix.replace(/\/$/, "") + (path === "/" ? "" : path);

  const prefixes = new Map<string, Prefix[]>();
  const open = new Set<string>();

  /** Every path a router is reached at, up to MAX_PREFIXES of them. */
  function prefixesOf(file: number, router: number): Prefix[] {
    const key = `${file} ${router}`;
    const above = mounts.get(key) ?? [];
    const known = prefixes.get(key);

    if (known) {
      return known;
    }

    if (above.length === 0 || open.has(key) || open.size > MAX_MOUNT_DEPTH) {
      // Not mounted: the paths of an application are complete, those of a router are not.
      const isApplication = references[file]?.routers[router]?.application === true;
      return [{ text: "", complete: isApplication && above.length === 0 }];
    }

    open.add(key);
    const all = new Map<string, Prefix>();

    for (const mount of above.slice(0, MAX_PREFIXES)) {
      for (const prefix of prefixesOf(mount.file, mount.router)) {
        // What stands before an unknown part says nothing about the whole path.
        const text = mount.path === null ? "" : joinRoute(prefix.text, mount.path);
        const complete = mount.path !== null && prefix.complete && above.length <= MAX_PREFIXES;
        if (all.size < MAX_PREFIXES) all.set(`${text} ${complete}`, { text, complete });
      }
    }

    open.delete(key);
    prefixes.set(key, [...all.values()]);
    return [...all.values()];
  }

  /** Stores a route and who answers to it. */
  function addRoute(route: RouteRecord, handler: Found | undefined): void {
    const size = ROUTE_BYTES + JSON.stringify(route.path).length;

    if (!takeRoom(new Map([[route.file, 1]]), size)) {
      mark(route.file, "route_limit");
      return;
    }

    const index = routes.push(route) - 1;
    const places = (handler?.places ?? []).filter((place) => !("package" in place)) as {
      file: number;
      symbol: number | null;
    }[];

    if (!handler || places.length === 0) {
      count(route.file, "route_handler");
      return;
    }

    const rows = new Map<number, number>();
    for (const { file } of places) rows.set(file, (rows.get(file) ?? 0) + 1);

    if (!takeRoom(rows, places.length * RELATION_BYTES)) {
      mark(route.file, "route_limit");
      return;
    }

    const isGroup = places.length > 1;

    for (const { file, symbol } of places) {
      relations.push({
        type: "HANDLES",
        file,
        symbol,
        target: { kind: "route", index, symbol: null },
        method: route.framework === "next" ? "next_file" : "express_route",
        confidence: isGroup
          ? "uncertain"
          : handler.inferred || route.framework === "next"
            ? "inferred"
            : "detected",
        group: isGroup ? groups : null,
        typeOnly: false,
        startLine: route.startLine,
        endLine: route.endLine,
        count: 1,
      });
    }

    groups += isGroup ? 1 : 0;
  }

  function linkRoutes(file: number, { routes: facts }: FileReferences): void {
    for (const fact of facts) {
      if (isLate()) {
        count(file, "route_timeout");
        continue;
      }

      const { handler } = fact;
      const found: Found | undefined =
        handler === "inline"
          ? { places: [{ file, symbol: fact.from }], method: "local", inferred: false }
          : handler === "unknown"
            ? undefined
            : find(file, handler);

      for (const prefix of prefixesOf(file, fact.router)) {
        const path = joinRoute(prefix.text, fact.path);

        if (!isRoutePath(path)) {
          count(file, "route_path");
          continue;
        }

        addRoute(
          {
            framework: "express",
            method: fact.method,
            path,
            complete: prefix.complete,
            file,
            startLine: fact.startLine,
            endLine: fact.endLine,
          },
          found,
        );
      }
    }
  }

  // --- Next.js ------------------------------------------------------------------------
  function linkNextFile(file: number, { exports, stars }: FileReferences): void {
    const { path } = files[file] as ScannedFile;
    const folder = [...foldersUp(folderOf(path))].find((at) => configs.packages.has(at));

    if (folder === undefined || !configs.packages.get(folder)?.dependencies.has("next")) {
      return;
    }

    const inside = folder === "" ? path : path.slice(folder.length + 1);
    const route = nextRoute(inside);

    if (!route) {
      return;
    }

    if (route.isHandlers && stars.length > 0) {
      // A star export: which methods it passes on is not written in this file.
      count(file, "route_handler", stars.length);
    }

    for (const { name, line, ref } of exports) {
      const method: HttpMethod | undefined = route.isHandlers
        ? (HTTP_METHODS as readonly string[]).includes(name) && name !== "ALL"
          ? (name as HttpMethod)
          : undefined
        : name === "default" || name === MODULE_VALUE
          ? route.isApi
            ? "ALL"
            : "GET"
          : undefined;

      if (!method) {
        continue;
      }

      if (isLate()) {
        count(file, "route_timeout");
        continue;
      }

      if (route.path === undefined || !isRoutePath(route.path)) {
        count(file, "route_path");
        continue;
      }

      const found = find(file, ref) ?? {
        places: [{ file, symbol: null }],
        method: "local" as const,
        inferred: true,
      };
      addRoute(
        {
          framework: "next",
          method,
          path: route.path,
          complete: true,
          file,
          startLine: line,
          endLine: line,
        },
        found,
      );
    }
  }

  // --- In this order: imports first, they matter most when the time is short ----------
  const parsed = files.flatMap((_file, index) => {
    const facts = references[index];
    return outcomes[index] && facts ? [{ index, facts }] : [];
  });

  for (const { index, facts } of parsed) linkImports(index, facts);
  for (const { index, facts } of parsed) readMounts(index, facts);
  for (const { index, facts } of parsed) {
    linkRoutes(index, facts);
    linkNextFile(index, facts);
  }

  for (const { index, facts } of parsed) {
    for (const use of facts.uses) linkUse(index, use);
  }

  for (const { index } of parsed) {
    const outcome = outcomes[index] as FileOutcome;
    if (Object.keys(outcome.counts).some((reason) => reason.endsWith("_timeout"))) {
      outcome.status = "timed_out";
    }
  }

  return { packages: [...packages.keys()], routes, relations, outcomes };
}

/** The route a file of a Next.js application stands for, by its path in the package. */
export function nextRoute(
  path: string,
): { path: string | undefined; isHandlers: boolean; isApi: boolean } | undefined {
  const parts = (path.startsWith("src/") ? path.slice(4) : path).split("/");
  const [root, ...folders] = parts;
  const [, name = "", extension = ""] = /^(.*?)\.(tsx?|jsx?)$/.exec(folders.pop() ?? "") ?? [];

  if (extension === "" || name.endsWith(".d")) {
    return undefined;
  }

  if (root === "app" && (name === "route" || name === "page")) {
    // Folders in brackets only group, "@name" are parts of one page, "_name" are private.
    if (folders.some((folder) => folder.startsWith("_"))) {
      return undefined;
    }

    const shown = folders.filter((folder) => !/^(\([^.()]+\)|@.+)$/.test(folder));
    return {
      // "(.)photo" shows a page inside another one and has no path of its own.
      path: shown.some((folder) => folder.startsWith("(")) ? undefined : `/${shown.join("/")}`,
      isHandlers: name === "route",
      isApi: false,
    };
  }

  if (root === "pages" && !/^_(app|document|error|middleware)$/.test(name)) {
    const shown = name === "index" ? folders : [...folders, name];
    return { path: `/${shown.join("/")}`, isHandlers: false, isApi: folders[0] === "api" };
  }

  return undefined;
}
