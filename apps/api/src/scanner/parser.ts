// The parser process: started by parsing.ts, killed by it whenever a file
// takes too long. Reads one file at a time from standard input (a header line
// [extension, bytes, lines, max symbols], then the bytes) and answers each
// with one line. It holds no secret, opens no connection and never runs what
// it reads. Its answers are not trusted either: parsing.ts checks them.
import { extractSymbols } from "./extract.js";
import { type FileParse, encodeFileParse } from "./symbols.js";

function parse(extension: string, text: string, lines: number, maxSymbols: number): FileParse {
  try {
    return extractSymbols(extension, text, lines, maxSymbols);
  } catch (error) {
    // Too deep a nesting ends in a full stack. Anything else is a defect of
    // the parser. parsing.ts replaces this process in both cases.
    return {
      status: error instanceof RangeError ? "too_complex" : "not_parsed",
      symbols: [],
      skippedNames: 0,
    };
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
    process.stdout.write(encodeFileParse(parse(extension, text, lines, maxSymbols)));
  }
}
