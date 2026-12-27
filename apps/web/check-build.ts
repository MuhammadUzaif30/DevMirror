import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

/** A file of the build, with the modules it was made of. */
export interface BuiltFile {
  name: string;
  text: string;
  modules: readonly string[];
}

const SAMPLE_MODULE = /\/samples\/|\/project\/(?:SamplePage|sample)\.tsx?$/;
/**
 * Shorter pieces are common words: "Check that the server runs" is also what a general rule calls
 * such a route. The modules are looked at as well, so nothing gets through with them.
 */
const MIN_PIECE = 30;

/**
 * Pieces of the sample texts which look the same in code: without quotes, line breaks and other
 * signs that a build may write differently.
 */
export function piecesOf(value: unknown): Set<string> {
  const pieces = new Set<string>();
  const visit = (one: unknown) => {
    if (typeof one === "string") {
      const longest = one
        .split(/[^\w ,.:;/-]+/)
        .reduce((a, b) => (b.length > a.length ? b : a), "");
      if (longest.trim().length >= MIN_PIECE) pieces.add(longest.trim());
    } else if (one !== null && typeof one === "object") Object.values(one).forEach(visit);
  };
  visit(value);
  return pieces;
}

/** What of the samples is in these files. Nothing may be. */
export function samplesIn(files: readonly BuiltFile[], pieces: Iterable<string>): string[] {
  const all = [...pieces];
  return files.flatMap(({ name, text, modules }) => [
    ...modules.filter((id) => SAMPLE_MODULE.test(id)).map((id) => `${name} contains ${id}`),
    ...all.filter((piece) => text.includes(piece)).map((piece) => `${name} says "${piece}"`),
  ]);
}

/**
 * The sample pages and the texts written by hand are for development only. A production build
 * that contains any of them fails, and nothing is written.
 */
export function noSamples(): Plugin {
  return {
    name: "devmirror:no-samples",
    apply: "build",
    enforce: "post",
    generateBundle: {
      order: "post",
      handler(_, bundle) {
        const folder = new URL("./samples/", import.meta.url);
        const texts = readdirSync(fileURLToPath(folder))
          .filter((name) => name.startsWith("purposes."))
          .map((name) => JSON.parse(readFileSync(new URL(name, folder), "utf8")) as unknown);
        const pieces = piecesOf(texts);
        if (pieces.size === 0) this.error("The texts of the samples were not found.");
        const found = samplesIn(
          Object.values(bundle).map((file) =>
            file.type === "chunk"
              ? { name: file.fileName, text: file.code, modules: file.moduleIds }
              : {
                  name: file.fileName,
                  text:
                    typeof file.source === "string"
                      ? file.source
                      : new TextDecoder().decode(file.source),
                  modules: [],
                },
          ),
          pieces,
        );
        if (found.length > 0)
          this.error(`The production build contains samples:\n${found.slice(0, 10).join("\n")}`);
      },
    },
  };
}
