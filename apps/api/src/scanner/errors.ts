/**
 * Why a scan was refused. Fixed codes only: an error never carries a path, a
 * file's contents or any other text from the archive.
 */
export const SCAN_ERROR_CODES = [
  // Limits.
  "ARCHIVE_TOO_LARGE",
  "EXTRACTED_TOO_LARGE",
  "TOO_MANY_ENTRIES",
  "TOO_MANY_FILES",
  // The archive is not what `git archive` produces, or is unsafe.
  "ARCHIVE_INVALID",
  "ARCHIVE_UNSAFE_PATH",
  "ARCHIVE_UNSUPPORTED_ENTRY",
  "COMMIT_MISMATCH",
  // The scanner itself.
  "SCANNER_BUSY",
  "SCANNER_BAD_REQUEST",
  "SCANNER_FAILED",
] as const;

export type ScanErrorCode = (typeof SCAN_ERROR_CODES)[number];

export class ScanError extends Error {
  readonly code: ScanErrorCode;

  /** `detail` names the rule that failed; it is fixed text, never archive text. */
  constructor(code: ScanErrorCode, detail = "") {
    super(detail === "" ? code : `${code}: ${detail}`);
    this.name = "ScanError";
    this.code = code;
  }
}
