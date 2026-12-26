import { describe, expect, it } from "vitest";
import { summarizeLinks } from "../src/analysis/relation-summary.js";
import { OUTCOMES } from "../src/scanner/references.js";
import { linkSources } from "./link-fixtures.js";
import { unresolvedLines } from "../../web/src/analysis-text.js";

describe("summarizeLinks", () => {
  it("counts calls as often as they are written, external ones apart from unresolved", async () => {
    const { links } = await linkSources({
      "package.json": '{ "dependencies": { "left": "1" } }\n',
      "all.ts": 'export * from "./a";\nexport * from "./b";\n',
      "a.ts": "export function twin() {}\n",
      "b.ts": "export function twin() {}\n",
      "main.ts": `import left from "left";
import { twin } from "./all";
function here() {}
here(); here();
twin(); twin(); twin();
left(); parseInt("1");
unknown(); here().then();
`,
      "readme.md": "x\n",
    });
    expect(summarizeLinks(links)).toEqual({
      files: { resolved: 4, limit_reached: 0, timed_out: 0 },
      types: {
        IMPORTS: { detected: 2, inferred: 0, uncertain: 0 },
        RE_EXPORTS: { detected: 2, inferred: 0, uncertain: 0 },
        // Relations are counted once: here, left; the two candidates of twin.
        CALLS: { detected: 2, inferred: 0, uncertain: 2 },
        EXTENDS: { detected: 0, inferred: 0, uncertain: 0 },
        IMPLEMENTS: { detected: 0, inferred: 0, uncertain: 0 },
        HANDLES: { detected: 0, inferred: 0, uncertain: 0 },
      },
      packages: 1,
      routes: 0,
      // here x3, one ambiguous call written three times, left and parseInt.
      calls: { resolved: 3, ambiguous: 3, external: 2, unresolved: 2 },
      unresolved: { call_builtin: 1, call_undeclared: 1, call_member: 1 },
    });
  });

  it("a repository without references", () => {
    const summary = summarizeLinks({ packages: [], routes: [], relations: [], outcomes: [null] });
    expect(summary.files).toEqual({ resolved: 0, limit_reached: 0, timed_out: 0 });
    expect(summary.unresolved).toEqual({});
  });

  it("the web page has a text for every reason that is unresolved, and only for those", () => {
    const silent = OUTCOMES.filter((reason) => unresolvedLines({ [reason]: 1 }).length !== 1);
    expect(silent).toEqual(["call_builtin", "heritage_builtin"]);
  });
});
