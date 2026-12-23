/**
 * What parsing one file may tell the rest of the system. These shapes leave a
 * process that has read hostile text, so both the scanner (from its parser)
 * and the worker (from the scanner) check them with the functions below.
 */
export const SYMBOL_KINDS = [
  "function",
  "class",
  "method",
  "interface",
  "type_alias",
  "enum",
  "namespace",
  "variable",
] as const;

export type SymbolKind = (typeof SYMBOL_KINDS)[number];

export interface SymbolFact {
  kind: SymbolKind;
  /** An identifier or private name; "default" and "constructor" are the only fixed ones. */
  name: string;
  /** The name after its containers, joined by dots: "Service.start". */
  qualifiedName: string;
  /** 1-based and inclusive, counted by "\n" like the file's own line count. */
  startLine: number;
  endLine: number;
  /** Position of the containing symbol in the same file, always an earlier one. */
  parent: number | null;
  exported: boolean;
}

/** What became of one JavaScript or TypeScript file. */
export const PARSE_STATUSES = [
  "parsed",
  /** Parsed, but the file has syntax errors: symbols may be missing. */
  "partial",
  /** Generated: never parsed. */
  "skipped",
  "timed_out",
  /** Nested too deeply, or it needed too much memory. */
  "too_complex",
  /** Only the first symbols were kept. */
  "limit_reached",
  /** A limit of the whole run was reached before this file, or the parser failed. */
  "not_parsed",
] as const;

export type ParseStatus = (typeof PARSE_STATUSES)[number];

/** The statuses that can come with symbols. */
const WITH_SYMBOLS: ReadonlySet<ParseStatus> = new Set(["parsed", "partial", "limit_reached"]);

export interface FileParse {
  status: ParseStatus;
  symbols: SymbolFact[];
  /** Symbols left out because of their name: computed, a string or number, or too long. */
  skippedNames: number;
}

export interface ParseSummary {
  /** JavaScript and TypeScript files by status. */
  files: Record<ParseStatus, number>;
  symbols: number;
  skippedNames: number;
}

export const MAX_NAME_BYTES = 256;
export const MAX_QUALIFIED_NAME_BYTES = 1_024;

const PARSABLE = /\.([cm]?[jt]s|[jt]sx)$/i;

/** The file's extension in lower case if it is JavaScript or TypeScript. */
export function parsableExtension(path: string): string | undefined {
  return PARSABLE.exec(path)?.[1]?.toLowerCase();
}

export function mayHaveSymbols(status: ParseStatus): boolean {
  return WITH_SYMBOLS.has(status);
}

export function emptyParseSummary(): ParseSummary {
  return {
    files: Object.fromEntries(PARSE_STATUSES.map((status) => [status, 0])) as Record<
      ParseStatus,
      number
    >,
    symbols: 0,
    skippedNames: 0,
  };
}

const IDENTIFIER = /^#?[\p{ID_Start}$_][\p{ID_Continue}$\u200c\u200d]*$/u;

/**
 * An identifier or private name of bounded length: no blanks, quotes, control
 * characters or lone surrogates, so a name cannot carry other text.
 */
export function isSymbolName(name: string): boolean {
  return (
    name.length <= MAX_NAME_BYTES &&
    IDENTIFIER.test(name) &&
    Buffer.byteLength(name) <= MAX_NAME_BYTES
  );
}

/** Names joined by dots, of bounded length, ending with the symbol's own name. */
export function isQualifiedName(qualifiedName: string, name: string): boolean {
  return (
    qualifiedName.length <= MAX_QUALIFIED_NAME_BYTES &&
    (qualifiedName === name || qualifiedName.endsWith("." + name)) &&
    Buffer.byteLength(qualifiedName) <= MAX_QUALIFIED_NAME_BYTES &&
    qualifiedName.split(".").every(isSymbolName)
  );
}

/** One symbol as a JSON array: names repeat often enough for keys to matter. */
export function encodeSymbol(symbol: SymbolFact): unknown[] {
  return [
    symbol.kind,
    symbol.name,
    symbol.qualifiedName,
    symbol.startLine,
    symbol.endLine,
    symbol.parent,
    symbol.exported,
  ];
}

/**
 * One symbol from an untrusted sender, or undefined. `earlier` holds the
 * symbols of the same file accepted so far, `lines` the file's line count.
 */
export function decodeSymbol(
  value: unknown,
  earlier: readonly SymbolFact[],
  lines: number,
): SymbolFact | undefined {
  if (!Array.isArray(value) || value.length !== 7) {
    return undefined;
  }

  const [kind, name, qualifiedName, startLine, endLine, parent, exported] = value as unknown[];

  if (
    !SYMBOL_KINDS.includes(kind as SymbolKind) ||
    typeof name !== "string" ||
    !isSymbolName(name) ||
    typeof qualifiedName !== "string" ||
    !isQualifiedName(qualifiedName, name) ||
    !Number.isInteger(startLine) ||
    !Number.isInteger(endLine) ||
    (startLine as number) < 1 ||
    (endLine as number) < (startLine as number) ||
    (endLine as number) > lines ||
    typeof exported !== "boolean"
  ) {
    return undefined;
  }

  if (parent !== null) {
    const container = Number.isInteger(parent) ? earlier[parent as number] : undefined;

    // Only a symbol of the file itself is exported, never a member.
    if (!container || !qualifiedName.startsWith(container.qualifiedName + ".") || exported) {
      return undefined;
    }
  }

  return {
    kind: kind as SymbolKind,
    name,
    qualifiedName,
    startLine: startLine as number,
    endLine: endLine as number,
    parent: parent as number | null,
    exported,
  };
}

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

  if (!Array.isArray(record) || record.length !== 3) {
    return undefined;
  }

  const [status, rows, skippedNames] = record as unknown[];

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

  return { status: status as ParseStatus, symbols, skippedNames: skippedNames as number };
}

export function encodeFileParse({ status, symbols, skippedNames }: FileParse): string {
  return JSON.stringify([status, symbols.map(encodeSymbol), skippedNames]) + "\n";
}
