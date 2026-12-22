import { createHash } from "node:crypto";

/** File extension (or whole name) to language; a file not listed has none. */
const LANGUAGES: Readonly<Record<string, string>> = {
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  py: "python",
  rb: "ruby",
  go: "go",
  rs: "rust",
  java: "java",
  kt: "kotlin",
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  hpp: "cpp",
  cs: "csharp",
  php: "php",
  swift: "swift",
  sh: "shell",
  bash: "shell",
  sql: "sql",
  html: "html",
  vue: "vue",
  svelte: "svelte",
  css: "css",
  scss: "scss",
  less: "less",
  json: "json",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  xml: "xml",
  md: "markdown",
  mdx: "markdown",
  dockerfile: "dockerfile",
};

export const LANGUAGE_NAMES: ReadonlySet<string> = new Set(Object.values(LANGUAGES));

const GENERATED_NAMES = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lock",
  "composer.lock",
  "cargo.lock",
  "gemfile.lock",
  "poetry.lock",
  "uv.lock",
  "go.sum",
]);
const GENERATED_SUFFIX = /\.(min\.(js|css|mjs)|map|bundle\.js|d\.ts\.map)$/;
const GENERATED_MARKER = /@generated\b|\bcode generated\b[^\n]*\bdo not edit\b/i;
/** Git's own rule: a NUL byte in the first 8000 bytes means binary. */
const BINARY_PROBE_BYTES = 8_000;
const MARKER_PROBE_BYTES = 1_024;
const LFS_POINTER = "version https://git-lfs.github.com/spec/v1\n";

function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1).toLowerCase();
}

export function detectLanguage(path: string): string | null {
  const name = baseName(path);
  const extension = name.slice(name.lastIndexOf(".") + 1);

  // Own properties only: a file called "constructor" has no language.
  return Object.hasOwn(LANGUAGES, extension) ? (LANGUAGES[extension] as string) : null;
}

export interface FileFacts {
  sha256: string;
  lines: number;
  generated: boolean;
}

/**
 * Facts about one file. Its contents go no further than this function: what
 * comes back is a hash, a line count and a flag.
 */
export function inspectContents(
  path: string,
  contents: Buffer,
): FileFacts | "binary" | "lfs_pointer" {
  if (contents.subarray(0, BINARY_PROBE_BYTES).includes(0)) {
    return "binary";
  }

  try {
    new TextDecoder("utf-8", { fatal: true }).decode(contents);
  } catch {
    return "binary";
  }

  if (contents.length < 1_024 && contents.toString("latin1").startsWith(LFS_POINTER)) {
    return "lfs_pointer";
  }

  let lines = 0;

  for (let index = contents.indexOf(10); index !== -1; index = contents.indexOf(10, index + 1)) {
    lines += 1;
  }

  if (contents.length > 0 && contents[contents.length - 1] !== 10) {
    lines += 1;
  }

  const name = baseName(path);

  return {
    sha256: createHash("sha256").update(contents).digest("hex"),
    lines,
    generated:
      GENERATED_NAMES.has(name) ||
      GENERATED_SUFFIX.test(name) ||
      GENERATED_MARKER.test(contents.toString("latin1", 0, MARKER_PROBE_BYTES)),
  };
}
