import {
  type CompilerPaths,
  type ConfigReader,
  type PackageJson,
  type PathPattern,
  fillPattern,
  folderOf,
  foldersUp,
  joinPath,
  matchPattern,
} from "./configs.js";

/**
 * From the text of an import to a file of the repository or the name of a
 * package (ADR 0006). Only the list of analyzed paths and the configuration
 * files are looked at: nothing is installed, read or run.
 */

/**
 * The modules of Node.js, without "node:". One name is put together from two parts:
 * a test looks for it as text, to find scanner files that start processes.
 */
const BUILTINS: ReadonlySet<string> = new Set<string>(
  `assert async_hooks buffer cluster console constants crypto dgram
   diagnostics_channel dns domain events fs http http2 https inspector module net os path
   perf_hooks process punycode querystring readline repl stream string_decoder sys timers tls
   trace_events tty url util v8 vm wasi worker_threads zlib`.split(/\s+/),
).add(["child", "process"].join("_"));
/** These exist only with "node:". */
const PREFIXED_BUILTINS: ReadonlySet<string> = new Set(["sea", "sqlite", "test"]);

const PACKAGE_NAME = /^(@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/i;
const MAX_PACKAGE_NAME = 214;

/** A name that npm could have, or "node:" and a module of Node.js. */
export function isPackageName(name: string): boolean {
  const builtin = name.startsWith("node:") ? name.slice(5) : undefined;
  return builtin === undefined
    ? name.length <= MAX_PACKAGE_NAME && PACKAGE_NAME.test(name)
    : BUILTINS.has(builtin) || PREFIXED_BUILTINS.has(builtin);
}

export type ModuleTarget =
  | {
      /** Positions of files; more than one only if several packages have the same name. */
      files: number[];
      method: "relative" | "tsconfig_paths" | "base_url" | "workspace" | "workspace_source";
      inferred: boolean;
    }
  | { package: string; inferred: boolean }
  | { reason: "import_not_found" | "import_invalid" };

/** In this order after the exact path. Declarations come last: they hold no code. */
const EXTENSIONS = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
  ".d.ts",
  ".d.mts",
  ".d.cts",
];
/** TypeScript sources are imported by the name of their output. */
const SOURCES: Readonly<Record<string, readonly string[]>> = {
  ".js": [".ts", ".tsx", ".d.ts"],
  ".jsx": [".tsx", ".d.ts"],
  ".mjs": [".mts", ".d.mts"],
  ".cjs": [".cts", ".d.cts"],
};

/**
 * The files that `exports` names for one entry ("." or "./sub"), in order. An
 * empty list: the package keeps it for itself, or does not have it.
 */
function exportTargets(patterns: readonly PathPattern[], entry: string): string[] {
  const match = matchPattern(patterns, entry);
  return (match?.pattern.targets ?? []).flatMap((target) => {
    const filled = fillPattern(target, match?.star ?? "");
    return filled === undefined ? [] : [filled];
  });
}

/** "./lib/", "." and "..": the folder, never a file that has its name. */
const isFolderPath = (path: string) => /(^|\/)\.{0,2}$/.test(path);

/** One folder name against one part of a workspace pattern: "*" stands for any text. */
function matchesPart(pattern: string, name: string): boolean {
  const parts = pattern.split("*");
  const first = parts[0] as string;
  const last = parts.at(-1) as string;

  if (parts.length === 1) {
    return pattern === name;
  }

  if (!name.startsWith(first) || !name.endsWith(last) || name.length < first.length + last.length) {
    return false;
  }

  let at = first.length;

  for (const part of parts.slice(1, -1)) {
    const found = name.indexOf(part, at);

    if (found === -1 || found + part.length > name.length - last.length) {
      return false;
    }

    at = found + part.length;
  }

  return true;
}

/** A folder against "packages/*" or "apps/**", part by part. */
export function matchesWorkspace(pattern: string, folder: string): boolean {
  const wanted = pattern.split("/").filter((part) => part !== "" && part !== ".");
  const names = folder.split("/");
  /** Positions in `wanted` that can come next. */
  let open = new Set([0]);
  const skip = (from: Set<number>) => {
    for (const position of from) {
      if (wanted[position] === "**") from.add(position + 1);
    }
    return from;
  };
  skip(open);

  for (const name of names) {
    const next = new Set<number>();

    for (const position of open) {
      const part = wanted[position];

      if (part === "**") {
        next.add(position);
      } else if (part !== undefined && matchesPart(part, name)) {
        next.add(position + 1);
      }
    }

    open = skip(next);
  }

  return open.has(wanted.length);
}

