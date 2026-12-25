import { type SymbolFact, isQualifiedName, isSymbolName } from "./symbols.js";

/**
 * What one JavaScript or TypeScript file says about other code, as the parser
 * process reports it (ADR 0006): names whose meaning is settled inside the
 * file, never a guess about another file. Resolving them needs every file and
 * happens later, in the scanner. Like symbols, these shapes leave a process
 * that has read hostile text: decodeReferences accepts nothing else.
 */

/** References that lead to no relation, counted per file and reason. */
export const OUTCOMES = [
  /** `import(x)`, `require(x)`: known only at run time. */
  "import_dynamic",
  /** Not the name of a file or package: a URL, `#internal`, unprintable text. */
  "import_invalid",
  /** No analyzed file at that path. */
  "import_not_found",
  /** A function of the language, the browser or Node.js: known, not unresolved. */
  "call_builtin",
  /** `a[b]()`, `f()()`: the called value has no name. */
  "call_dynamic",
  /** A parameter, a local variable or a function inside a function. */
  "call_local",
  /** `x.save()` where nothing says what x is. */
  "call_member",
  /** A name that this file neither declares nor imports. */
  "call_undeclared",
  /** The name was followed, but no declaration was found where it leads. */
  "call_not_found",
  /** `extends Error` */
  "heritage_builtin",
  "heritage_unresolved",
  /** A route whose path is computed, a pattern, or not plain short text. */
  "route_path",
  /** A route whose handler is no name, for example the result of a call, or was not found. */
  "route_handler",
  // Left out because a limit was reached.
  "import_limit",
  "call_limit",
  "heritage_limit",
  "route_limit",
  // Left out because the time for resolving was over.
  "import_timeout",
  "call_timeout",
  "heritage_timeout",
  "route_timeout",
] as const;

export type Outcome = (typeof OUTCOMES)[number];
export type OutcomeCounts = Partial<Record<Outcome, number>>;

/** Everything that one file may report, of all kinds together. */
export const MAX_FACTS_PER_FILE = 4_000;
/** The same in bytes of JSON: names may be long. */
export const MAX_FACT_BYTES_PER_FILE = 1_000_000;
export const MAX_SPECIFIER_BYTES = 1_024;
export const MAX_ROUTE_PATH_BYTES = 256;
/** `a.b.c()` has three names. */
export const MAX_PATH_NAMES = 8;

/** The module is known by what stands in front of these names. */
export const MODULE_NAMESPACE = "*";
/** `module.exports` itself: what require() returns. */
export const MODULE_VALUE = "=";

/** How the parser found out what the last name of a reference belongs to. */
export const REF_KINDS = [
  /** Written out: `save()`, `store.save()`, `Service.create()`. */
  "name",
  /** `this.save()` in an instance method of a class. */
  "this",
  /** The same in a static method. */
  "this_static",
  /** `this.save()` in a function of an object; one name: an exported object. */
  "this_object",
  /** `super()` and `super.save()`; the path starts with the class itself. */
  "super",
  /** `x.save()` where x is a constant holding `new Service()`. */
  "instance",
] as const;

export type RefKind = (typeof REF_KINDS)[number];

/** A name with everything the file itself knows about it. */
export interface Ref {
  /** Position in `modules`, or null: declared in this file. */
  module: number | null;
  kind: RefKind;
  /**
   * In this file: a qualified name, then members. In a module: what is imported
   * ("*", "=" or an exported name), then members.
   */
  path: string[];
}

export const IMPORT_KINDS = ["static", "reexport", "require", "dynamic"] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];

interface Evidence {
  /** Of the first occurrence. */
  startLine: number;
  endLine: number;
}

export interface ImportFact extends Evidence {
  module: number;
  kind: ImportKind;
  typeOnly: boolean;
  count: number;
}

export interface ExportFact {
  /** An exported name, "default", or "=" for module.exports itself. */
  name: string;
  line: number;
  ref: Ref;
}

export const USE_TYPES = ["CALLS", "EXTENDS", "IMPLEMENTS"] as const;
export type UseType = (typeof USE_TYPES)[number];

export interface UseFact extends Evidence {
  type: UseType;
  /** Position of the nearest enclosing symbol; null: the file itself. */
  from: number | null;
  ref: Ref;
  count: number;
}

export const HTTP_METHODS = [
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS",
  "ALL",
] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

/** An Express application or router created in this file. */
export interface RouterFact {
  application: boolean;
  /** Its variable, if it is a symbol of the file; only then can others import it. */
  name: string | null;
}

export interface RouteFact extends Evidence {
  /** Position in `routers`. */
  router: number;
  method: HttpMethod;
  path: string;
  from: number | null;
  /**
   * The last argument, which answers the request; the ones before it only pass it
   * on. A function written in place, a name, or anything else.
   */
  handler: Ref | "inline" | "unknown";
}

