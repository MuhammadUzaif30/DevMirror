import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

/** A file of the build, with the modules it was made of. */
export interface BuiltFile {
  name: string;
  text: string;
  modules: readonly string[];
}

const SAMPLE_MODULE = /\/samples\/|\.sample\.json$|\/project\/(?:SamplePage|sample)\.tsx?$/;
/** The example of the homepage. It has some texts of the samples, and stands in a file of its own. */
const EXAMPLE_MODULE = /\/apps\/web\/src\/home\/example\.json$/;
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

/**
 * Classes of Tailwind's own colors in the code of the samples. DevMirror has names for its colors
 * and uses none of these: in the styles, they can only come from a sample.
 */
export function classesOf(value: unknown): Set<string> {
  const found = JSON.stringify(value).match(/\b(?:bg|from|to|via|text|border)-[a-z]+-\d{2,3}\b/g);
  return new Set(found);
}

/**
 * What the public example says, without the sentences that were written by hand: those are never
 * public. A path or an address is in both.
 */
export const publicOf = (example: unknown, byHand: ReadonlySet<string>): Set<string> =>
  new Set([...piecesOf(example)].filter((one) => !byHand.has(one) || one.split(" ").length < 4));

/** What is made of the public example, and of nothing else. */
const isExample = ({ modules }: BuiltFile) =>
  modules.length > 0 && modules.every((id) => EXAMPLE_MODULE.test(id));

/**
 * What of the samples is in these files. Nothing may be, except for the texts that are public: they
 * may be in the file of the example, and only there.
 */
export function samplesIn(
  files: readonly BuiltFile[],
  pieces: Iterable<string>,
  classes: Iterable<string> = [],
  published: ReadonlySet<string> = new Set(),
): string[] {
  const all = [...pieces];
  const colors = [...classes];
  return files.flatMap((file) => {
    const { name, text, modules } = file;
    const isAllowed = (piece: string) => isExample(file) && published.has(piece);
    return [
      ...modules.filter((id) => SAMPLE_MODULE.test(id)).map((id) => `${name} contains ${id}`),
      ...all
        .filter((piece) => !isAllowed(piece) && text.includes(piece))
        .map((piece) => `${name} says "${piece}"`),
      ...(name.endsWith(".css") ? colors.filter((one) => text.includes(one)) : []).map(
        (one) => `${name} has the class ${one}`,
      ),
    ];
  });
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
        const read = (isWanted: (name: string) => boolean) =>
          readdirSync(fileURLToPath(folder))
            .filter(isWanted)
            .map((name) => JSON.parse(readFileSync(new URL(name, folder), "utf8")) as unknown);
        const written = [/^purposes\./, /^explanations\./].map((own) =>
          piecesOf(read((name) => own.test(name))),
        );
        const pieces = new Set(written.flatMap((own) => [...own]));
        const example = JSON.parse(
          readFileSync(new URL("./src/home/example.json", import.meta.url), "utf8"),
        ) as unknown;
        const classes = classesOf(read((name) => name.endsWith("-code.sample.json")));
        if (written.some(({ size }) => size === 0) || classes.size === 0)
          this.error("The texts of the samples were not found.");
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
          classes,
          publicOf(example, written[0] ?? new Set()),
        );
        if (found.length > 0)
          this.error(`The production build contains samples:\n${found.slice(0, 10).join("\n")}`);
      },
    },
  };
}
