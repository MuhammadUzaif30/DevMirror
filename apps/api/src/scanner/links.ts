import { type Code, K, childrenOf } from "./code.js";
import type { UseFact } from "./facts.js";
import type { Resolved } from "./machine.js";

/** Which file and which name uses which, read from the names in the code. */

type Bound = ReadonlySet<string>;

interface Reference {
  /** The name at the top of the file that the code belongs to; "" for none. */
  owner: string;
  name: string;
  /** `name.member` */
  member: string | null;
}

export interface FileLinks {
  /** Names at the top of the file. */
  names: ReadonlySet<string>;
  /** Functions among them, and whether they show something. */
  functions: ReadonlyMap<string, { hasJsx: boolean }>;
  /** Local names that come from another module. */
  imports: ReadonlyMap<string, { from: string; name: string }>;
  /** Modules that are loaded in any way, with the names that load them. */
  loads: ReadonlyMap<string, ReadonlySet<string>>;
  /** Modules that only types are imported from. */
  types: ReadonlySet<string>;
  exports: ReadonlyMap<string, { local: string } | { from: string; name: string }>;
  stars: readonly string[];
  references: readonly Reference[];
  /** Names that are called as functions: `listen`, `createRoot`, `fetch`. */
  calls: ReadonlySet<string>;
}

const MAX_REFERENCES = 4_000;

const isCode = (value: unknown): value is Code =>
  Array.isArray(value) && typeof value[0] === "number";

function namesOf(pattern: unknown, names: Set<string>): void {
  if (!isCode(pattern)) return;
  switch (pattern[0]) {
    case K.Id:
      names.add(pattern[1] as string);
      return;
    case K.ObjPattern:
      for (const [, inner] of pattern[1] as [unknown, unknown][]) namesOf(inner, names);
      namesOf(pattern[2], names);
      return;
    case K.ArrPattern:
      for (const one of pattern[1] as unknown[]) {
        namesOf(isCode(one) ? one : Array.isArray(one) ? one[0] : undefined, names);
      }
      namesOf(pattern[2], names);
      return;
    case K.Default:
    case K.Rest:
      namesOf(pattern[1], names);
      return;
    default:
  }
}

/** Names that a function declares itself, without the functions inside of it. */
function declaredIn(code: Code, names: Set<string>): void {
  switch (code[0]) {
    case K.FnDecl:
    case K.ClassDecl:
      names.add((code[1] as Code)[3] as string);
      return;
    case K.Fn:
    case K.Class:
      return;
    case K.Var:
      for (const [pattern] of code[1] as [unknown][]) namesOf(pattern, names);
      break;
    case K.ForOf:
      namesOf(code[1], names);
      break;
    default:
  }
  for (const part of childrenOf(code)) declaredIn(part, names);
}

/** `require(…)` and `import(…)` with a name that is written there. */
function loadedBy(code: unknown): string | null {
  if (!isCode(code)) return null;
  if (code[0] === K.Import && isCode(code[1]) && code[1][0] === K.Str) return code[1][1] as string;
  if (code[0] === K.Await) return loadedBy(code[1]);
  if (code[0] !== K.Call) return null;
  const callee = code[3] as Code;
  const [first] = code[4] as Code[];
  return callee[0] === K.Id && callee[1] === "require" && first?.[0] === K.Str
    ? (first[1] as string)
    : null;
}

