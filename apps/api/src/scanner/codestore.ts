import { isConfigFile } from "./configs.js";
import type { ScanLimits } from "./limits.js";
import { MAX_MANIFESTS, MAX_MANIFEST_BYTES, isManifest } from "./project.js";
import { type ParseStatus, parsableExtension } from "./symbols.js";

/** The code of all files as JSON; above it the rest is left out. */
export const MAX_ALL_CODE_BYTES = 30_000_000;

/** What the tracer needs, kept while the archive is read. */
export class CodeStore {
  readonly #limits: Pick<ScanLimits, "maxConfigFileBytes" | "maxConfigBytes">;
  /** Every kept file, with its number of lines. */
  readonly lines = new Map<string, number>();
  readonly sources: string[] = [];
  readonly code = new Map<string, Buffer>();
  readonly configs = new Map<string, Buffer>();
  readonly manifests = new Map<string, Buffer>();
  isCut = false;
  /** There was no time to read a file: a slow computer, or one that has just started. */
  isUnread = false;
  #codeBytes = 0;
  #configBytes = 0;

  constructor(limits: Pick<ScanLimits, "maxConfigFileBytes" | "maxConfigBytes">) {
    this.#limits = limits;
  }

  /** Files that say what the repository is made of. */
  contents(path: string, contents: Buffer): void {
    const isConfig = isConfigFile(path, contents);

    if (
      contents.length <= (isConfig ? this.#limits.maxConfigFileBytes : MAX_MANIFEST_BYTES) &&
      this.#configBytes + contents.length <= this.#limits.maxConfigBytes &&
      (isConfig || (isManifest(path) && this.manifests.size < MAX_MANIFESTS))
    ) {
      this.#configBytes += contents.length;
      (isConfig ? this.configs : this.manifests).set(path, contents);
    }
  }

  file(path: string, lines: number, code: Buffer | undefined, parse?: ParseStatus | null): void {
    this.lines.set(path, lines);

    if (parsableExtension(path) === undefined) {
      return;
    }

    this.sources.push(path);

    if (code && this.#codeBytes + code.length <= MAX_ALL_CODE_BYTES) {
      this.#codeBytes += code.length;
      this.code.set(path, code);
    } else if (code) {
      this.isCut = true;
    } else if (parse === "timed_out" || parse === "not_parsed") {
      this.isUnread = true;
    }
  }
}