/** `app.use("/api", router)` */
export interface MountFact {
  /** Position in `routers`. */
  router: number;
  /**
   * Null: there may be a path, but it is not known. A name can hold a path or a
   * function that comes before the router: known when all files are.
   */
  path: string | null | Ref;
  /** A router of this file, or a name that may lead to one. */
  target: number | Ref;
}

export interface FileReferences {
  /** False: a limit was reached, and the rest is only counted. */
  complete: boolean;
  /** The specifiers of all imports and re-exports, each once. */
  modules: string[];
  imports: ImportFact[];
  exports: ExportFact[];
  /** `export * from`: positions in `modules`. */
  stars: number[];
  /** Positions of the symbols that are static members. */
  statics: number[];
  /** Names of this file that hold `new Something()`. */
  instances: { name: string; ref: Ref }[];
  uses: UseFact[];
  routers: RouterFact[];
  routes: RouteFact[];
  mounts: MountFact[];
  counts: OutcomeCounts;
}

export const noReferences = (): FileReferences => ({
  complete: true,
  modules: [],
  imports: [],
  exports: [],
  stars: [],
  statics: [],
  instances: [],
  uses: [],
  routers: [],
  routes: [],
  mounts: [],
  counts: {},
});

/** Printable text without blanks at its ends, line breaks or invisible characters. */
export function isPlainText(text: string, maxBytes: number): boolean {
  return (
    text.length <= maxBytes &&
    Buffer.byteLength(text) <= maxBytes &&
    text === text.trim() &&
    !/(?! )[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}]/u.test(text)
  );
}

export const isSpecifier = (text: string) => text !== "" && isPlainText(text, MAX_SPECIFIER_BYTES);
/** "" is a route of a router that is mounted elsewhere. */
export const isRoutePath = (text: string) => isPlainText(text, MAX_ROUTE_PATH_BYTES);

// Everything below: compact JSON arrays, and back from an untrusted sender.

type Row = unknown[];

const encodeRef = ({ module, kind, path }: Ref): Row => [module, REF_KINDS.indexOf(kind), ...path];
const encodeTarget = (target: number | Ref) =>
  typeof target === "number" ? target : encodeRef(target);

/** The parts of the encoded form that repeat, one encoder for each. */
export const encodeFact = {
  imports: (fact: ImportFact): Row => [
    fact.module,
    IMPORT_KINDS.indexOf(fact.kind),
    fact.typeOnly,
    fact.startLine,
    fact.endLine,
    fact.count,
  ],
  exports: (fact: ExportFact): Row => [fact.name, fact.line, encodeRef(fact.ref)],
  instances: (fact: { name: string; ref: Ref }): Row => [fact.name, encodeRef(fact.ref)],
  uses: (fact: UseFact): Row => [
    USE_TYPES.indexOf(fact.type),
    fact.from,
    encodeRef(fact.ref),
    fact.startLine,
    fact.endLine,
    fact.count,
  ],
  routers: (fact: RouterFact): Row => [fact.application, fact.name],
  routes: (fact: RouteFact): Row => [
    fact.router,
    HTTP_METHODS.indexOf(fact.method),
    fact.path,
    fact.from,
    typeof fact.handler === "string" ? fact.handler : encodeRef(fact.handler),
    fact.startLine,
    fact.endLine,
  ],
  mounts: ({ router, path, target }: MountFact): Row => [
    router,
    typeof path === "object" && path !== null ? encodeRef(path) : path,
    encodeTarget(target),
  ],
};

export function encodeReferences(references: FileReferences): Row {
  return [
    references.complete,
    references.modules,
    references.imports.map(encodeFact.imports),
    references.exports.map(encodeFact.exports),
    references.stars,
    references.statics,
    references.instances.map(encodeFact.instances),
    references.uses.map(encodeFact.uses),
    references.routers.map(encodeFact.routers),
    references.routes.map(encodeFact.routes),
    references.mounts.map(encodeFact.mounts),
    references.counts,
  ];
}

/** Thrown and caught in this file only. */
class Refused extends Error {}

function must(condition: boolean): asserts condition {
  if (!condition) {
    throw new Refused();
  }
}

function row(value: unknown, length: number): Row {
  must(Array.isArray(value) && value.length === length);
  return value;
}

function index(value: unknown, end: number): number {
  must(Number.isInteger(value) && (value as number) >= 0 && (value as number) < end);
  return value as number;
}

function text(value: unknown, accepts: (text: string) => boolean): string {
  must(typeof value === "string" && accepts(value));
  return value;
}

function flag(value: unknown): boolean {
  must(typeof value === "boolean");
  return value;
}

/** A symbol of the file could have this qualified name. */
export const isDeclaredName = (name: string) =>
  isQualifiedName(name, name.slice(name.lastIndexOf(".") + 1));
const isExportName = (name: string) => name === MODULE_VALUE || isSymbolName(name);

/**
 * The references of one file from an untrusted sender, or undefined.
 * `symbols` are the file's own, already checked; `bytes` its size, which no
 * count can exceed: every occurrence takes at least one byte.
 */
