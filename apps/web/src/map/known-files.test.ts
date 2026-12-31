import { describe, expect, it } from "vitest";
import { knownFile } from "./known-files";

describe("what a file is, by its name", () => {
  it.each([
    ["client/vercel.json", /Vercel/],
    ["package.json", /packages that this code needs/],
    ["api/package-lock.json", /exact version/],
    ["README.md", /Explains the project/],
    [".github/workflows/ci.yml", /GitHub runs/],
    ["src/a.test.ts", /^A test/],
    ["src/a.CSS", /^Styles/],
  ])("%s", (path, text) => expect(knownFile(path)).toMatch(text));

  it("is not guessed for any other file", () => {
    for (const path of ["src/users.ts", "vercel.json.ts", "data.json", "ci.yml", "package.json/a"])
      expect(knownFile(path)).toBeUndefined();
  });
});
