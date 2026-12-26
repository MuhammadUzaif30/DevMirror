import { INVISIBLE } from "../analysis-text";

/** Source files as the page shows them: lines, marks and characters that cannot be seen. */
export interface Lines {
  startLine: number;
  endLine: number;
}

/** As in the parsers and on GitHub: a line ends with a line feed, nothing else. */
export function lineCount(text: string): number {
  let lines = 1;

  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) lines += 1;

  return text === "" ? 0 : text.endsWith("\n") ? lines - 1 : lines;
}

/** With more lines than this, the page would stand still for seconds. */
export const MAX_LINES = 100_000;

export const lineNumbers = (lines: number) =>
  Array.from({ length: lines }, (_, index) => index + 1).join("\n");

/** Lines that this file has, or none. */
export function linesWithin(marked: Lines | undefined, lines: number): Lines | undefined {
  return marked === undefined || marked.startLine > lines
    ? undefined
    : { startLine: marked.startLine, endLine: Math.min(marked.endLine, lines) };
}

/** The text before, in and after the marked lines. */
export function cut(text: string, marked: Lines | undefined): [string, string, string] {
  if (!marked) {
    return [text, "", ""];
  }

  let start = 0;
  let line = 1;

  for (; line < marked.startLine; line += 1) start = text.indexOf("\n", start) + 1;

  let end = start;

  for (; line <= marked.endLine; line += 1) {
    const next = text.indexOf("\n", end);
    end = next === -1 ? text.length : next + 1;
  }

  return [text.slice(0, start), text.slice(start, end), text.slice(end)];
}

// Everything that has no shape of its own or changes the order of what is around
// it: controls (escape sequences too), zero-width and other invisible characters,
// bidirectional overrides, odd blanks, and line separators that are no line here.
// The carriage return of a Windows line end is the only one that is left out.
const UNSEEN = new RegExp(String.raw`\r(?=\n)|(?![ \n\t])[${INVISIBLE}]`, "gu");

/** Each of them becomes an element; so many that the page would stand still become plain text. */
export const MAX_UNSEEN_ELEMENTS = 5_000;

export type Piece = string | { code: string };

/** The same text in pieces, with a name such as "U+202E" for each character that cannot be seen. */
export function pieces(text: string): Piece[] {
  const found: Piece[] = [];
  let plain = "";
  let from = 0;
  let elements = 0;

  for (const { 0: character, index } of text.matchAll(UNSEEN)) {
    plain += text.slice(from, index);
    from = index + character.length;

    if (character === "\r" && text[from] === "\n") {
      continue;
    }

    const code = `U+${(character.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, "0")}`;

    if (elements < MAX_UNSEEN_ELEMENTS) {
      elements += 1;
      if (plain !== "") found.push(plain);
      found.push({ code });
      plain = "";
    } else {
      plain += `[${code}]`;
    }
  }

  plain += text.slice(from);
  if (plain !== "") found.push(plain);
  return found;
}

/** One part of a path for an address, or nothing if it would lead somewhere else. */
function segment(name: string): string | undefined {
  try {
    return name === "" || name === "." || name === ".." ? undefined : encodeURIComponent(name);
  } catch {
    // Half of a surrogate pair: no address can hold it.
    return undefined;
  }
}

/** The same file, commit and lines on GitHub. Nothing for a path that cannot be a file there. */
export function gitHubUrl(
  { repository, commitSha, path }: { repository: string; commitSha: string; path: string },
  marked?: Lines,
): string | undefined {
  const segments = path.split("/").map(segment);

  if (segments.includes(undefined)) {
    return undefined;
  }

  const lines =
    marked === undefined
      ? ""
      : marked.startLine === marked.endLine
        ? `#L${marked.startLine}`
        : `#L${marked.startLine}-L${marked.endLine}`;
  // Without "plain", GitHub renders some files and shows no lines.
  return `https://github.com/${repository}/blob/${commitSha}/${segments.join("/")}?plain=1${lines}`;
}
