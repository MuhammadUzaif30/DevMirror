import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type Measured, countsOf, summaryOf } from "./projects/count.js";
import { traceApp } from "./flow-code.js";

/** What `npm run measure` counts, and what it may keep in the repository. */

const facts = traceApp(
  {
    "App.jsx": `import { useEffect } from "react";
import "./unused.js";
export default function App() {
  useEffect(() => { fetch("/api/orders"); }, []);
  const save = async () => { const res = await fetch("/api/orders", { method: "POST" }); if (res.ok) alert("All saved"); };
  const load = (id) => fetch(\`/api/items/\${id}\`);
  return <><button onClick={save}>Save</button><button onClick={load}>Load</button>
    <button onClick={() => fetch("/api/nothing")}>Go</button></>;
}`,
    "unused.js": `export const report = () => fetch("/api/orders", { method: "DELETE" });`,
  },
  `const app = require("express")();
app.get("/api/orders", (req, res) => res.json([]));
app.post("/api/orders", (req, res) => res.status(201).json({}));
app.delete("/api/orders", (req, res) => res.json({}));
app.get("/api/broken", (req, res) => res.status(500).json({ message: "Never works" }));
app.listen(4000);`,
);

describe("the numbers of a project", () => {
  const counts = countsOf(facts);

  it("are counted from what the app shows", () => {
    expect(counts).toMatchObject({
      state: "ready",
      limits: [],
      pages: 1,
      routes: 4,
      routesWithoutSuccess: 1,
      requests: 5,
      // Nothing starts the one in unused.js.
      requestsWithoutPage: 1,
      // /api/nothing and /api/items/…
      requestsWithoutRoute: 2,
      requestsNoRouteAnswers: 2,
    });
    expect(counts.screensNotSeen).toBeLessThanOrEqual(counts.screens);
  });

  it("are added up, and a project that failed is not forgotten", () => {
    const one: Measured = {
      name: "a/b",
      commit: "c",
      group: "studied",
      seconds: 2,
      peakMb: 300,
      failed: null,
      print: "x",
      counts,
    };
    const lines = summaryOf([
      one,
      one,
      { ...one, seconds: 60, failed: "SCAN_TIMEOUT", counts: null, print: null },
    ]);
    expect(lines[0]).toBe("projects 3: ready 2, partial 0, unsupported 0, empty 0, failed 1");
    expect(lines[1]).toBe("time     middle 2 s, longest 60 s; memory at most 300 MB");
    expect(lines.find((line) => line.startsWith("requests without a page"))).toMatch(
      /2 of +10 = +20\.0 %/,
    );
  });
});

describe("what is kept about other people's projects", () => {
  const folder = join(import.meta.dirname, "projects");
  const names = new Set(
    (JSON.parse(readFileSync(join(folder, "projects.json"), "utf8")) as Measured[]).map(
      ({ name, commit }) => `${name}@${commit}`,
    ),
  );

  it("is a name, a commit, and numbers", () => {
    const files = readdirSync(join(folder, "results"));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const { projects } = JSON.parse(readFileSync(join(folder, "results", file), "utf8")) as {
        projects: Measured[];
      };
      for (const { name, commit, group, failed, print, counts, ...rest } of projects) {
        expect(names.has(`${name}@${commit}`)).toBe(true);
        expect(group).toMatch(/^(studied|untouched|slow)$/);
        expect(failed ?? "SCAN").toMatch(/^[A-Z_]+$/);
        expect(print ?? "0").toMatch(/^[0-9a-f]+$/);
        const { state, limits, ...numbers } = counts ?? { state: "ready", limits: [] };
        expect(state).toMatch(/^(ready|partial|unsupported|empty)$/);
        expect(limits.join("")).toMatch(/^[a-z]*$/);
        for (const value of [...Object.values(numbers), ...Object.values(rest)])
          expect(value === null || typeof value === "number").toBe(true);
      }
    }
  });
});
