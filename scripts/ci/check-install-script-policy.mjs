// Guard for the dependency install-script policy (npm 11.21.3).
//
// Usage: node scripts/ci/check-install-script-policy.mjs [project-root]
//   (default: the repository this script belongs to; the negative-control
//   test, tests/ci/install-script-policy.test.sh, passes altered copies.)
//
// The policy has two parts, and npm enforces both during npm ci:
//   - the root package.json "allowScripts" map: `false` skips a package's
//     install scripts, `true` (or an exact "pkg@1.2.3" pin) lets them run;
//   - `strict-allow-scripts=true` in .npmrc: an install script that the map
//     does not cover fails the install instead of running with a warning.
//
// This guard fails (exit 1) unless:
//   1. .npmrc sets strict-allow-scripts=true and sets none of the settings
//      that switch the policy off or bypass it;
//   2. the root allowScripts map is EXACTLY the approved map below, so any
//      policy change needs a reviewed edit to this file in the same diff;
//   3. no workspace package.json declares allowScripts (npm ignores it there);
//   4. npm's effective configuration in the project, which also reflects
//      npm_config_* environment variables, has strict-allow-scripts=true,
//      dangerously-allow-all-scripts=false and ignore-scripts=false;
//   5. `npm --version` is exactly the approved npm version (also the root
//      package.json engines.npm). An older npm may not know these settings
//      and would print a default for them, so check 4 could pass vacuously;
//      on any other version check 4 is not attempted and the guard fails.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Owner-approved policy. Every change needs the owner's approval.
const APPROVED_ALLOW_SCRIPTS = Object.freeze({
  esbuild: false,
  "msgpackr-extract": false,
});

// The npm release whose allowScripts / strict-allow-scripts behaviour was
// verified. Upgrading npm means re-verifying the policy and editing this.
const APPROVED_NPM_VERSION = "11.21.3";

const REQUIRED_EFFECTIVE_CONFIG = Object.freeze({
  "strict-allow-scripts": "true",
  "dangerously-allow-all-scripts": "false",
  "ignore-scripts": "false",
});

// .npmrc keys that must not appear at all: they bypass or replace the
// package.json policy, or turn the strict check off.
const FORBIDDEN_NPMRC_KEYS = ["dangerously-allow-all-scripts", "ignore-scripts", "allow-scripts"];

