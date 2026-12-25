import {
  type FileReferences,
  MAX_FACT_BYTES_PER_FILE,
  decodeReferences,
  encodeReferences,
  noReferences,
} from "./references.js";
import {
  PARSE_STATUSES,
  type ParseStatus,
  type SymbolFact,
  decodeSymbol,
  encodeSymbol,
  mayHaveSymbols,
} from "./symbols.js";

/** Everything the parser process says about one file. */
export interface FileParse {
  status: ParseStatus;
  symbols: SymbolFact[];
  /** Symbols left out because of their name: computed, a string or number, or too long. */
  skippedNames: number;
  references: FileReferences;
}

/** The answer for a file that was not parsed, or not to its end. */
export const withoutSymbols = (status: ParseStatus): FileParse => ({
  status,
  symbols: [],
  skippedNames: 0,
  references: noReferences(),
});

const isEmpty = (references: FileReferences) =>
  JSON.stringify(references) === JSON.stringify(noReferences());

/**
 * The parser's answer for one file, from one JSON line; undefined if not
 * exact. A skipped name takes at least one of the file's bytes, so the total of
 * a scan can never exceed what the worker accepts.
 */
export function decodeFileParse(
  line: string,
  lines: number,
  bytes: number,
  maxSymbols: number,
): FileParse | undefined {
  let record: unknown;

  try {
    record = JSON.parse(line);
  } catch {
    return undefined;
  }

  if (!Array.isArray(record) || record.length !== 4) {
    return undefined;
  }

  const [status, rows, skippedNames, answer] = record as unknown[];

  if (
    !PARSE_STATUSES.includes(status as ParseStatus) ||
    !Array.isArray(rows) ||
    rows.length > (mayHaveSymbols(status as ParseStatus) ? maxSymbols : 0) ||
    !Number.isSafeInteger(skippedNames) ||
    (skippedNames as number) < 0 ||
    (skippedNames as number) > bytes
  ) {
    return undefined;
  }

  const symbols: SymbolFact[] = [];

  for (const row of rows) {
    const symbol = decodeSymbol(row, symbols, lines);

    if (!symbol) {
      return undefined;
    }

    symbols.push(symbol);
  }

  const references =
    // The parser stops at MAX_FACT_BYTES_PER_FILE; statics and counts are extra.
    Buffer.byteLength(JSON.stringify(answer)) <= MAX_FACT_BYTES_PER_FILE + 50_000
      ? decodeReferences(answer, symbols, lines, bytes)
      : undefined;

  // A file that was not parsed says nothing about other code either.
  if (!mayHaveSymbols(status as ParseStatus) && references && !isEmpty(references)) {
    return undefined;
  }

  return (
    references && {
      status: status as ParseStatus,
      symbols,
      skippedNames: skippedNames as number,
      references,
    }
  );
}

export function encodeFileParse({ status, symbols, skippedNames, references }: FileParse): string {
  return (
    JSON.stringify([
      status,
      symbols.map(encodeSymbol),
      skippedNames,
      encodeReferences(references),
    ]) + "\n"
  );
}
