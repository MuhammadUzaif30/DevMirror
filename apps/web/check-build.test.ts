import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { classesOf, piecesOf, publicOf, samplesIn } from "./check-build";
import { makeFromSamples } from "./make-example";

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
      "/w/docs/contract/thumbify.sample.json",
      "/w/apps/web/src/project/SamplePage.tsx",
      "/w/apps/web/src/project/sample.ts",
      "/w/apps/web/src/project/api-source.ts",
    ];
    expect(samplesIn([{ ...clean, modules }], [])).toHaveLength(4);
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

describe("the public example of the homepage", () => {
  const written = read("explanations.sample.json");
  const file = readFileSync(new URL("./src/home/example.json", import.meta.url), "utf8");
  const example = JSON.parse(file) as ReturnType<typeof makeFromSamples>;
  const published = piecesOf(example);
  const pieces = [...piecesOf(written)];
  const secret = pieces.find((piece) => !published.has(piece)) as string;
  const open = pieces.find((piece) => published.has(piece)) as string;
  const chunk = {
    name: "assets/example.js",
    text: "",
    modules: ["/w/apps/web/src/home/example.json"],
  };
  const found = (one: Partial<typeof chunk>) =>
    samplesIn([{ ...chunk, ...one }], pieces, [], published);

  it("is allowed to say its own texts", () => {
    expect(published.size).toBeGreaterThan(40);
    expect(found({ text: `x="${open}"` })).toEqual([]);
    expect(found({ text: file })).toEqual([]);
  });

  it("is not allowed to say any other text of the samples", () => {
    expect(secret).toBeTruthy();
    expect(found({ text: `x="${open}",y="${secret}"` })).toEqual([
      `assets/example.js says "${secret}"`,
    ]);
  });

  it("never makes a sentence public that was written by hand", () => {
    const byHand = piecesOf(read("purposes.sample.json"));
    const sentence = [...byHand].find((piece) => piece.split(" ").length > 5) as string;
    const path = "server/controllers/ThumbnailController.ts";
    expect(byHand.has(path)).toBe(true);
    const own = publicOf([sentence, path], byHand);
    expect([...own]).toEqual([path]);
    // There is none in the file.
    expect(publicOf(example, byHand)).toEqual(published);
  });

  it("is the only file that may say them", () => {
    const text = `x="${open}"`;
    const failure = [`assets/example.js says "${open}"`];
    expect(found({ text, modules: ["/w/apps/web/src/App.tsx"] })).toEqual(failure);
    expect(found({ text, modules: [...chunk.modules, "/w/apps/web/src/App.tsx"] })).toEqual(
      failure,
    );
    expect(found({ text, modules: ["/w/other/home/example.json"] })).toEqual(failure);
    expect(found({ text, modules: [] })).toEqual(failure);
  });

  it("is what the script makes of the samples, without a change by hand", () => {
    expect(example).toEqual(makeFromSamples());
  });

  it("has no text of a file, no person, no address and no ID from elsewhere", () => {
    expect(file).not.toMatch(/[\w.+-]+@[\w-]+\.\w/);
    expect(file).not.toMatch(/https?:|github\.com|www\./i);
    expect(file).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i);
    expect(file).not.toMatch(/\b[0-9a-f]{40}\b/i);
    const known = new Set<unknown>();
    JSON.stringify(example, (key, value: unknown) => {
      if (["fileId", "analysisId", "commitSha"].includes(key)) known.add(value);
      return value;
    });
    expect([...known]).toEqual([""]);
    expect(example.overview.evidence).toEqual([]);
    // All of it is for one request.
    expect(example.watched).toHaveLength(1);
    const whole = example.flows.filter(({ targets }) =>
      targets.some(({ groups }) => groups.length > 0),
    );
    expect(whole.map(({ id }) => id)).toEqual(example.watched);
  });
});