export function readLinks(code: readonly Code[]): FileLinks {
  const names = new Set<string>();
  const functions = new Map<string, { hasJsx: boolean }>();
  const imports = new Map<string, { from: string; name: string }>();
  const loads = new Map<string, Set<string>>();
  const exports = new Map<string, { local: string } | { from: string; name: string }>();
  const types = new Set<string>();
  const stars: string[] = [];
  const references = new Map<string, Reference>();
  const calls = new Set<string>();

  const load = (module: string, owner: string) => {
    const known = loads.get(module);
    if (known) known.add(owner);
    else loads.set(module, new Set([owner]));
  };

  const refer = (owner: string, name: string, member: string | null, bound: Bound) => {
    if (name === "" || name === owner || bound.has(name) || references.size >= MAX_REFERENCES) {
      return;
    }
    references.set(`${owner}\0${name}\0${member ?? ""}`, { owner, name, member });
  };

  let hasJsx = false;

  const walk = (code: Code, owner: string, bound: Bound): void => {
    const module = loadedBy(code);
    if (module !== null) {
      load(module, owner);
      return;
    }

    let inner = bound;
    switch (code[0]) {
      case K.Id:
        refer(owner, code[1] as string, null, bound);
        return;
      case K.Member: {
        const holder = code[1] as Code;
        if (holder[0] === K.Id) {
          refer(owner, holder[1] as string, code[2] as string, bound);
          return;
        }
        break;
      }
      case K.Call: {
        const callee = code[3] as Code;
        if (callee[0] === K.Id) calls.add(callee[1] as string);
        if (callee[0] === K.Member && (callee[1] as Code)[1] !== "JSON") {
          calls.add(callee[2] as string);
        }
        break;
      }
      case K.New: {
        const made = code[3] as Code;
        calls.add((made[0] === K.Member ? made[2] : made[0] === K.Id ? made[1] : "") as string);
        break;
      }
      case K.Jsx:
        hasJsx = true;
        break;
      case K.Fn: {
        const own = new Set(bound);
        for (const parameter of code[4] as unknown[]) namesOf(parameter, own);
        for (const part of childrenOf(code)) declaredIn(part, own);
        inner = own;
        break;
      }
      default:
    }

    for (const part of childrenOf(code)) walk(part, owner, inner);
  };

  const enter = (value: Code | 0, owner: string) => {
    const before = hasJsx;
    hasJsx = false;
    if (value !== 0) walk(value, owner, new Set());
    const own = hasJsx;
    hasJsx ||= before;
    return own;
  };

  // First all names of the file, so that the order does not matter.
  for (const node of code) {
    const inner = node[0] === K.ExportDefault ? node : (node as Code);
    if (inner[0] === K.FnDecl || inner[0] === K.ClassDecl)
      names.add((inner[1] as Code)[3] as string);
    if (inner[0] === K.Var)
      for (const [pattern] of inner[1] as [unknown][]) namesOf(pattern, names);
  }

  const exportValue = (value: unknown) => {
    if (!isCode(value)) return;
    if (value[0] === K.Id) exports.set("default", { local: value[1] as string });
    if (value[0] === K.Obj) {
      for (const [key, own] of value[3] as [unknown, unknown][]) {
        if (typeof key === "string" && isCode(own) && own[0] === K.Id) {
          exports.set(key, { local: own[1] as string });
        }
      }
    }
  };

  for (const node of code) {
    switch (node[0]) {
      case K.ImportFrom: {
        const from = node[1] as string;
        load(from, "");
        for (const [name, local] of node[2] as [string, string][])
          imports.set(local, { from, name });
        break;
      }
      case K.TypesFrom:
        types.add(node[1] as string);
        break;
      case K.ExportNames: {
        const from = node[2] as string | 0;
        if (from !== 0) load(from, "");
        for (const [local, exported] of node[1] as [string, string][]) {
          exports.set(exported, from === 0 ? { local } : { from, name: local });
        }
        break;
      }
      case K.ExportAll: {
        const from = node[1] as string;
        const name = node[2] as string | 0;
        load(from, "");
        if (name === 0) stars.push(from);
        else exports.set(name, { from, name: "*" });
        break;
      }
      case K.ExportDefault: {
        const value = node[1] as Code;
        if (value[0] === K.Fn || value[0] === K.Class) {
          const name = value[3] as string;
          exports.set("default", { local: name });
          const own = enter(value, name);
          if (value[0] === K.Fn || own) functions.set(name, { hasJsx: own });
        } else {
          exportValue(value);
          enter(value, "");
        }
        break;
      }
      case K.FnDecl:
      case K.ClassDecl: {
        const name = (node[1] as Code)[3] as string;
        functions.set(name, { hasJsx: enter(node[1] as Code, name) });
        break;
      }
      case K.Var:
        for (const [pattern, value] of node[1] as [Code, Code | 0][]) {
          const module = value === 0 ? null : loadedBy(value);
          if (module !== null) {
            load(module, "");
            if (pattern[0] === K.Id) {
              imports.set(pattern[1] as string, { from: module, name: "default" });
            } else if (pattern[0] === K.ObjPattern) {
              for (const [key, inner] of pattern[1] as [unknown, unknown][]) {
                const local = new Set<string>();
                namesOf(inner, local);
                const [only] = local;
                if (typeof key === "string" && only) imports.set(only, { from: module, name: key });
              }
            }
            continue;
          }
          const own = new Set<string>();
          namesOf(pattern, own);
          const [name = ""] = own;
          const shows = enter(value, name);
          if (value !== 0 && holdsFunction(value)) functions.set(name, { hasJsx: shows });
          // `const { a, b } = make()`: the others use the same code.
          for (const other of [...own].slice(1)) refer(other, name, null, new Set());
        }
        break;
      case K.Expr: {
        const value = node[1] as Code;
        if (value[0] === K.Assign && isCode(value[2]) && value[2][0] === K.Member) {
          const target = value[2] as Code;
          const holder = target[1] as Code;
          const isModule = holder[0] === K.Id && holder[1] === "module" && target[2] === "exports";
          const isExports =
            (holder[0] === K.Id && holder[1] === "exports") ||
            (holder[0] === K.Member && holder[2] === "exports");
          if (isModule) exportValue(value[3]);
          if (isExports) {
            const name = target[2] as string;
            const given = value[3] as Code;
            if (given[0] === K.Id) exports.set(name, { local: given[1] as string });
            else {
              names.add(name);
              exports.set(name, { local: name });
              const shows = enter(given, name);
              if (holdsFunction(given)) functions.set(name, { hasJsx: shows });
              break;
            }
          }
        }
        enter(value, "");
        break;
      }
      default:
        enter(node, "");
    }
  }

  return {
    names,
    functions,
    imports,
    loads,
    types,
    exports,
    stars,
    references: [...references.values()],
    calls,
  };
}

