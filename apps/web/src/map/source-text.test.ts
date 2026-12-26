import { describe, expect, it } from "vitest";
import {
  MAX_UNSEEN_ELEMENTS,
  cut,
  gitHubUrl,
  lineCount,
  lineNumbers,
  linesWithin,
  pieces,
} from "./source-text";

/** As text, with each unseen character in braces. */
const shown = (text: string) =>
  pieces(text)
    .map((piece) => (typeof piece === "string" ? piece : `{${piece.code}}`))
    .join("");

describe("lines", () => {
  it.each([
    ["", 0],
    ["a", 1],
    ["a\n", 1],
    ["a\nb", 2],
    ["a\n\n", 2],
    ["\n", 1],
    // Neither a lone carriage return nor a Unicode separator is a line, as in the parsers.
    ["a\rb\u2028c\u2029d\u0085e\n", 1],
    ["a\r\nb\r\n", 2],
  ])("%j has %i", (text, lines) => {
    expect(lineCount(text)).toBe(lines);
  });

  it("numbers them all", () => {
    expect(lineNumbers(3)).toBe("1\n2\n3");
  });

  it("cuts out exactly the marked ones", () => {
    const text = "one\ntwo\nthree\nfour";
    expect(cut(text, undefined)).toEqual([text, "", ""]);
    expect(cut(text, { startLine: 1, endLine: 1 })).toEqual(["", "one\n", "two\nthree\nfour"]);
    expect(cut(text, { startLine: 2, endLine: 3 })).toEqual(["one\n", "two\nthree\n", "four"]);
    expect(cut(text, { startLine: 4, endLine: 4 })).toEqual(["one\ntwo\nthree\n", "four", ""]);
  });

  it("marks nothing that the file does not have", () => {
    expect(linesWithin({ startLine: 5, endLine: 6 }, 4)).toBeUndefined();
    expect(linesWithin({ startLine: 4, endLine: 9 }, 4)).toEqual({ startLine: 4, endLine: 4 });
    expect(linesWithin(undefined, 4)).toBeUndefined();
  });
});

describe("characters that cannot be seen", () => {
  it("leaves ordinary text as it is", () => {
    const text =
      'const a = "<b>&amp;</b>"; // caf\u00e9 \u65e5\u672c \u05e9\u05dc\u05d5\u05dd \\u{202e}\n\tb\n';
    expect(pieces(text)).toEqual([text]);
  });

  it.each([
    ["a right-to-left override", "\u202e", "U+202E"],
    ["an isolate", "\u2066", "U+2066"],
    ["a right-to-left mark", "\u200f", "U+200F"],
    ["a zero-width space", "\u200b", "U+200B"],
    ["a byte order mark", "\ufeff", "U+FEFF"],
    ["a soft hyphen", "\u00ad", "U+00AD"],
    ["a no-break space", "\u00a0", "U+00A0"],
    ["a filler", "\u3164", "U+3164"],
    ["an escape", "\u001b", "U+001B"],
    ["a null", "\0", "U+0000"],
    ["a delete", "\u007f", "U+007F"],
    ["a lone carriage return", "\r", "U+000D"],
    ["a line separator", "\u2028", "U+2028"],
    ["a variation selector", "\ufe0f", "U+FE0F"],
    ["an annotation mark", "\ufff9", "U+FFF9"],
    ["a private character", "\ue000", "U+E000"],
    ["an unassigned character", "\u0378", "U+0378"],
    ["a noncharacter", "\uffff", "U+FFFF"],
    ["a blank braille pattern", "\u2800", "U+2800"],
    ["a joiner without a shape", "\u2d7f", "U+2D7F"],
    ["a blank hieroglyph", "\u{13441}", "U+13441"],
    ["a null notehead", "\u{1d159}", "U+1D159"],
    ["half of a pair", "\ud800", "U+D800"],
    ["a tag character", "\u{e0041}", "U+E0041"],
  ])("names %s", (_name, character, code) => {
    expect(shown(`a${character}b`)).toBe(`a{${code}}b`);
  });

  it("leaves out the carriage returns of Windows line ends only", () => {
    expect(shown("a\r\nb\r\r\nc")).toBe("a\nb{U+000D}\nc");
  });

  it("stays fast with very many of them, and still shows each", () => {
    const text = "\u200b".repeat(MAX_UNSEEN_ELEMENTS + 3) + "end";
    const all = pieces(text);
    expect(all).toHaveLength(MAX_UNSEEN_ELEMENTS + 1);
    expect(all.at(-1)).toBe("[U+200B][U+200B][U+200B]end");
  });
});

describe("the link to GitHub", () => {
  const file = { repository: "octo/hello", commitSha: "a".repeat(40) };

  it("is for the same commit and lines", () => {
    const base = `https://github.com/octo/hello/blob/${"a".repeat(40)}/src/a.ts?plain=1`;
    expect(gitHubUrl({ ...file, path: "src/a.ts" })).toBe(base);
    expect(gitHubUrl({ ...file, path: "src/a.ts" }, { startLine: 3, endLine: 3 })).toBe(
      `${base}#L3`,
    );
    expect(gitHubUrl({ ...file, path: "src/a.ts" }, { startLine: 3, endLine: 9 })).toBe(
      `${base}#L3-L9`,
    );
  });

  it.each(["a/../../../../evil/x", "..", "./a", "a//b", "", "/a", "a/", "a\ud800"])(
    "is not made for %j",
    (path) => {
      expect(gitHubUrl({ ...file, path })).toBeUndefined();
    },
  );

  it("stays on that file, whatever it is called", () => {
    for (const path of [
      "a?b#c",
      "100%/%2e%2e",
      "\u202e.ts",
      'x" onclick="y',
      "a\\b",
      "a b/@x:1",
      "%2e%2e/a",
      "...",
    ]) {
      const url = new URL(gitHubUrl({ ...file, path }) ?? "");
      expect(url.origin).toBe("https://github.com");
      expect(url.search).toBe("?plain=1");
      expect(url.hash).toBe("");
      const [, owner, name, blob, sha, ...rest] = url.pathname.split("/");
      expect([owner, name, blob, sha]).toEqual(["octo", "hello", "blob", "a".repeat(40)]);
      expect(rest.map(decodeURIComponent).join("/")).toBe(path);
    }
  });
});
