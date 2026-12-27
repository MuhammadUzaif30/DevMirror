import type { PackageJson } from "./configs.js";
import { foldersUp, folderOf } from "./configs.js";
import type { EvidenceFact, Spot } from "./facts.js";

/** What a repository is made of, read from the files that list its packages. */

/** Packages that DevMirror can follow, in the order in which they are named. */
const KNOWN: readonly (readonly [technology: string, ...packages: string[]])[] = [
  ["React", "react"],
  ["React Router", "react-router-dom", "react-router"],
  ["React Query", "@tanstack/react-query", "react-query"],
  ["Redux Toolkit", "@reduxjs/toolkit"],
  ["axios", "axios"],
  ["Express", "express"],
  ["Mongoose", "mongoose"],
];

/** Frameworks that decide themselves which code runs. */
const OTHER_WEBSITES: readonly (readonly [technology: string, ...packages: string[]])[] = [
  ["Next.js", "next"],
  ["Remix", "@remix-run/react", "@remix-run/node"],
  ["Gatsby", "gatsby"],
  ["Nuxt", "nuxt"],
  ["Vue", "vue"],
  ["Angular", "@angular/core"],
  ["SvelteKit", "@sveltejs/kit"],
  ["Svelte", "svelte"],
  ["Astro", "astro"],
  ["React Native", "react-native"],
  ["SolidJS", "solid-js"],
  ["Preact", "preact"],
];

const OTHER_SERVERS: readonly (readonly [technology: string, ...packages: string[]])[] = [
  ["NestJS", "@nestjs/core"],
  ["Fastify", "fastify"],
  ["Koa", "koa"],
  ["hapi", "@hapi/hapi"],
  ["Hono", "hono"],
  ["AdonisJS", "@adonisjs/core"],
];

interface Language {
  name: string;
  file: RegExp;
  frameworks: readonly (readonly [RegExp, string])[];
  /** The file alone does not say that there is a server. */
  needsFramework: boolean;
}

