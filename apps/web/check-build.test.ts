import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { classesOf, piecesOf, samplesIn } from "./check-build";

const clean = {
  name: "index.js",
  text: 'const a="Where pages send requests"',
  modules: ["/a/src/App.tsx"],
};
const read = (name: string) =>
  JSON.parse(readFileSync(new URL(`./samples/${name}`, import.meta.url), "utf8")) as unknown;

describe("a production build without samples", () => {
  const pieces = piecesOf(read("purposes.sample.json"));

  it("knows the texts that were written by hand", () => {
    expect(pieces.size).toBeGreaterThan(200);
    expect([...pieces].some((piece) => piece.includes("video thumbnail"))).toBe(true);
  });

  it("knows the texts of the AI for the preview", () => {
    const own = piecesOf(read("explanations.sample.json"));
    expect(own.size).toBeGreaterThan(80);
    const [text = ""] = own;
    expect(samplesIn([{ ...clean, text: `x("${text}")` }], own)).not.toEqual([]);
  });

  it("accepts files without them", () => {
    expect(samplesIn([clean], pieces)).toEqual([]);
  });

  it("finds a text, also where the build has written its quotes in another way", () => {
    const text = `x("It\\u2019s here: Shows how your thumbnail and title would look on a YouTube page.")`;
    const own = piecesOf([
      "It\u2019s here: Shows how your thumbnail and title would look on a YouTube page.",
    ]);
    expect(samplesIn([{ ...clean, text }], own)).toHaveLength(1);
  });

  it("finds the modules of the sample pages", () => {
    const modules = [
      "/w/apps/web/samples/medislot.sample.json",
      "/w/apps/web/src/project/SamplePage.tsx",
      "/w/apps/web/src/project/sample.ts",
      "/w/apps/web/src/project/api-source.ts",
    ];
    expect(samplesIn([{ ...clean, modules }], [])).toHaveLength(3);
  });

  it("finds the classes of the sample code in the styles", () => {
    const classes = classesOf(read("medislot-code.sample.json"));
    expect(classes.size).toBeGreaterThan(10);
    const [one] = [...classes];
    const styles = { name: "index.css", modules: [], text: `.${one}{color:red}` };
    expect(samplesIn([styles], [], classes)).toContain(`index.css has the class ${one}`);
    expect(samplesIn([{ ...styles, text: ".bg-surface{color:red}" }], [], classes)).toEqual([]);
  });
});
