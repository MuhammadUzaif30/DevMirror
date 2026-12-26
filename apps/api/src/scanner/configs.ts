/**
 * What module resolution needs from package.json, tsconfig.json and
 * jsconfig.json. All of it is untrusted text: files are capped, only the fields
 * below are read, and nothing in them can lead out of the repository.
 */

/**
 * Follows "." and ".." from a folder ("" is the root). Undefined for everything
 * that is outside of the repository: too many "..", or an absolute path.
 */
export function joinPath(folder: string, relative: string): string | undefined {
  if (relative.startsWith("/")) {
    return undefined;
  }

  const parts = folder === "" ? [] : folder.split("/");

  for (const part of relative.split("/")) {
    if (part === "..") {
      if (parts.pop() === undefined) {
        return undefined;
      }
    } else if (part !== "" && part !== ".") {
      parts.push(part);
    }
  }

  return parts.join("/");
}

export const folderOf = (path: string) => path.slice(0, Math.max(path.lastIndexOf("/"), 0));

/** The folder, the one above it, and so on to the root, which is "". */
export function* foldersUp(folder: string): Generator<string> {
  yield folder;

  for (let at = folder; at !== "";) {
    at = folderOf(at);
    yield at;
  }
}

const CONFIG_NAME = /^(package|[jt]sconfig(\.[^/]*)?)\.json$/;

/** Files whose contents are kept until the references are resolved. */
export function isConfigFile(path: string, contents: Buffer): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return (
    CONFIG_NAME.test(name) ||
    // A configuration that others extend can have any name.
    (name.endsWith(".json") && contents.includes('"compilerOptions"'))
  );
}

type JsonObject = Record<string, unknown>;

const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** An own property only: a key called "constructor" is one like any other. */
export const field = (value: unknown, key: string): unknown =>
  isObject(value) && Object.hasOwn(value, key) ? value[key] : undefined;

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" && value.length <= MAX_TEXT ? value : undefined;

/** Removes comments and trailing commas, outside of strings only. */
export function withoutComments(source: string): string {
  const parts: string[] = [];
  let from = source.charCodeAt(0) === 0xfeff ? 1 : 0;
  /** The part that is the last comma, while only blanks and comments followed it. */
  let comma = -1;

  for (let at = from; at < source.length; at += 1) {
    const character = source[at] as string;
    const next = source[at + 1];

    if (character === '"') {
      for (at += 1; at < source.length && source[at] !== '"'; at += 1) {
        if (source[at] === "\\") at += 1;
      }

      comma = -1;
    } else if (character === "/" && (next === "/" || next === "*")) {
      const end = source.indexOf(next === "/" ? "\n" : "*/", at + 2);
      parts.push(source.slice(from, at));
      from = end === -1 ? source.length : next === "/" ? end : end + 2;
      at = from - 1;
    } else if (character === ",") {
      parts.push(source.slice(from, at), ",");
      comma = parts.length - 1;
      from = at + 1;
    } else if (character === "}" || character === "]") {
      if (comma !== -1) parts[comma] = "";
      comma = -1;
    } else if (!/\s/.test(character)) {
      comma = -1;
    }
  }

  parts.push(source.slice(from));
  return parts.join("");
}