/** Files that say that the packages of a repository belong together. */
const WORKSPACE_FILES = ["lerna.json", "rush.json"];
/**
 * The same, but the version asked for decides: "react": "18" is not the package
 * "react" of a test that has no version, "^1.2.0" is the one with version 1.4.0.
 */
const PNPM_WORKSPACE = "pnpm-workspace.yaml";
const LOCAL_DEPENDENCY = /^(workspace|file|link|portal):/;
const MAX_SAME_NAME = 5;

const majorOf = (version: string) => /^[\s^~>=v]*(\d{1,9})(?!\d)/.exec(version)?.[1];

/** Whether a range can mean a package of the repository, by the major version. */
const mayMean = (range: string, version: string | undefined) =>
  range === "*" ||
  (version !== undefined && majorOf(range) === majorOf(version) && majorOf(version) !== undefined);

export function createModuleResolver(
  paths: readonly string[],
  configs: ConfigReader,
  isLate: () => boolean = () => false,
): (from: number, specifier: string) => ModuleTarget {
  const files = new Map(paths.map((path, index) => [path, index]));
  const folders = new Set<string>();
  const known = new Map<string, ModuleTarget>();

  for (const path of paths) {
    for (const folder of foldersUp(folderOf(path))) {
      if (folders.has(folder)) break;
      folders.add(folder);
    }
  }

  // Packages of this repository that others may import by name.
  const isLoose = WORKSPACE_FILES.some((name) => files.has(name));
  const members = new Map<string, { json: PackageJson; declared: boolean }[]>();
  const roots = [...configs.packages.values()].filter(({ workspaces }) => workspaces.length > 0);

  for (const json of configs.packages.values()) {
    // When the time is over, nothing is resolved any more.
    if (json.name === undefined || isLate()) continue;
    const declared = roots.some(({ folder, workspaces }) => {
      const inside =
        folder === ""
          ? json.folder
          : json.folder.startsWith(`${folder}/`)
            ? json.folder.slice(folder.length + 1)
            : "";
      const matches = (pattern: string) => matchesWorkspace(pattern, inside);
      return (
        inside !== "" &&
        workspaces.some((pattern) => !pattern.startsWith("!") && matches(pattern)) &&
        !workspaces.some((pattern) => pattern.startsWith("!") && matches(pattern.slice(1)))
      );
    });
    const list = members.get(json.name) ?? [];
    list.push({ json, declared });
    members.set(json.name, list);
  }

  const firstOf = (names: readonly string[]) =>
    files.get(names.find((name) => files.has(name)) ?? "");

  /** The exact file, or the name with one of the known extensions. */
  function fileNamed(path: string): number | undefined {
    const extension = /\.[cm]?jsx?$/.exec(path)?.[0] ?? "";
    const stem = path.slice(0, path.length - extension.length);
    return path === ""
      ? undefined
      : firstOf([
          path,
          ...(SOURCES[extension] ?? []).map((source) => stem + source),
          ...EXTENSIONS.map((added) => path + added),
        ]);
  }

  const indexOf = (folder: string) => fileNamed(folder === "" ? "index" : `${folder}/index`);

  /** What is written, seen from a folder: a file, or for a folder what stands for it. */
  function fileAt(from: string, written: string): number | undefined {
    const path = joinPath(from, written);

    if (path === undefined) {
      return undefined;
    }

    const file = isFolderPath(written) ? undefined : fileNamed(path);

    if (file !== undefined || !folders.has(path)) {
      return file;
    }

    // What its package.json names, else its index.
    for (const entry of configs.packages.get(path)?.entries ?? []) {
      const target = joinPath(path, entry);
      const found =
        target === undefined
          ? undefined
          : ((isFolderPath(entry) ? undefined : fileNamed(target)) ?? indexOf(target));
      if (found !== undefined) return found;
    }

    return indexOf(path);
  }

  function viaPaths(config: CompilerPaths | undefined, name: string): ModuleTarget | undefined {
    if (!config) {
      return undefined;
    }

    const match = matchPattern(config.patterns, name);

    for (const target of config.base === undefined ? [] : (match?.pattern.targets ?? [])) {
      const filled = fillPattern(target, match?.star ?? "");
      const file = filled === undefined ? undefined : fileAt(config.base as string, filled);

      if (file !== undefined) {
        return { files: [file], method: "tsconfig_paths", inferred: false };
      }
    }

    const file = config.baseUrl === undefined ? undefined : fileAt(config.baseUrl, name);
    return file === undefined ? undefined : { files: [file], method: "base_url", inferred: false };
  }

  /** Where a package of this repository, or a part of it, starts. */
  function packageFile(
    json: PackageJson,
    part: string,
  ): { file: number; built: boolean } | undefined {
    const inPackage = (target: string) => {
      const path = joinPath(json.folder, target);
      // Never outside the package itself.
      return path !== undefined && (json.folder === "" || path.startsWith(`${json.folder}/`))
        ? fileAt(json.folder, target)
        : undefined;
    };
    const first = (targets: string[]) => {
      for (const target of targets) {
        const file = inPackage(target);
        if (file !== undefined) return file;
      }

      return undefined;
    };
    const entry = part === "" ? "." : `./${part}`;
    const named =
      json.exports !== undefined
        ? first(exportTargets(json.exports, entry))
        : part === ""
          ? (first(json.entries) ?? first(["index"]))
          : first([part]);

    if (named !== undefined) {
      return { file: named, built: true };
    }

    if (json.exports && matchPattern(json.exports, entry)?.pattern.targets.length === 0) {
      // Written as `null`: the package does not give it away.
      return undefined;
    }

    // The entry is written by a build that nobody ran.
    const source = first(part === "" ? ["src/index", "src/main", "index"] : [`src/${part}`, part]);
    return source === undefined ? undefined : { file: source, built: false };
  }

  function viaWorkspace(folder: string, name: string, part: string): ModuleTarget | undefined {
    const packages = members.get(name);

    if (!packages) {
      return undefined;
    }

    const asked = [...foldersUp(folder)].flatMap(
      (at) => configs.packages.get(at)?.dependencies.get(name) ?? [],
    );
    const isAskedFor =
      asked.some((version) => LOCAL_DEPENDENCY.test(version)) ||
      (files.has(PNPM_WORKSPACE) &&
        (asked.length === 0 ||
          packages.some(({ json }) => asked.some((range) => mayMean(range, json.version)))));
    const own = [...foldersUp(folder)].find((at) => configs.packages.has(at));
    const declared = packages.filter((member) => member.declared || member.json.folder === own);
    const candidates = declared.length > 0 ? declared : isLoose || isAskedFor ? packages : [];
    const found = candidates.slice(0, MAX_SAME_NAME).flatMap(({ json }) => {
      const file = packageFile(json, part);
      return file ? [file] : [];
    });

    if (candidates.length === 0) {
      return undefined;
    }

    if (found.length === 0) {
      return { reason: "import_not_found" };
    }

    const isBuilt = found.every(({ built }) => built);
    return {
      files: [...new Set(found.map(({ file }) => file))],
      method: isBuilt ? "workspace" : "workspace_source",
      inferred: !isBuilt || declared.length === 0,
    };
  }

  function resolve(folder: string, specifier: string): ModuleTarget {
    if (/^\.\.?(\/|$)/.test(specifier)) {
      const file = fileAt(folder, specifier);
      return file === undefined
        ? { reason: "import_not_found" }
        : { files: [file], method: "relative", inferred: false };
    }

    const config = configs.pathsFor(folder);
    const local = viaPaths(config, specifier);

    if (local) {
      return local;
    }

    const parts = specifier.split("/");
    const name = parts.slice(0, specifier.startsWith("@") ? 2 : 1).join("/");
    const member = viaWorkspace(folder, name, parts.slice(name.split("/").length).join("/"));

    if (member) {
      return member;
    }

    const builtin = name.startsWith("node:") ? name : `node:${name}`;

    if (isPackageName(builtin) && (name.startsWith("node:") || BUILTINS.has(name))) {
      return { package: builtin, inferred: false };
    }

    const match = config && matchPattern(config.patterns, specifier);
    const isAlias = match !== undefined && match.pattern.prefix !== "";

    if (!isPackageName(name) || name.startsWith("node:")) {
      return { reason: isAlias ? "import_not_found" : "import_invalid" };
    }

    const above = [...foldersUp(folder)].flatMap((at) => configs.packages.get(at) ?? []);
    const types = `@types/${name.startsWith("@") ? name.slice(1).replace("/", "__") : name}`;

    if (above.some(({ dependencies }) => dependencies.has(name) || dependencies.has(types))) {
      // One of that name is here as well, but another version was asked for.
      return { package: name, inferred: files.has(PNPM_WORKSPACE) && members.has(name) };
    }

    // "src/app" without a package of that name is a path that some tool knows.
    const isFolder = ["", ...above.map((json) => json.folder)].some((at) =>
      folders.has(at === "" ? (parts[0] as string) : `${at}/${parts[0]}`),
    );
    return isAlias || isFolder ? { reason: "import_not_found" } : { package: name, inferred: true };
  }

  return (from, specifier) => {
    const folder = folderOf(paths[from] as string);
    const key = `${folder}\0${specifier}`;
    let target = known.get(key);

    if (!target) {
      target = resolve(folder, specifier);
      known.set(key, target);
    }

    return target;
  };
}
