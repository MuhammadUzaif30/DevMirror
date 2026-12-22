import { createHash } from "node:crypto";
import { ScanError } from "./errors.js";
import type { TarEntryType } from "./tar.js";
import type { ScanLimits } from "./limits.js";

/**
 * Path rules, applied to the final path of every entry (extended headers
 * already resolved). Nothing is ever written to disk, so these rules protect
 * what is stored and shown, and refuse archives Git could not have produced.
 */

/** Folders that hold dependencies, build output or caches (PROJECT_CONTEXT.md Section 6). */
export const EXCLUDED_DIRECTORIES: ReadonlySet<string> = new Set([
  "node_modules",
  "dist",
  "build",
  "coverage",
  ".next",
  "vendor",
  "__pycache__",
]);

/** Why one entry was left out while the rest of the archive is fine. */
export const SKIP_REASONS = [
  "symlink",
  "excluded_directory",
  "unprintable_path",
  "path_too_long",
  "path_too_deep",
  "file_too_large",
  "binary",
  "lfs_pointer",
] as const;

export type SkipReason = (typeof SKIP_REASONS)[number];

export type PathVerdict =
  { kind: "root" } | { kind: "directory" } | { kind: "keep"; path: string } | { kind: SkipReason };

function unsafe(detail: string): ScanError {
  return new ScanError("ARCHIVE_UNSAFE_PATH", detail);
}

/** C0 and C1 control characters, DEL and the Unicode line separators. */
// eslint-disable-next-line no-control-regex
export const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

function decodeUtf8(bytes: Buffer): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

export type PathLimits = Pick<ScanLimits, "maxPathBytes" | "maxPathDepth" | "maxEntries">;

/** The longest top folder: "<owner>-<repo>-<sha>" needs at most 181 bytes. */
const MAX_ROOT_BYTES = 255;

/** A long path is remembered by its digest, so memory stays bounded. */
function memoryKey(path: string): string {
  return path.length <= 64
    ? "/" + path
    : "sha256:" + createHash("sha256").update(path, "latin1").digest("base64");
}

/** Judges one archive's paths; it remembers them to find duplicates. */
export class PathChecker {
  readonly #limits: PathLimits;
  #root: string | undefined;
  /** Every explicit entry: its key, and whether it is a folder. */
  readonly #entries = new Map<string, boolean>();
  /** Folders that only appeared as a parent of another entry. */
  readonly #parents = new Set<string>();

  constructor(limits: PathLimits) {
    this.#limits = limits;
  }

  /** Throws ScanError for a path that makes the whole archive unacceptable. */
  check(type: TarEntryType, raw: Buffer): PathVerdict {
    // latin1 maps every byte to one character, so no byte is lost or merged.
    let path = raw.toString("latin1");

    if (path.endsWith("/")) {
      if (type !== "directory") {
        throw unsafe("trailing slash");
      }

      path = path.slice(0, -1);
    }

    if (path === "" || path.startsWith("/") || path.includes("\0")) {
      throw unsafe("empty or absolute path");
    }

    const components = path.split("/");

    for (const component of components) {
      if (component === "" || component === "." || component === "..") {
        throw unsafe("empty or dot component");
      }

      if (component.toLowerCase() === ".git") {
        throw unsafe(".git component");
      }
    }

    // Exactly one top folder, which is removed.
    const root = components.shift() as string;

    // It is part of every path, so an absurd one would only cost memory.
    if (root.length > MAX_ROOT_BYTES) {
      throw unsafe("top folder name too long");
    }

    this.#root ??= root;

    if (root !== this.#root) {
      throw unsafe("more than one top folder");
    }

    if (components.length === 0) {
      if (type !== "directory") {
        throw unsafe("the top entry is not a folder");
      }

      this.#remember("", true);
      return { kind: "root" };
    }

    const relative = path.slice(root.length + 1);
    const tooLong = relative.length > this.#limits.maxPathBytes;
    const directories = components.length - 1;
    const tooDeep = directories > this.#limits.maxPathDepth;

    if (!tooLong && !tooDeep) {
      this.#assertParents(relative);
    }

    this.#remember(memoryKey(relative), type === "directory");

    if (type === "symlink") {
      return { kind: "symlink" };
    }

    const folders = type === "directory" ? components : components.slice(0, -1);

    if (folders.some((folder) => EXCLUDED_DIRECTORIES.has(folder))) {
      return type === "directory" ? { kind: "directory" } : { kind: "excluded_directory" };
    }

    if (type === "directory") {
      return { kind: "directory" };
    }

    if (tooLong) {
      return { kind: "path_too_long" };
    }

    if (tooDeep) {
      return { kind: "path_too_deep" };
    }

    const text = decodeUtf8(Buffer.from(relative, "latin1"));

    if (text === undefined || CONTROL_CHARACTERS.test(text)) {
      return { kind: "unprintable_path" };
    }

    return { kind: "keep", path: text };
  }

  /** An archive without any top folder is not one Git produced. */
  end(): void {
    if (this.#root === undefined) {
      throw unsafe("no top folder");
    }
  }

  #remember(key: string, isDirectory: boolean): void {
    if (this.#entries.has(key) || (!isDirectory && this.#parents.has(key))) {
      throw unsafe("duplicate path");
    }

    this.#entries.set(key, isDirectory);
  }

  /** Every parent must be a folder: never a file or a symbolic link. */
  #assertParents(relative: string): void {
    for (let end = relative.indexOf("/"); end !== -1; end = relative.indexOf("/", end + 1)) {
      const parent = memoryKey(relative.slice(0, end));

      if (this.#entries.get(parent) === false) {
        throw unsafe("an entry inside a file or link");
      }

      this.#parents.add(parent);

      // Git lists every folder as an entry, so folders can never outnumber them.
      if (this.#parents.size > this.#limits.maxEntries) {
        throw new ScanError("TOO_MANY_ENTRIES");
      }
    }
  }
}
