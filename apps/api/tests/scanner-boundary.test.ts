import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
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

describe("scanner module boundary", () => {
  it.each(readdirSync(folder))("%s imports only allowed modules", (name) => {
    const source = readFileSync(join(folder, name), "utf8");
    const imports = [...source.matchAll(/(?:\bfrom\s+|\bimport\s*\(?\s*)"([^"]+)"/g)].map(
      (match) => match[1] as string,
    );

    for (const specifier of imports) {
      expect(
        ALLOWED.has(specifier) || /^\.\/[a-z]+\.js$/.test(specifier),
        `${name} imports ${specifier}`,
      ).toBe(true);
    }
  });

  it("only server.ts starts a process, and only one that exists", () => {
    const using = readdirSync(folder).filter((name) =>
      /child_process/.test(readFileSync(join(folder, name), "utf8")),
    );
    expect(using).toEqual(["server.ts"]);
  });
});