/** `async () => …`, `memo(() => …)`, `asyncHandler(async (req, res) => …)` */
function holdsFunction(value: Code, depth = 0): boolean {
  if (value[0] === K.Fn) return true;
  return (
    value[0] === K.Call &&
    depth < 3 &&
    (value[4] as unknown[]).some((one) => isCode(one) && holdsFunction(one, depth + 1))
  );
}

export type Links = ReadonlyMap<string, FileLinks>;
type Resolve = (from: string, module: string) => Resolved;

/** The file and the name behind an exported name, also through files that only pass it on. */
function origin(
  links: Links,
  resolve: Resolve,
  path: string,
  name: string,
  depth = 0,
): readonly [string, string] {
  const file = links.get(path);
  const own = file?.exports.get(name);
  if (!file || depth > 8) return [path, ""];
  if (own) {
    const inner = "local" in own ? file.imports.get(own.local) : own;
    if (!inner) return [path, "local" in own ? own.local : ""];
    const target = resolve(path, inner.from);
    if (!target || !("path" in target)) return [path, ""];
    return inner.name === "*"
      ? [target.path, ""]
      : origin(links, resolve, target.path, inner.name, depth + 1);
  }
  for (const star of file.stars) {
    const target = resolve(path, star);
    if (!target || !("path" in target)) continue;
    const found = origin(links, resolve, target.path, name, depth + 1);
    if (found[1] !== "") return found;
  }
  return [path, ""];
}

/** Files that load each other. */
export function filesUsedBy(links: Links, resolve: Resolve): Map<string, Set<string>> {
  const used = new Map<string, Set<string>>();
  for (const [path, { loads, types }] of links) {
    const targets = new Set<string>();
    for (const module of [...loads.keys(), ...types]) {
      const target = resolve(path, module);
      if (target && "path" in target && target.path !== path) targets.add(target.path);
    }
    used.set(path, targets);
  }
  return used;
}

export function usesOf(
  links: Links,
  resolve: Resolve,
  limit: number,
): { uses: UseFact[]; isCut: boolean } {
  const uses = new Map<string, UseFact>();

  for (const [path, file] of links) {
    const add = (owner: string, to: readonly [string, string]) => {
      if (to[0] === path && to[1] === owner) return;
      const key = [path, owner, ...to].join("\0");
      if (uses.has(key)) return;
      if (uses.size >= limit) throw new TooMany();
      uses.set(key, { from: [path, owner], to });
    };

    try {
      const named = new Set<string>();
      for (const { owner, name, member } of file.references) {
        const imported = file.imports.get(name);
        if (!imported) {
          if (file.names.has(name)) add(owner, [path, name]);
          continue;
        }
        const target = resolve(path, imported.from);
        if (!target || !("path" in target)) continue;
        named.add(imported.from);
        const isModule =
          imported.name === "*" ||
          (imported.name === "default" && !links.get(target.path)?.exports.has("default"));
        const wanted = isModule ? member : imported.name;
        add(
          owner,
          wanted === null ? [target.path, ""] : origin(links, resolve, target.path, wanted),
        );
      }
      for (const module of file.types) {
        const target = resolve(path, module);
        if (target && "path" in target) add("", [target.path, ""]);
      }
      for (const [module, owners] of file.loads) {
        const target = resolve(path, module);
        if (!target || !("path" in target)) continue;
        for (const owner of owners) {
          // `lazy(() => import(…))` uses the page.
          if (owner !== "" || !named.has(module)) {
            const to = origin(links, resolve, target.path, "default");
            add(owner, isImported(file, module) ? [target.path, ""] : to);
          }
        }
      }
    } catch (error) {
      if (error instanceof TooMany) return { uses: [...uses.values()], isCut: true };
      throw error;
    }
  }

  return { uses: [...uses.values()], isCut: false };
}

class TooMany extends Error {}

const isImported = ({ imports }: FileLinks, module: string) =>
  [...imports.values()].some(({ from }) => from === module);