function parseObject(contents: Buffer | undefined): JsonObject | undefined {
  try {
    const value: unknown = contents && JSON.parse(withoutComments(contents.toString("utf8")));
    return isObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Entries of one list or object that are looked at. */
const MAX_ENTRIES = 5_000;
const MAX_PATTERNS = 1_000;
const MAX_TARGETS = 20;
const MAX_WORKSPACES = 200;
/**
 * Names, patterns and targets that are kept of all configurations together. In
 * memory a short one takes far more than its few bytes of text.
 */
const MAX_KEPT = 100_000;
const MAX_EXPORT_KEYS = 1_000;
const MAX_EXPORT_DEPTH = 5;
/** Longest pattern, path or target that is used; real ones are far shorter. */
const MAX_TEXT = 1_024;

export interface PackageJson {
  folder: string;
  name: string | undefined;
  version: string | undefined;
  /** Every kind of dependency, with what it asks for. */
  dependencies: ReadonlyMap<string, string>;
  /**
   * `exports`, with the targets of all conditions in order; none: not for others.
   * Undefined if there is no such field.
   */
  exports: PathPattern[] | undefined;
  /** Where the package starts, without `exports`. */
  entries: string[];
  workspaces: string[];
}

/** What may still be kept; false when there is no more room. */
type TakeRoom = () => boolean;

/** The targets below one entry of `exports`, whatever the conditions are. */
function exportTargets(value: unknown, takeRoom: TakeRoom): string[] {
  const targets: string[] = [];
  const collect = (from: unknown, depth: number): void => {
    const target = text(from);

    if (target !== undefined && targets.length < MAX_TARGETS && takeRoom()) {
      targets.push(target);
    } else if (typeof from === "object" && from !== null && depth < MAX_EXPORT_DEPTH) {
      for (const item of Object.values(from).slice(0, MAX_TARGETS)) {
        collect(item, depth + 1);
      }
    }
  };
  collect(value, 0);
  return targets;
}

function parseExports(exports: unknown, takeRoom: TakeRoom): PathPattern[] | undefined {
  // Node.js reads `null` like a field that is not there.
  if (exports === undefined || exports === null) {
    return undefined;
  }

  const isMap = isObject(exports) && Object.keys(exports).some((key) => key.startsWith("."));

  if (!isMap) {
    return [{ prefix: ".", suffix: undefined, targets: exportTargets(exports, takeRoom) }];
  }

  return Object.keys(exports)
    .slice(0, MAX_EXPORT_KEYS)
    .flatMap((key) =>
      key.length <= MAX_TEXT && takeRoom()
        ? (parsePattern(key, exportTargets(field(exports, key), takeRoom)) ?? [])
        : [],
    );
}

function parsePackage(
  folder: string,
  contents: Buffer,
  takeRoom: TakeRoom,
): PackageJson | undefined {
  const json = parseObject(contents);

  if (!json) {
    return undefined;
  }

  const dependencies = new Map<string, string>();

  for (const kind of [
    "dependencies",
    "devDependencies",
    "peerDependencies",
    "optionalDependencies",
  ]) {
    const wanted = field(json, kind);

    for (const name of isObject(wanted) ? Object.keys(wanted) : []) {
      if (dependencies.size < MAX_ENTRIES && !dependencies.has(name) && takeRoom()) {
        dependencies.set(name, String(text(wanted && field(wanted, name)) ?? "").slice(0, 100));
      }
    }
  }

  const workspaces = field(json, "workspaces");
  const patterns = isObject(workspaces) ? field(workspaces, "packages") : workspaces;
  return {
    folder,
    name: text(field(json, "name")),
    version: text(field(json, "version")),
    dependencies,
    exports: parseExports(field(json, "exports"), takeRoom),
    entries: ["source", "module", "main", "types", "typings"].flatMap(
      (key) => text(field(json, key)) ?? [],
    ),
    workspaces: Array.isArray(patterns)
      ? patterns
          .slice(0, MAX_WORKSPACES)
          .flatMap((pattern) => (takeRoom() ? (text(pattern) ?? []) : []))
      : [],
  };
}

/** One entry of `paths`: what stands before and after its "*", if it has one. */
export interface PathPattern {
  prefix: string;
  suffix: string | undefined;
  targets: string[];
}

export interface CompilerPaths {
  /** Where names without "./" are looked up first. */
  baseUrl: string | undefined;
  patterns: PathPattern[];
  /** The folder that the targets of the patterns start from; undefined: outside. */
  base: string | undefined;
}

/** The pattern a name matches: an exact one, or the longest text before "*". */
export function matchPattern(
  patterns: readonly PathPattern[],
  name: string,
): { pattern: PathPattern; star: string } | undefined {
  let best: { pattern: PathPattern; star: string } | undefined;

  for (const pattern of patterns) {
    const { prefix, suffix } = pattern;

    if (suffix === undefined) {
      if (prefix === name) {
        return { pattern, star: "" };
      }
    } else if (
      name.length >= prefix.length + suffix.length &&
      name.startsWith(prefix) &&
      name.endsWith(suffix) &&
      (!best || prefix.length > best.pattern.prefix.length)
    ) {
      best = { pattern, star: name.slice(prefix.length, name.length - suffix.length) };
    }
  }

  return best;
}

/** `"@/*": ["src/*"]` in three parts; undefined with more than one "*". */
export function parsePattern(key: string, targets: string[]): PathPattern | undefined {
  const [prefix = "", suffix, ...rest] = key.split("*");
  return rest.length > 0 ? undefined : { prefix, suffix, targets };
}

/** Puts the text of the "*" into a target; no path if that would be a very long one. */
export function fillPattern(target: string, star: string): string | undefined {
  const parts = target.split("*");
  return target.length + (parts.length - 1) * star.length <= 4 * MAX_TEXT
    ? parts.join(star)
    : undefined;
}

const MAX_EXTENDS = 5;

export interface ConfigReader {
  /** The package.json files, by folder. */
  packages: ReadonlyMap<string, PackageJson>;
  /** `paths` and `baseUrl` of the nearest configuration above a folder. */
  pathsFor(folder: string): CompilerPaths | undefined;
}

/** What is kept of a tsconfig.json: never the parsed file itself. */
interface CompilerConfig {
  extends: string[];
  baseUrl: string | undefined;
  paths: PathPattern[] | undefined;
}

function parseCompilerConfig(
  contents: Buffer | undefined,
  takeRoom: TakeRoom,
): CompilerConfig | undefined {
  const json = parseObject(contents);

  if (!json) {
    return undefined;
  }

  const extended = field(json, "extends");
  const options = field(json, "compilerOptions");
  const paths = field(options, "paths");
  return {
    extends: (Array.isArray(extended) ? extended.slice(0, MAX_TARGETS) : [extended]).flatMap(
      (entry: unknown) => text(entry) ?? [],
    ),
    baseUrl: text(field(options, "baseUrl")),
    paths: isObject(paths)
      ? Object.entries(paths)
          .slice(0, MAX_PATTERNS)
          .flatMap(([key, targets]) =>
            Array.isArray(targets) && key.length <= MAX_TEXT && takeRoom()
              ? (parsePattern(
                  key,
                  targets
                    .slice(0, MAX_TARGETS)
                    .flatMap((target) => (takeRoom() ? (text(target) ?? []) : [])),
                ) ?? [])
              : [],
          )
      : undefined,
  };
}

export function readConfigs(contents: ReadonlyMap<string, Buffer>): ConfigReader {
  const packages = new Map<string, PackageJson>();
  const parsed = new Map<string, CompilerConfig | undefined>();
  const effective = new Map<string, CompilerPaths | undefined>();
  let kept = 0;
  const takeRoom: TakeRoom = () => {
    kept += 1;
    return kept <= MAX_KEPT;
  };

  for (const [path, bytes] of contents) {
    if (path === "package.json" || path.endsWith("/package.json")) {
      const found = parsePackage(folderOf(path), bytes, takeRoom);
      if (found) packages.set(found.folder, found);
    }
  }

  function read(path: string): CompilerConfig | undefined {
    if (!parsed.has(path)) {
      parsed.set(path, parseCompilerConfig(contents.get(path), takeRoom));
    }

    return parsed.get(path);
  }

  /** The configurations one extends: inside the repository, by relative path. */
  function parents(path: string, config: CompilerConfig): string[] {
    return config.extends.flatMap((name) => {
      const target = name.startsWith(".") ? joinPath(folderOf(path), name) : undefined;
      return target === undefined
        ? []
        : ([target, `${target}.json`].find((file) => contents.has(file)) ?? []);
    });
  }

  /** The first configuration that sets an option: the file itself, then what it extends. */
  function find<K extends "baseUrl" | "paths">(
    start: string,
    key: K,
  ): { path: string; value: NonNullable<CompilerConfig[K]> } | undefined {
    const seen = new Set<string>();

    const search = (path: string, level: number): ReturnType<typeof find<K>> => {
      const config = seen.has(path) || level > MAX_EXTENDS ? undefined : read(path);
      seen.add(path);

      if (!config) {
        return undefined;
      }

      const value = config[key];

      if (value !== undefined) {
        return { path, value };
      }

      // Of several, the last one wins.
      for (const parent of parents(path, config).reverse()) {
        const found = search(parent, level + 1);
        if (found) return found;
      }

      return undefined;
    };

    return search(start, 0);
  }

  function compilerPaths(path: string): CompilerPaths {
    const url = find(path, "baseUrl");
    const baseUrl = url && joinPath(folderOf(url.path), url.value);
    const paths = find(path, "paths");
    return {
      baseUrl,
      patterns: paths?.value ?? [],
      base: url ? baseUrl : folderOf(paths?.path ?? path),
    };
  }

  return {
    packages,
    pathsFor(folder) {
      for (const at of foldersUp(folder)) {
        for (const name of ["tsconfig.json", "jsconfig.json"]) {
          const path = at === "" ? name : `${at}/${name}`;

          if (contents.has(path)) {
            if (!effective.has(path)) {
              effective.set(path, compilerPaths(path));
            }

            return effective.get(path);
          }
        }
      }

      return undefined;
    },
  };
}
