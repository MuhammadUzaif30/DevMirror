import type {
  AnalysisFile,
  AnalysisRelation,
  AnalysisRun,
  Confidence,
  ParseStatus,
} from "@devmirror/shared";

/** Fixed texts for the API's fixed codes; an unknown code is never shown as is. */
const FAILURES: Readonly<Record<string, string>> = {
  ARCHIVE_TOO_LARGE: "The repository is too large: its compressed archive exceeds 50 MB.",
  EXTRACTED_TOO_LARGE: "The repository is too large: it exceeds 200 MB uncompressed.",
  TOO_MANY_ENTRIES: "The repository has too many files and folders (limit: 100,000).",
  TOO_MANY_FILES: "The repository has too many source files (limit: 5,000).",
  ARCHIVE_INVALID: "GitHub's archive of this repository could not be read.",
  ARCHIVE_UNSAFE_PATH: "The repository contains unsafe file paths and was refused.",
  ARCHIVE_UNSUPPORTED_ENTRY: "The repository contains unsupported entries and was refused.",
  COMMIT_MISMATCH: "GitHub's archive did not match the requested commit.",
  SCANNER_BUSY: "The scanner was busy. Please try again.",
  SCANNER_BAD_REQUEST: "The scanner refused the request.",
  SCANNER_FAILED: "The scanner stopped unexpectedly. Please try again.",
  GITHUB_NOT_CONFIGURED: "GitHub access is not configured on this server.",
  GITHUB_AUTH_FAILED: "GitHub did not accept this server's credentials.",
  GITHUB_REFUSED: "GitHub refused access to this repository.",
  GITHUB_UNAVAILABLE: "GitHub is unavailable right now. Please try again later.",
  GITHUB_BAD_ANSWER: "GitHub gave an unexpected answer.",
  GITHUB_RATE_LIMITED: "GitHub's request limit is reached.",
  REPOSITORY_NOT_FOUND: "The repository or its analyzed commit was not found, or it is not public.",
  REPOSITORY_MOVED: "The repository has moved. Submit its current name.",
  REPOSITORY_EMPTY: "The repository is empty.",
  REPOSITORY_BLOCKED: "GitHub has blocked access to this repository.",
  REPOSITORY_DELETING:
    "Earlier results of this repository were still being deleted. Try again in a few minutes.",
  BRANCH_UNSUPPORTED: "The name of the default branch is not supported.",
  TIMED_OUT: "The analysis took longer than 5 minutes.",
  INTERRUPTED: "The analysis was interrupted. Please try again.",
};

const REQUEST_ERRORS: Readonly<Record<string, string>> = {
  INVALID_REPOSITORY_NAME: "Enter a repository as owner/name, for example expressjs/express.",
  ANALYSIS_ACTIVE: "Another analysis is still running. Wait for it or cancel it first.",
  ANALYSIS_FINISHED: "The analysis had already finished.",
  ANALYSIS_COMPLETE:
    "Analyzing this result again would find nothing more. Submit the repository to analyze its latest commit.",
  REPOSITORY_DELETING:
    "The earlier results of this repository are still being deleted. Try again in a few minutes.",
  DAILY_LIMIT_REACHED: "You have reached the limit of 10 analyses in 24 hours.",
  QUEUE_UNAVAILABLE: "Analyses cannot start right now. Please try again later.",
  NOT_FOUND: "This entry no longer exists.",
};

const SKIPPED: Readonly<Record<string, string>> = {
  symlink: "symbolic links",
  excluded_directory: "in dependency or build folders",
  unprintable_path: "with unreadable names",
  path_too_long: "with too long paths",
  path_too_deep: "nested too deeply",
  file_too_large: "larger than 1 MB",
  binary: "binary",
  lfs_pointer: "stored in Git LFS",
};

function lookUp(texts: Readonly<Record<string, string>>, code: string): string | undefined {
  return Object.hasOwn(texts, code) ? texts[code] : undefined;
}

function when(retryAt: unknown): string {
  const time = typeof retryAt === "string" ? new Date(retryAt) : undefined;

  return time && !Number.isNaN(time.getTime()) ? ` Try again after ${time.toLocaleString()}.` : "";
}