const LANGUAGES: readonly Language[] = [
  {
    name: "Java",
    file: /(^|\/)(pom\.xml|build\.gradle(\.kts)?)$/,
    frameworks: [
      [/spring-boot|org\.springframework/, "Spring Boot"],
      [/quarkus/, "Quarkus"],
      [/micronaut/, "Micronaut"],
      [/(javax|jakarta)\.(servlet|ws\.rs)/, "Jakarta EE"],
    ],
    needsFramework: true,
  },
  {
    name: "Python",
    file: /(^|\/)(requirements[\w-]*\.txt|pyproject\.toml|Pipfile)$/,
    frameworks: [
      [/^\W*django\b/im, "Django"],
      [/^\W*fastapi\b/im, "FastAPI"],
      [/^\W*flask\b/im, "Flask"],
    ],
    needsFramework: true,
  },
  {
    name: "PHP",
    file: /(^|\/)composer\.json$/,
    frameworks: [
      [/laravel\/framework/, "Laravel"],
      [/symfony\/framework-bundle/, "Symfony"],
    ],
    needsFramework: false,
  },
  {
    name: "Ruby",
    file: /(^|\/)Gemfile$/,
    frameworks: [
      [/gem\s+["']rails["']/, "Ruby on Rails"],
      [/gem\s+["']sinatra["']/, "Sinatra"],
    ],
    needsFramework: true,
  },
  { name: "Go", file: /(^|\/)go\.mod$/, frameworks: [], needsFramework: false },
  {
    name: "C#",
    file: /\.csproj$/,
    frameworks: [[/Microsoft\.NET\.Sdk\.Web/, "ASP.NET Core"]],
    needsFramework: true,
  },
  {
    name: "Rust",
    file: /(^|\/)Cargo\.toml$/,
    frameworks: [[/^\s*(actix-web|axum|rocket)\b/m, "Rust web server"]],
    needsFramework: true,
  },
];

/** Files of other languages that say which server a repository has. */
export const isManifest = (path: string) => LANGUAGES.some(({ file }) => file.test(path));
export const MAX_MANIFEST_BYTES = 200_000;
export const MAX_MANIFESTS = 200;

export interface OtherServer {
  language: string;
  technologies: string[];
  folder: string;
}

const lineWith = (text: string, pattern: RegExp): number => {
  const at = text.search(pattern);
  return at === -1 ? 1 : text.slice(0, at).split("\n").length;
};

/** The line of a package in a package.json, below the first list of packages. */
function lineOfPackage(text: string, name: string): number | null {
  const lines = text.split("\n");
  const from = lines.findIndex((line) => /"\w*dependencies"\s*:/i.test(line));
  const wanted = JSON.stringify(name);
  const at = lines.findIndex((line, index) => index >= from && line.includes(wanted));
  return at === -1 ? null : at + 1;
}

export interface Technologies {
  evidence: EvidenceFact[];
  website: string | null;
  server: OtherServer | null;
}

export function readTechnologies(
  packages: ReadonlyMap<string, PackageJson>,
  textOf: (path: string) => string | null,
  manifests: ReadonlyMap<string, string>,
): Technologies {
  const all = [...packages.values()].sort((a, b) => (a.folder < b.folder ? -1 : 1));
  const evidence: EvidenceFact[] = [];
  const find = (names: readonly string[]): { spot: Spot | null; folder: string } | null => {
    for (const { folder, dependencies } of all) {
      const name = names.find((one) => dependencies.has(one));
      if (name === undefined) continue;
      const path = folder === "" ? "package.json" : `${folder}/package.json`;
      const line = lineOfPackage(textOf(path) ?? "", name);
      return { spot: line === null ? null : [path, line, line], folder };
    }
    return null;
  };
  const add = (list: typeof KNOWN): { technology: string; folder: string } | null => {
    let first: { technology: string; folder: string } | null = null;
    for (const [technology, ...names] of list) {
      const found = find(names);
      if (!found) continue;
      evidence.push({ technology, place: found.spot });
      first ??= { technology, folder: found.folder };
    }
    return first;
  };

  const website = add(OTHER_WEBSITES)?.technology ?? null;
  add(KNOWN);
  const node = add(OTHER_SERVERS);
  let server: OtherServer | null = node && {
    language: node.technology,
    technologies: [node.technology],
    folder: node.folder,
  };

  for (const { name, file, frameworks, needsFramework } of LANGUAGES) {
    const files = [...manifests]
      .filter(([path]) => file.test(path) && !/(^|\/)(android|ios|node_modules)\//.test(path))
      .sort(([a], [b]) => a.split("/").length - b.split("/").length || (a < b ? -1 : 1));
    const known = files.flatMap(([path, text]) => {
      const framework = frameworks.find(([pattern]) => pattern.test(text));
      return framework
        ? [{ path, line: lineWith(text, framework[0]), framework: framework[1] }]
        : [];
    })[0];
    const [plain] = files;
    if (!known && (needsFramework || !plain)) continue;
    const path = known?.path ?? (plain as [string, string])[0];
    const line = known?.line ?? 1;
    evidence.push({ technology: known?.framework ?? name, place: [path, line, line] });
    server ??= {
      language: name,
      technologies: known ? [name, known.framework] : [name],
      folder: folderOf(path),
    };
  }

  return { evidence, website, server };
}

/** The folder of the nearest package.json; "" if there is none. */
export function packageOf(packages: ReadonlyMap<string, PackageJson>, path: string): string {
  for (const folder of foldersUp(folderOf(path))) {
    if (packages.has(folder)) return folder;
  }
  return "";
}

/** A server in `backend/` often shares the package.json of the whole repository. */
export function appFolder(packages: ReadonlyMap<string, PackageJson>, path: string): string {
  const folder = packageOf(packages, path);
  if (folder !== "") return folder;
  const [top = "", ...rest] = path.split("/");
  return rest.length > 0 && !/^(src|app|lib|dist|public|bin)$/.test(top) ? top : "";
}

export const appName = (packages: ReadonlyMap<string, PackageJson>, folder: string): string =>
  packages.get(folder)?.name ?? folder.slice(folder.lastIndexOf("/") + 1);

const TEST_PATH =
  /(^|\/)(tests?|__tests__|__mocks__|__fixtures__|e2e|cypress|playwright)\/|[.-](test|spec|e2e|cy|stories)\.[cm]?[jt]sx?$|(^|\/)(jest|vitest|playwright|cypress)[.-](config|setup)[^/]*$|(^|\/)setupTests\.[jt]sx?$/;
const TEST_LIBRARY =
  /^(vitest|jest|@jest\/globals|mocha|chai|ava|tap|node:test|supertest|cypress|@playwright\/test|playwright|@testing-library\/.+)$/;

/** The reason why a file is a test, or null. */
export function testReason(
  path: string,
  modules: Iterable<string>,
): { reason: "test_name" | "test_library"; about: string } | null {
  if (TEST_PATH.test(path)) return { reason: "test_name", about: "" };
  for (const name of modules) {
    if (TEST_LIBRARY.test(name)) return { reason: "test_library", about: name };
  }
  return null;
}
