// Decides whether a CI run may skip the heavy quality-and-images job because
// the change touches documentation only. Fail safe: anything not clearly
// docs-only (any other path, an empty list, a git error, a non-PR event) means
// docs_only=false, so the full CI runs. Main always runs the full CI.
//
// In the workflow: node scripts/ci/classify-ci-scope.mjs, with SCOPE_EVENT_NAME,
// SCOPE_BASE_SHA and SCOPE_HEAD_SHA set from the pull_request event. It logs
// the changed files and the decision and writes docs_only to $GITHUB_OUTPUT.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SHA = /^[0-9a-f]{40}$/;

/**
 * A path that CI does not read: anything under docs/, or a Markdown file at
 * the repository root (lowercase ".md" only). Root *.md and docs/ are kept
 * out of the Docker images by .dockerignore; format:check covers them.
 */
export function isDocsOnlyPath(path) {
  if (typeof path !== "string" || path === "" || path.startsWith("/")) {
    return false;
  }

  if (path.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) {
    return false;
  }

  if (path.startsWith("docs/")) {
    return true;
  }

  return !path.includes("/") && path.endsWith(".md") && path.length > ".md".length;
}

/** True only for a non-empty list in which every path is docs-only. */
export function classifyDocsOnly(paths) {
  return Array.isArray(paths) && paths.length > 0 && paths.every(isDocsOnlyPath);
}

/**
 * The files a pull request changes: git diff base...head, names only,
 * renames listed as both paths, NUL-separated (any character in a path is
 * safe). Throws on any git error.
 */
export function listChangedFiles(baseSha, headSha, cwd = process.cwd()) {
  if (!SHA.test(baseSha ?? "") || !SHA.test(headSha ?? "")) {
    throw new Error("the base and head must be full commit SHAs");
  }

  const output = execFileSync(
    "git",
    ["diff", "--name-only", "--no-renames", "-z", `${baseSha}...${headSha}`],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 16 * 1024 * 1024 },
  );

  return output.split("\0").filter((path) => path !== "");
}

/** The decision for one CI run; never throws. */
export function decideScope({ eventName, baseSha, headSha, cwd }) {
  if (eventName !== "pull_request") {
    return {
      docsOnly: false,
      files: [],
      reason: `event ${eventName || "(none)"} always runs the full CI`,
    };
  }

  let files;

  try {
    files = listChangedFiles(baseSha, headSha, cwd);
  } catch (error) {
    const detail = error instanceof Error ? error.message.split("\n")[0] : "unknown error";
    return { docsOnly: false, files: [], reason: `could not list the changed files (${detail})` };
  }

  if (files.length === 0) {
    return { docsOnly: false, files, reason: "the change lists no files" };
  }

  const docsOnly = classifyDocsOnly(files);

  return {
    docsOnly,
    files,
    reason: docsOnly
      ? "every changed file is under docs/ or a root-level *.md"
      : "at least one changed file is not under docs/ and not a root-level *.md",
  };
}

/** The log lines; paths are JSON-quoted so none can start a workflow command. */
export function describeScope(decision) {
  return [
    `changed files (${decision.files.length}):`,
    ...decision.files.map((path) => `  - ${JSON.stringify(path)}`),
    `decision: docs_only=${decision.docsOnly} (${decision.reason})`,
  ];
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const decision = decideScope({
    eventName: process.env.SCOPE_EVENT_NAME,
    baseSha: process.env.SCOPE_BASE_SHA,
    headSha: process.env.SCOPE_HEAD_SHA,
  });

  for (const line of describeScope(decision)) {
    process.stdout.write(line + "\n");
  }

  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `docs_only=${decision.docsOnly}\n`);
  }
}
