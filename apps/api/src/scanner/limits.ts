/**
 * The scan limits (PROJECT_CONTEXT.md Section 13, plus the entry-count and
 * path-length limits of ADR 0004). Each is a setting of the worker that may
 * only LOWER the default: the scanner container's memory is sized for these
 * values, so raising one needs a measurement and a code change. The scanner
 * applies the same ceiling again to whatever the worker sends.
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
}

export const SCAN_LIMITS: Readonly<ScanLimits> = {
  maxArchiveBytes: 50_000_000,
  maxExtractedBytes: 200_000_000,
  maxEntries: 100_000,
  maxFiles: 5_000,
  maxFileBytes: 1_000_000,
  maxPathBytes: 1_024,
  maxPathDepth: 20,
};

export const SCAN_LIMIT_SETTINGS: Readonly<Record<keyof ScanLimits, string>> = {
  maxArchiveBytes: "DEVMIRROR_SCAN_MAX_ARCHIVE_BYTES",
  maxExtractedBytes: "DEVMIRROR_SCAN_MAX_EXTRACTED_BYTES",
  maxEntries: "DEVMIRROR_SCAN_MAX_ENTRIES",
  maxFiles: "DEVMIRROR_SCAN_MAX_FILES",
  maxFileBytes: "DEVMIRROR_SCAN_MAX_FILE_BYTES",
  maxPathBytes: "DEVMIRROR_SCAN_MAX_PATH_BYTES",
  maxPathDepth: "DEVMIRROR_SCAN_MAX_PATH_DEPTH",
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