export function failureMessage(run: Pick<AnalysisRun, "errorCode" | "retryAt">): string {
  return (
    (lookUp(FAILURES, run.errorCode ?? "") ?? "The analysis failed.") +
    (run.errorCode === "GITHUB_RATE_LIMITED" ? when(run.retryAt) : "")
  );
}

const TOO_LARGE = "DevMirror cannot read projects of this size. Try a smaller one.";
const ANOTHER = "Choose another repository.";
const SERVER = "Only the person who runs this server can change that.";

/** What somebody can do about it, if the reason does not say it already. */
const ADVICE: Readonly<Record<string, string>> = {
  ARCHIVE_TOO_LARGE: TOO_LARGE,
  EXTRACTED_TOO_LARGE: TOO_LARGE,
  TOO_MANY_ENTRIES: TOO_LARGE,
  TOO_MANY_FILES: TOO_LARGE,
  ARCHIVE_UNSAFE_PATH: ANOTHER,
  ARCHIVE_UNSUPPORTED_ENTRY: ANOTHER,
  REPOSITORY_BLOCKED: ANOTHER,
  GITHUB_REFUSED: "Check that the repository is public on GitHub.",
  GITHUB_NOT_CONFIGURED: SERVER,
  GITHUB_AUTH_FAILED: SERVER,
  GITHUB_RATE_LIMITED: "",
  REPOSITORY_NOT_FOUND: "Check how it is written, and that it is public on GitHub.",
  REPOSITORY_MOVED: "",
  REPOSITORY_EMPTY: "Push some code to it, then try again.",
  REPOSITORY_DELETING: "",
  BRANCH_UNSUPPORTED: "Rename the default branch on GitHub, then try again.",
  TIMED_OUT: "Try again, or try a smaller project.",
  SCANNER_BUSY: "",
  SCANNER_FAILED: "",
  GITHUB_UNAVAILABLE: "",
  INTERRUPTED: "",
};

export const adviceFor = ({ errorCode, retryAt }: Pick<AnalysisRun, "errorCode" | "retryAt">) =>
  errorCode === "GITHUB_RATE_LIMITED" && retryAt === null
    ? "Try again later."
    : (lookUp(ADVICE, errorCode ?? "") ?? "Try again in a few minutes.");

const NEVER: ReadonlySet<string> = new Set([TOO_LARGE, ANOTHER, SERVER]);

/** Whether the same repository could work another time. A new name is not the same one. */
export const mayWorkLater = (run: AnalysisRun) =>
  run.errorCode !== "REPOSITORY_MOVED" && !NEVER.has(adviceFor(run));

export function requestErrorMessage(code: unknown, retryAt?: unknown): string {
  return (
    (lookUp(REQUEST_ERRORS, String(code)) ?? "The request failed. Please try again.") +
    when(retryAt)
  );
}

export function statusText(run: AnalysisRun): string {
  if (run.cancelRequested && ["PENDING", "QUEUED", "RUNNING"].includes(run.status)) {
    return "Cancelling...";
  }

  switch (run.status) {
    case "PENDING":
      return "Waiting for its turn";
    case "QUEUED":
      return run.retryAt === null ? "Waiting for its turn" : "Waiting to try again";
    case "RUNNING":
      return run.stage === "SCANNING"
        ? "Reading the files"
        : run.stage === "FINALIZING"
          ? "Saving the result"
          : "Getting the code from GitHub";
    case "COMPLETED":
      return run.reused ? "Completed (commit already analyzed)" : "Completed";
    case "FAILED":
      return "Failed";
    case "CANCELLED":
      return "Cancelled";
  }
}

/** What the result leaves out or cannot vouch for. */
export function warnings(summary: NonNullable<AnalysisRun["summary"]>): string[] {
  const lines = Object.entries(SKIPPED).flatMap(([reason, text]) => {
    const count = summary.skipped[reason] ?? 0;
    return count > 0 ? [`${count.toLocaleString()} skipped: ${text}`] : [];
  });

  if (summary.caseCollisions > 0) {
    lines.push(`${summary.caseCollisions.toLocaleString()} names differ only by letter case`);
  }

  if (!summary.commitVerified) {
    lines.push("The archive did not name its commit, so it could not be compared");
  }

  return lines;
}

