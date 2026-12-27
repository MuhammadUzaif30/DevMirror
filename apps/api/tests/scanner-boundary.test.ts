import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The scanner container parses untrusted input. Its code may import only its
// own files and a few Node modules: no database, Redis, GitHub or HTTP code
// can end up in that process by accident.
const folder = join(import.meta.dirname, "../src/scanner");
const ALLOWED = new Set([
  "node:child_process",
  "node:crypto",
  "node:events",
  "node:fs",
  "node:net",
  "node:path",
  "node:url",
  "node:zlib",
]);

/** Every module a program loads from this repository, and every package, from its sources. */
function moduleGraph(entry: string): { files: Set<string>; packages: Set<string> } {
  const files = new Set<string>();
  const packages = new Set<string>();
  const visit = (path: string) => {
    if (files.has(path)) return;
    files.add(path);
    const source = readFileSync(path, "utf8").replace(/^import type [^;]+;$/gm, "");

    for (const [, specifier = ""] of source.matchAll(
      /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']([^"']+)["']/g,
    )) {
      if (specifier.startsWith(".")) {
        visit(resolve(dirname(path), specifier.replace(/\.js$/, ".ts")));
      } else {
        packages.add(specifier);
      }
    }
  };
  visit(resolve(folder, entry));
  return { files, packages };
}

describe("who loads the parser", () => {
  it.each(["../server.ts", "../worker.ts", "server.ts", "child.ts"])(
    "%s never loads TypeScript",
    (entry) => {
      const { files, packages } = moduleGraph(entry);
      expect(packages.has("typescript")).toBe(false);
      expect([...files].filter((path) => /scanner\/(extract|parser)\.ts$/.test(path))).toEqual([]);
      expect(files.size).toBeGreaterThan(entry.startsWith("..") ? 30 : 1);
    },
  );

  it("the parser process does (the check above can see it)", () => {
    expect(moduleGraph("parser.ts").packages).toEqual(new Set(["typescript"]));
  });
});

describe("the tracer", () => {
  it("loads nothing that reads files, connects or starts a process", () => {
    const { files, packages } = moduleGraph("tracer.ts");
    // Ids are hashes (keys.ts).
    expect([...packages]).toEqual(["node:crypto"]);
    expect([...files].some((path) => path.endsWith("/machine.ts"))).toBe(true);
  });

  it.each(["tracer.ts", "trace.ts", "machine.ts", "builtins.ts"])(
    "%s has no way to run the code it follows",
    (name) => {
      expect(readFileSync(join(folder, name), "utf8")).not.toMatch(
        /(?<![#.\w])(?:eval|Function|import|require)\s*\(/,
      );
    },
  );
});

describe("scanner module boundary", () => {
  it.each(readdirSync(folder))("%s imports only allowed modules", (name) => {
    const source = readFileSync(join(folder, name), "utf8");
    const imports = [...source.matchAll(/(?:\bfrom\s+|\bimport\s*\(?\s*)"([^"]+)"/g)].map(
      (match) => match[1] as string,
    );

    for (const specifier of imports) {
      expect(
        ALLOWED.has(specifier) ||
          /^\.\/[a-z]+\.js$/.test(specifier) ||
          // The parser package, in the two files that read its trees.
          (specifier === "typescript" && ["extract.ts", "lower.ts"].includes(name)),
        `${name} imports ${specifier}`,
      ).toBe(true);
    }
  });

  it("only server.ts and parsing.ts start a process", () => {
    const using = readdirSync(folder).filter((name) =>
      /node:child_process/.test(readFileSync(join(folder, name), "utf8")),
    );
    expect(using).toEqual(["parsing.ts", "server.ts"]);
  });
});
