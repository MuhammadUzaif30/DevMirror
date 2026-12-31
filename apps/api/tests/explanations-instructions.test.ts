import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { DEFAULT_AI_INSTRUCTIONS } from "../src/config/ai.js";
import { loadInstructions } from "../src/explanations/instructions.js";

const folder = new URL("../src/explanations/instructions/", import.meta.url);

/**
 * Stored texts belong to a version. Whoever changes a file here would mix texts of two
 * different instructions: make a new file with a new name instead, and set
 * DEVMIRROR_AI_INSTRUCTIONS or the default in config/ai.ts to it.
 */
const KNOWN: Record<string, string> = {
  "v4.project.txt": "8709609f762a9714bedfd52857db6260d092ff36703d62996d7daaad976863f9",
  "v4.txt": "6c295c62d4b4fc591a3e6bfb4ecf981a8f6f954fd345d75824eee64d37c1e20d",
  "v5.project.txt": "36ee3ba842742eeace5a3ebca3d756e803cc8accbf55759d092e81858c1a0ed9",
  "v5.txt": "492c17c7357dd58b7e481211bd33c74ded52338ee613f78a36d21eb92fe89b5e",
  "v6.project.txt": "36ee3ba842742eeace5a3ebca3d756e803cc8accbf55759d092e81858c1a0ed9",
  "v6.txt": "ac563b41759683fd80977a53028be6d341a81f67ce213df79b9cf1a41af2f502",
};

describe("the instructions for the AI", () => {
  it("never change under the same name", () => {
    const found = Object.fromEntries(
      readdirSync(folder).map((name) => [
        name,
        createHash("sha256")
          .update(readFileSync(new URL(name, folder)))
          .digest("hex"),
      ]),
    );
    expect(found).toEqual(KNOWN);
  });

  it("are there for the default version, with the project's part only where it belongs", () => {
    const { version, forItems, forProject } = loadInstructions(DEFAULT_AI_INSTRUCTIONS);
    expect(version).toBe(DEFAULT_AI_INSTRUCTIONS);
    expect(forItems).not.toContain("X…");
    expect(forProject.startsWith(forItems)).toBe(true);
    expect(forProject).toContain("project (X…)");
  });

  it("can be exchanged with two files and a setting", () => {
    const other = mkdtempSync(join(tmpdir(), "devmirror-instructions-"));

    try {
      const url = pathToFileURL(`${other}/`);
      writeFileSync(join(other, "v9.txt"), "Better ones.\n");
      expect(() => loadInstructions("v9", url)).toThrow(
        'no instructions for the AI with the version "v9"',
      );
      writeFileSync(join(other, "v9.project.txt"), "And the project.\n");
      expect(loadInstructions("v9", url)).toEqual({
        version: "v9",
        forItems: "Better ones.",
        forProject: "Better ones.\n\nAnd the project.",
      });
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  it.each(["../v4", "v4.project", "V4", ""])("reads nothing for the version %j", (version) => {
    expect(() => loadInstructions(version)).toThrow("does not have the right form");
  });

  it("are a part of the image", () => {
    // tsc copies no text files; the Dockerfile does it, as for the migrations.
    const dockerfile = readFileSync(new URL("../Dockerfile", import.meta.url), "utf8");
    expect(dockerfile).toContain("src/explanations/instructions");
  });
});
