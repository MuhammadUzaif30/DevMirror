import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The worker must never run migrations (they are a one-off command run through
// the api service). This follows every relative import from the worker's entry
// point and the probe command, and fails if any of them reaches db/migrate*.
const sourceRoot = fileURLToPath(new URL("../src/", import.meta.url));

function relativeImports(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const specifiers = [
    ...text.matchAll(
      /(?:import|export)[^"']*?from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g,
    ),
  ]
    .map((match) => match[1] ?? match[2] ?? "")
    .filter((specifier) => specifier.startsWith("."));

  return specifiers.map((specifier) => resolve(dirname(file), specifier.replace(/\.js$/, ".ts")));
}

function reachableFrom(entry: string): Set<string> {
  const seen = new Set<string>();
  const pending = [entry];

  while (pending.length > 0) {
    const file = pending.pop()!;

    if (seen.has(file)) {
      continue;
    }

    seen.add(file);
    pending.push(...relativeImports(file));
  }

  return seen;
}

describe("the worker never runs migrations", () => {
  it.each(["worker.ts", "jobs/probe-cli.ts"])("%s does not reach db/migrate*", (entry) => {
    const files = [...reachableFrom(resolve(sourceRoot, entry))].map((file) =>
      file.slice(sourceRoot.length),
    );

    expect(files).toContain(entry);
    expect(files.length).toBeGreaterThan(5);
    expect(files.filter((file) => /^db\/migrat/.test(file))).toEqual([]);
  });

  it("the check itself finds db/migrate.ts when it is imported", () => {
    const files = [...reachableFrom(resolve(sourceRoot, "db/migrate-cli.ts"))].map((file) =>
      file.slice(sourceRoot.length),
    );

    expect(files).toContain("db/migrate.ts");
  });
});