const projectRoot = resolve(
  process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), "..", ".."),
);
const problems = [];

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function checkNpmrc() {
  const path = join(projectRoot, ".npmrc");
  if (!existsSync(path)) {
    problems.push(".npmrc is missing from the project root.");
    return;
  }
  const settings = new Map();
  for (const rawLine of readFileSync(path, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#") || line.startsWith(";")) continue;
    const separator = line.indexOf("=");
    const key = (separator === -1 ? line : line.slice(0, separator)).trim();
    const value = separator === -1 ? "" : line.slice(separator + 1).trim();
    const values = settings.get(key) ?? [];
    values.push(value);
    settings.set(key, values);
  }
  const strict = settings.get("strict-allow-scripts");
  if (!strict || strict.length !== 1 || strict[0] !== "true") {
    problems.push(".npmrc must contain exactly one strict-allow-scripts=true line.");
  }
  for (const key of FORBIDDEN_NPMRC_KEYS) {
    if (settings.has(key)) {
      problems.push(`.npmrc must not set ${key}.`);
    }
  }
}

function checkRootAllowScripts(rootPackage) {
  const actual = rootPackage.allowScripts;
  if (actual === null || typeof actual !== "object" || Array.isArray(actual)) {
    problems.push("The root package.json must declare an allowScripts object.");
    return;
  }
  const approvedKeys = Object.keys(APPROVED_ALLOW_SCRIPTS);
  for (const [key, value] of Object.entries(actual)) {
    if (!Object.hasOwn(APPROVED_ALLOW_SCRIPTS, key)) {
      problems.push(`allowScripts entry "${key}": ${JSON.stringify(value)} is not approved.`);
    } else if (value !== APPROVED_ALLOW_SCRIPTS[key]) {
      problems.push(
        `allowScripts entry "${key}" must be ${APPROVED_ALLOW_SCRIPTS[key]}, found ${JSON.stringify(value)}.`,
      );
    }
  }
  for (const key of approvedKeys) {
    if (!Object.hasOwn(actual, key)) {
      problems.push(`allowScripts entry "${key}" is missing.`);
    }
  }
}

function checkWorkspaces(rootPackage) {
  const workspaces = Array.isArray(rootPackage.workspaces) ? rootPackage.workspaces : [];
  for (const workspace of workspaces) {
    if (typeof workspace !== "string" || /[*?{[]/.test(workspace)) {
      problems.push(`Workspace entry ${JSON.stringify(workspace)} must be a plain path.`);
      continue;
    }
    const path = join(projectRoot, workspace, "package.json");
    if (!existsSync(path)) {
      problems.push(`${workspace}/package.json is missing.`);
      continue;
    }
    if (Object.hasOwn(readJson(path), "allowScripts")) {
      problems.push(
        `${workspace}/package.json declares allowScripts; npm ignores it there (root only).`,
      );
    }
  }
}

// Returns true only when npm is exactly the approved version.
function checkNpmVersion(rootPackage) {
  if (rootPackage && rootPackage.engines?.npm !== APPROVED_NPM_VERSION) {
    problems.push(
      `The root package.json engines.npm is ${JSON.stringify(rootPackage.engines?.npm)}, expected "${APPROVED_NPM_VERSION}" (update this guard only after re-verifying the policy).`,
    );
  }
  const result = spawnSync("npm", ["--version"], { cwd: projectRoot, encoding: "utf8" });
  const version = result.status === 0 ? result.stdout.trim() : undefined;
  if (version !== APPROVED_NPM_VERSION) {
    problems.push(
      `npm --version is ${version ?? `unavailable (${result.error?.message || `exit code ${result.status}`})`}, expected exactly ${APPROVED_NPM_VERSION}; the effective npm configuration was not checked.`,
    );
    return false;
  }
  return true;
}

function checkEffectiveConfig() {
  const keys = Object.keys(REQUIRED_EFFECTIVE_CONFIG);
  const result = spawnSync("npm", ["config", "get", ...keys], {
    cwd: projectRoot,
    encoding: "utf8",
  });
  if (result.error || result.status !== 0) {
    problems.push(
      `npm config get failed: ${result.error?.message || result.stderr?.trim() || `exit code ${result.status}`}`,
    );
    return;
  }
  const effective = new Map();
  for (const line of result.stdout.split(/\r?\n/)) {
    const separator = line.indexOf("=");
    if (separator > 0) effective.set(line.slice(0, separator), line.slice(separator + 1));
  }
  for (const [key, expected] of Object.entries(REQUIRED_EFFECTIVE_CONFIG)) {
    const actual = effective.get(key);
    if (actual !== expected) {
      problems.push(
        `Effective npm config ${key} is ${actual ?? "(unset)"}, expected ${expected} (check npm_config_* environment variables and .npmrc files).`,
      );
    }
  }
}

let rootPackage;
try {
  rootPackage = readJson(join(projectRoot, "package.json"));
} catch (error) {
  problems.push(`Cannot read the root package.json: ${error.message}`);
}
checkNpmrc();
if (rootPackage) {
  checkRootAllowScripts(rootPackage);
  checkWorkspaces(rootPackage);
}
if (checkNpmVersion(rootPackage)) {
  checkEffectiveConfig();
}

if (problems.length > 0) {
  console.error("install-script policy check FAILED:");
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exitCode = 1;
} else {
  console.log(
    `install-script policy OK: npm ${APPROVED_NPM_VERSION}; strict-allow-scripts on; allowScripts = ${JSON.stringify(APPROVED_ALLOW_SCRIPTS)}.`,
  );
}