export function decodeReferences(
  value: unknown,
  symbols: readonly SymbolFact[],
  lines: number,
  bytes: number,
): FileReferences | undefined {
  let facts = 0;

  const list = <T>(rows: unknown, decode: (item: unknown) => T): T[] => {
    must(Array.isArray(rows));
    facts += rows.length;
    must(facts <= MAX_FACTS_PER_FILE);
    return rows.map(decode);
  };
  const count = (item: unknown) => index(item, bytes + 1);
  const from = (item: unknown) => (item === null ? null : index(item, symbols.length));
  const evidence = (startLine: unknown, endLine: unknown) => {
    must(index(startLine, lines + 1) >= 1 && index(endLine, lines + 1) >= (startLine as number));
    return { startLine: startLine as number, endLine: endLine as number };
  };

  try {
    const all = row(value, 12);
    const complete = flag(all[0]);
    const modules = list(all[1], (item) => text(item, isSpecifier));
    must(new Set(modules).size === modules.length);

    const ref = (item: unknown): Ref => {
      must(Array.isArray(item) && item.length >= 3 && item.length <= MAX_PATH_NAMES + 2);
      const [module, kind, ...path] = item as unknown[];
      const where = module === null ? null : index(module, modules.length);
      const isOwn =
        REF_KINDS[kind as number] !== "name" && REF_KINDS[kind as number] !== "instance";
      must(where === null || !isOwn);
      return {
        module: where,
        kind: REF_KINDS[index(kind, REF_KINDS.length)] as RefKind,
        path: path.map((name, position) =>
          text(
            name,
            position > 0
              ? isSymbolName
              : where === null
                ? isDeclaredName
                : (first) => first === MODULE_NAMESPACE || isExportName(first),
          ),
        ),
      };
    };
    const imports = list(all[2], (item): ImportFact => {
      const [module, kind, typeOnly, start, end, times] = row(item, 6);
      must(count(times) >= 1);
      return {
        module: index(module, modules.length),
        kind: IMPORT_KINDS[index(kind, IMPORT_KINDS.length)] as ImportKind,
        typeOnly: flag(typeOnly),
        ...evidence(start, end),
        count: times as number,
      };
    });
    const exports = list(all[3], (item): ExportFact => {
      const [name, line, target] = row(item, 3);
      return {
        name: text(name, isExportName),
        line: evidence(line, line).startLine,
        ref: ref(target),
      };
    });
    const stars = list(all[4], (item) => index(item, modules.length));
    must(new Set(stars).size === stars.length);
    // Not facts of their own: at most one for each symbol.
    must(Array.isArray(all[5]));
    const statics = all[5].map((item: unknown) => index(item, symbols.length));
    must(new Set(statics).size === statics.length);
    const instances = list(all[6], (item) => {
      const [name, target] = row(item, 2);
      return { name: text(name, isDeclaredName), ref: ref(target) };
    });
    const uses = list(all[7], (item): UseFact => {
      const [type, source, target, start, end, times] = row(item, 6);
      must(count(times) >= 1);
      const use = {
        type: USE_TYPES[index(type, USE_TYPES.length)] as UseType,
        from: from(source),
        ref: ref(target),
        ...evidence(start, end),
        count: times as number,
      };
      const kind = use.from === null ? undefined : symbols[use.from]?.kind;
      must(use.type === "CALLS" || kind === "class" || kind === "interface");
      return use;
    });
    const routers = list(all[8], (item): RouterFact => {
      const [application, name] = row(item, 2);
      return {
        application: flag(application),
        name: name === null ? null : text(name, isDeclaredName),
      };
    });
    const routes = list(all[9], (item): RouteFact => {
      const [router, method, path, source, handler, start, end] = row(item, 7);
      return {
        router: index(router, routers.length),
        method: HTTP_METHODS[index(method, HTTP_METHODS.length)] as HttpMethod,
        path: text(path, isRoutePath),
        from: from(source),
        handler: handler === "inline" || handler === "unknown" ? handler : ref(handler),
        ...evidence(start, end),
      };
    });
    const mounts = list(all[10], (item): MountFact => {
      const [router, path, target] = row(item, 3);
      return {
        router: index(router, routers.length),
        path: path === null ? null : Array.isArray(path) ? ref(path) : text(path, isRoutePath),
        target: typeof target === "number" ? index(target, routers.length) : ref(target),
      };
    });

    return {
      complete,
      modules,
      imports,
      exports,
      stars,
      statics,
      instances,
      uses,
      routers,
      routes,
      mounts,
      counts: decodeCounts(all[11], bytes),
    };
  } catch (error) {
    if (error instanceof Refused) {
      return undefined;
    }

    throw error;
  }
}

/** Known reasons only, each at least once. Throws Refused. */
function decodeCounts(value: unknown, most: number): OutcomeCounts {
  must(typeof value === "object" && value !== null && !Array.isArray(value));

  for (const [name, times] of Object.entries(value)) {
    must(OUTCOMES.includes(name as Outcome) && index(times, most + 1) >= 1);
  }

  return value as OutcomeCounts;
}