export function count(value: number, noun: string): string {
  return `${value.toLocaleString()} ${noun}${value === 1 ? "" : "s"}`;
}

export const BEFORE_SYMBOLS = "This result was analyzed before symbols were supported.";

/** What became of one JavaScript or TypeScript file, for the file itself. */
const PARSE_STATUS: Readonly<Record<ParseStatus, string>> = {
  parsed: "The file was parsed.",
  partial: "The file has syntax errors, so symbols may be missing.",
  skipped: "The file is generated, so it was not parsed.",
  timed_out: "Parsing the file took too long and was stopped. Time-outs can vary between runs.",
  too_complex: "The file is nested too deeply or needs too much memory, so it was not parsed.",
  limit_reached: "The file reached a symbol limit: only its first symbols were recorded.",
  not_parsed:
    "The file was not parsed: the analysis had reached a limit, or the parser gave no usable answer.",
};

/** False if there is nothing to ask the API for. */
export function mayHaveSymbols({ parseStatus }: AnalysisFile): boolean {
  return parseStatus === "parsed" || parseStatus === "partial" || parseStatus === "limit_reached";
}

export function parseText(file: AnalysisFile, run: AnalysisRun): string {
  if (file.parseStatus !== null) {
    return PARSE_STATUS[file.parseStatus];
  }

  return run.summary?.parse === undefined
    ? BEFORE_SYMBOLS
    : "Symbols are detected in JavaScript and TypeScript files only.";
}

/** The same for all files of a run: how much was looked at, and what was not. */
const PARSE_COUNTS: readonly (readonly [ParseStatus, string])[] = [
  ["partial", "with syntax errors: symbols may be missing"],
  ["skipped", "not parsed: generated"],
  ["timed_out", "not parsed: took too long"],
  ["too_complex", "not parsed: nested too deeply, or too much memory needed"],
  ["limit_reached", "only partly recorded: too many symbols"],
  ["not_parsed", "not parsed: a limit of the analysis was reached, or no usable answer"],
];

export function parseSummary({ parse }: NonNullable<AnalysisRun["summary"]>): string[] {
  if (parse === undefined) {
    return [BEFORE_SYMBOLS];
  }

  const files = Object.values(parse.files).reduce((sum, value) => sum + value, 0);

  if (files === 0) {
    return ["No JavaScript or TypeScript files, so no symbols detected."];
  }

  const lines = [
    `${count(parse.symbols, "symbol")} detected`,
    `${count(files, "JavaScript and TypeScript file")}, ${parse.files.parsed.toLocaleString()} parsed completely`,
  ];

  for (const [status, text] of PARSE_COUNTS) {
    if (parse.files[status] > 0) {
      lines.push(`${count(parse.files[status], "file")} ${text}`);
    }
  }

  if (parse.skippedNames > 0) {
    lines.push(
      `${count(parse.skippedNames, "declaration")} left out: a computed, quoted, numeric or too long name, or inside one of these`,
    );
  }

  if (parse.files.timed_out + parse.files.not_parsed > 0) {
    lines.push("Time-outs can vary between runs.");
  }

  return lines;
}

export const BEFORE_RELATIONS = "This result was analyzed before relationships were supported.";

/** Why references have no relationship. Several reasons may share a text. */
const UNRESOLVED: readonly (readonly [string, readonly string[]])[] = [
  ["with a computed module name", ["import_dynamic"]],
  ["of something that is no file or package name", ["import_invalid"]],
  ["of a file that was not found or not analyzed", ["import_not_found"]],
  ["on a value of unknown type", ["call_member"]],
  ["of a local function or parameter", ["call_local"]],
  ["of a computed value", ["call_dynamic"]],
  ["of an unknown name", ["call_undeclared", "call_not_found"]],
  ["not resolved", ["heritage_unresolved"]],
  ["with a path that is not plain text", ["route_path"]],
  ["with an unknown handler", ["route_handler"]],
  [
    "not looked at: a limit was reached",
    ["import_limit", "call_limit", "heritage_limit", "route_limit"],
  ],
  [
    "not looked at: the time was over",
    ["import_timeout", "call_timeout", "heritage_timeout", "route_timeout"],
  ],
];

