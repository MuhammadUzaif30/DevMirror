// The parser process: started by parsing.ts, killed by it whenever a file
// takes too long. Reads one file at a time from standard input (a header line
// [extension, bytes, lines, max symbols], then the bytes) and answers each
// with one line: the symbols and references, a tab, and the code in the form
// that flows are traced in (code.ts), which can be missing. It holds no secret, opens no connection and never runs what
// it reads. Its answers are not trusted either: parsing.ts checks them.
import { type FileParse, encodeFileParse, withoutSymbols } from "./answer.js";
import { extractFile } from "./extract.js";
import { lowerFile } from "./lower.js";

let code: string | null = null;

function parse(extension: string, text: string, lines: number, maxSymbols: number): FileParse {
  code = null;

  try {
    return extractFile(extension, text, lines, maxSymbols, (file, lineAt) => {
      try {
        code = lowerFile(file, lineAt);
      } catch {
        // Nested too deeply: the symbols may still be found.
      }
    });
  } catch (error) {
    code = null;
    // Too deep a nesting ends in a full stack. Anything else is a defect of
    // the parser. parsing.ts replaces this process in both cases.
    return withoutSymbols(error instanceof RangeError ? "too_complex" : "not_parsed");
  }
}

let pending = Buffer.alloc(0);
let header: [extension: string, bytes: number, lines: number, maxSymbols: number] | undefined;

process.stdout.write("ready\n");

for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
  pending = Buffer.concat([pending, chunk]);

  if (!header) {
    const newline = pending.indexOf(10);

    if (newline === -1) {
      continue;
    }

    header = JSON.parse(pending.toString("utf8", 0, newline)) as typeof header & object;
    pending = pending.subarray(newline + 1);
  }

  const [extension, bytes, lines, maxSymbols] = header;

  if (pending.length >= bytes) {
    const text = pending.toString("utf8", 0, bytes);
    pending = Buffer.alloc(0);
    header = undefined;
    const answer = encodeFileParse(parse(extension, text, lines, maxSymbols)).trimEnd();
    process.stdout.write(code === null ? `${answer}\n` : `${answer}\t${code}\n`);
  }
}
