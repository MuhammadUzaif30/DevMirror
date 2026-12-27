/**
 * The scan limits (PROJECT_CONTEXT.md Section 13, plus the entry-count and
 * path-length limits of ADR 0004, the parsing limits of ADR 0005 and the limits
 * for relations of ADR 0006). Each is a setting of the worker that may only
 * LOWER the default: the scanner container's memory is sized for these values,
 * so raising one needs a measurement and a code change. The scanner applies the
 * same ceiling again to whatever the worker sends.
 */
export interface ScanLimits {
  /** Compressed archive bytes (50 MB). Exceeded: the repository is rejected. */
  maxArchiveBytes: number;
  /** Every decompressed byte: headers, padding and skipped files too (200 MB). */
  maxExtractedBytes: number;
  /** Archive entries of any kind. */
  maxEntries: number;
  /** Files kept after the exclusions. */
  maxFiles: number;
  /** One file; a larger one is skipped with a warning. */
  maxFileBytes: number;
  /** One path in bytes, without the archive's own top folder; longer: skipped. */
  maxPathBytes: number;
  /** Folders above a file; deeper: skipped. */
  maxPathDepth: number;
  /** Parsing one file; longer: its process is killed and the file marked. */
  maxFileParseMs: number;
  /** All parsing of one scan, with kills and restarts; then the rest is not parsed. */
  maxParseMs: number;
  /** Source given to the parser in one scan; then the rest is not parsed. */
  maxParsedBytes: number;
  /** Files whose parser had to be killed; then the rest is not parsed. */
  maxKilledFiles: number;
  /** Only the first symbols of a file are kept. */
  maxSymbolsPerFile: number;
  /** Symbols of one scan; then the rest is not parsed. */
  maxSymbols: number;
  /** One package.json, tsconfig.json or similar; a larger one is not read for imports. */
  maxConfigFileBytes: number;
  /** All of them together; the rest is not read. */
  maxConfigBytes: number;
  /** Resolving the references of all files; then the rest is only counted. */
  maxResolveMs: number;
  /** Relations and routes of one file; the rest is only counted. */
  maxRelationsPerFile: number;
  /** The same for the whole scan. */
  maxRelations: number;
  /** Following the code of the whole repository; then only what was found is told. */
  maxTraceMs: number;
}

export const SCAN_LIMITS: Readonly<ScanLimits> = {
  maxArchiveBytes: 50_000_000,
  maxExtractedBytes: 200_000_000,
  maxEntries: 100_000,
  maxFiles: 5_000,
  maxFileBytes: 1_000_000,
  maxPathBytes: 1_024,
  maxPathDepth: 20,
  maxFileParseMs: 2_000,
  maxParseMs: 60_000,
  maxParsedBytes: 60_000_000,
  maxKilledFiles: 20,
  maxSymbolsPerFile: 2_000,
  maxSymbols: 150_000,
  maxConfigFileBytes: 256_000,
  maxConfigBytes: 8_000_000,
  maxResolveMs: 30_000,
  maxRelationsPerFile: 2_000,
  maxRelations: 200_000,
  maxTraceMs: 45_000,
};

export const SCAN_LIMIT_SETTINGS: Readonly<Record<keyof ScanLimits, string>> = {
  maxArchiveBytes: "DEVMIRROR_SCAN_MAX_ARCHIVE_BYTES",
  maxExtractedBytes: "DEVMIRROR_SCAN_MAX_EXTRACTED_BYTES",
  maxEntries: "DEVMIRROR_SCAN_MAX_ENTRIES",
  maxFiles: "DEVMIRROR_SCAN_MAX_FILES",
  maxFileBytes: "DEVMIRROR_SCAN_MAX_FILE_BYTES",
  maxPathBytes: "DEVMIRROR_SCAN_MAX_PATH_BYTES",
  maxPathDepth: "DEVMIRROR_SCAN_MAX_PATH_DEPTH",
  maxFileParseMs: "DEVMIRROR_SCAN_MAX_FILE_PARSE_MS",
  maxParseMs: "DEVMIRROR_SCAN_MAX_PARSE_MS",
  maxParsedBytes: "DEVMIRROR_SCAN_MAX_PARSED_BYTES",
  maxKilledFiles: "DEVMIRROR_SCAN_MAX_KILLED_FILES",
  maxSymbolsPerFile: "DEVMIRROR_SCAN_MAX_SYMBOLS_PER_FILE",
  maxSymbols: "DEVMIRROR_SCAN_MAX_SYMBOLS",
  maxConfigFileBytes: "DEVMIRROR_SCAN_MAX_CONFIG_FILE_BYTES",
  maxConfigBytes: "DEVMIRROR_SCAN_MAX_CONFIG_BYTES",
  maxResolveMs: "DEVMIRROR_SCAN_MAX_RESOLVE_MS",
  maxRelationsPerFile: "DEVMIRROR_SCAN_MAX_RELATIONS_PER_FILE",
  maxRelations: "DEVMIRROR_SCAN_MAX_RELATIONS",
  maxTraceMs: "DEVMIRROR_SCAN_MAX_TRACE_MS",
};

export const SCAN_LIMIT_NAMES = Object.keys(SCAN_LIMITS) as (keyof ScanLimits)[];

/** A positive whole number setting of at most `maximum`; unset or empty: the default. */
export function readLimit(
  environment: NodeJS.ProcessEnv,
  name: string,
  defaultValue: number,
  maximum = defaultValue,
): number {
  const value = environment[name]?.trim() ?? "";

  if (value === "") {
    return defaultValue;
  }

  if (!/^[1-9][0-9]{0,14}$/.test(value) || Number(value) > maximum) {
    throw new Error(`${name} must be a whole number from 1 to ${maximum}.`);
  }

  return Number(value);
}

export function loadScanLimits(environment: NodeJS.ProcessEnv = process.env): ScanLimits {
  return Object.fromEntries(
    SCAN_LIMIT_NAMES.map((name) => [
      name,
      readLimit(environment, SCAN_LIMIT_SETTINGS[name], SCAN_LIMITS[name]),
    ]),
  ) as unknown as ScanLimits;
}

/** Limits received over the socket: exactly these fields, none above its ceiling. */
export function parseScanLimits(value: unknown): ScanLimits | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }

  const record = value as Record<string, unknown>;

  if (Object.keys(record).length !== SCAN_LIMIT_NAMES.length) {
    return undefined;
  }

  for (const name of SCAN_LIMIT_NAMES) {
    const limit = record[name];

    if (
      !Number.isInteger(limit) ||
      (limit as number) < 1 ||
      (limit as number) > SCAN_LIMITS[name]
    ) {
      return undefined;
    }
  }

  return record as unknown as ScanLimits;
}