const NOUNS: Readonly<Record<string, string>> = {
  import: "import",
  call: "call",
  heritage: "base type",
  route: "route",
};

/** What has no relationship, in a fixed order. Known external calls are not among it. */
export function unresolvedLines(counts: Readonly<Record<string, number>>): string[] {
  return UNRESOLVED.flatMap(([text, reasons]) =>
    Object.entries(NOUNS).flatMap(([kind, noun]) => {
      const total = reasons
        .filter((reason) => reason.startsWith(`${kind}_`))
        .reduce((sum, reason) => sum + (counts[reason] ?? 0), 0);
      return total > 0 ? [`${count(total, noun)} ${text}`] : [];
    }),
  );
}

/** The relationships of a whole run. Nothing for a run without files to look at. */
export function relationSummary({ relations }: NonNullable<AnalysisRun["summary"]>): string[] {
  if (relations === undefined) {
    return [BEFORE_RELATIONS];
  }

  const { types, calls, files } = relations;

  if (files.resolved + files.limit_reached + files.timed_out === 0) {
    return [];
  }

  const all = Object.values(types).flatMap((byConfidence) => Object.entries(byConfidence));
  const of = (confidence: Confidence) =>
    all.reduce((sum, [key, value]) => sum + (key === confidence ? value : 0), 0).toLocaleString();
  const lines = [
    `${count(
      all.reduce((sum, [, value]) => sum + value, 0),
      "relationship",
    )}: ${of("detected")} detected, ${of("inferred")} inferred, ${of("uncertain")} uncertain`,
    `Calls: ${calls.resolved.toLocaleString()} resolved, ${calls.ambiguous.toLocaleString()} ambiguous, ${calls.external.toLocaleString()} external or built-in, ${calls.unresolved.toLocaleString()} unresolved`,
    `${count(relations.packages, "external package")}, ${count(relations.routes, "route")}`,
  ];

  if (files.limit_reached > 0) {
    lines.push(`${count(files.limit_reached, "file")} with more relationships than the limit`);
  }

  if (files.timed_out > 0) {
    lines.push(`${count(files.timed_out, "file")} not completely resolved: the time was over`);
  }

  return lines;
}

/** How sure an import is, and what is special about it. */
export function relationNote({ type, typeOnly, confidence, count }: AnalysisRelation): string {
  return [
    ...(type === "RE_EXPORTS" ? ["re-export"] : []),
    ...(typeOnly ? ["types only"] : []),
    ...(count > 1 ? [`${count.toLocaleString()} times`] : []),
    confidence,
  ].join(", ");
}

export const isActive = (run: AnalysisRun) =>
  run.status === "PENDING" || run.status === "QUEUED" || run.status === "RUNNING";

export function lineRange({ startLine, endLine }: { startLine: number; endLine: number }): string {
  return startLine === endLine ? String(startLine) : `${startLine}-${endLine}`;
}

// Controls, invisible characters (zero-width, fillers, variation selectors),
// bidirectional overrides, line separators and every blank except the plain
// space: they could make one path or name look like another. The backslash is included
// so that a written-out character cannot be imitated.
// Private and unassigned characters have no agreed shape at all. Combining marks
// are left alone: many languages need them, and they can be seen.
/** For a character class of a regular expression with the flag "u". */
export const INVISIBLE = String.raw`\p{Zs}\u2d7f\p{Cc}\u{16fe4}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Co}\p{Cn}\p{Default_Ignorable_Code_Point}\u2800\u{13441}\u{13442}\u{1d159}`;

const DECEPTIVE = new RegExp(String.raw`(?! )[\\${INVISIBLE}]`, "gu");

/** A path or name from a repository for display, with deceptive characters written out. */
export function displayText(path: string): string {
  return path.replace(DECEPTIVE, (character) =>
    character === "\\" ? "\\\\" : `\\u{${(character.codePointAt(0) as number).toString(16)}}`,
  );
}
