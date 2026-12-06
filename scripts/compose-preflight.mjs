import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

function isInside(parent, candidate) {
  const pathFromParent = relative(resolve(parent), resolve(candidate));

  return (
    pathFromParent === "" ||
    (pathFromParent !== ".." &&
      !pathFromParent.startsWith(".." + sep) &&
      !isAbsolute(pathFromParent))
  );
}

/**
 * The secret files this wrapper validates. Messages are built from these
 * fields, so every secret gets the same checks and wording.
 */
const SECRET_FILES = {
  postgres: {
    variable: "DEVMIRROR_POSTGRES_PASSWORD_FILE",
    label: "PostgreSQL",
    fileName: "postgres_password",
  },
  redis: {
    variable: "DEVMIRROR_REDIS_PASSWORD_FILE",
    label: "Redis",
    fileName: "redis_password",
  },
};

/**
 * Validates a secret file using metadata only: its contents are never read,
 * so no message can include them. Returns the canonical (symlink-free) path.
 */
function validateSecretFile(workspacePath, configuredPath, { variable, label, fileName }) {
  const safeLocation = "$HOME/.config/devmirror/" + fileName;

  if (typeof configuredPath !== "string" || configuredPath.trim() === "") {
    throw new Error(
      `Set ${variable} to an existing regular file outside the project workspace. A safe location is ${safeLocation}.`,
    );
  }

  const secretPath = configuredPath.trim();

  if (!isAbsolute(secretPath)) {
    throw new Error(
      `${variable} must be an absolute path to a regular file outside the project workspace.`,
    );
  }

  let canonicalWorkspace;
  let canonicalSecret;

  try {
    canonicalWorkspace = realpathSync(workspacePath);
  } catch {
    throw new Error("The project workspace must exist before starting Docker Compose.");
  }

  try {
    canonicalSecret = realpathSync(secretPath);
  } catch {
    throw new Error(
      `The ${label} secret file must exist. Create it outside the project workspace, then set ${variable} to its absolute path.`,
    );
  }

  let secretStats;

  try {
    secretStats = statSync(canonicalSecret);
  } catch {
    throw new Error(
      `The ${label} secret file must exist and be a regular file outside the project workspace.`,
    );
  }

  if (!secretStats.isFile()) {
    throw new Error(
      `The ${label} secret file must be a regular file outside the project workspace.`,
    );
  }

  // A hard link is a second name for the same file. Path checks cannot see
  // other names, so refuse files with more than one link: one of them could
  // be inside the workspace.
  if (secretStats.nlink > 1) {
    throw new Error(
      `The ${label} secret file must not have hard links. Create a new file outside the project workspace instead of linking an existing one.`,
    );
  }

  const resolvedSecret = resolve(secretPath);

  if (
    isInside(canonicalWorkspace, resolvedSecret) ||
    isInside(canonicalWorkspace, canonicalSecret)
  ) {
    throw new Error(
      `The ${label} secret file must be outside the project workspace, including through symlinks. Store it in ${safeLocation} and set ${variable} to that absolute path.`,
    );
  }

  return canonicalSecret;
}

export function validatePostgresPasswordFile(workspacePath, configuredPath) {
  return validateSecretFile(workspacePath, configuredPath, SECRET_FILES.postgres);
}

export function validateRedisPasswordFile(workspacePath, configuredPath) {
  return validateSecretFile(workspacePath, configuredPath, SECRET_FILES.redis);
}

/**
 * PostgreSQL and Redis must use different secret files, so one leaked or
 * rotated password never affects the other service. Compares the canonical
 * paths and the file identity (device and inode); contents are never read.
 */
export function assertDistinctSecretFiles(postgresSecretPath, redisSecretPath) {
  let postgresStats;
  let redisStats;

  try {
    postgresStats = statSync(postgresSecretPath);
    redisStats = statSync(redisSecretPath);
  } catch {
    throw new Error("The PostgreSQL and Redis secret files must both exist.");
  }

  if (
    resolve(postgresSecretPath) === resolve(redisSecretPath) ||
    (postgresStats.dev === redisStats.dev && postgresStats.ino === redisStats.ino)
  ) {
    throw new Error(
      `DEVMIRROR_POSTGRES_PASSWORD_FILE and DEVMIRROR_REDIS_PASSWORD_FILE point to the same file. Create a separate Redis password file, for example $HOME/.config/devmirror/redis_password.`,
    );
  }
}

// .gitignore patterns without a slash match at any depth. .dockerignore
// patterns match only from the build-context root unless they start with
// `**/`, so nested copies need the explicit `**/` forms.
const REQUIRED_IGNORE_PATTERNS = {
  ".gitignore": [".env", "postgres_password", "redis_password"],
  ".dockerignore": [
    ".env",
    "**/.env",
    "**/.env.*",
    "postgres_password",
    "**/postgres_password",
    "redis_password",
    "**/redis_password",
  ],
};

/**
 * Defense in depth: the secret must live outside the workspace, but if one is
 * ever copied in by mistake, Git and the Docker build context must still skip it.
 */
export function assertSecretPatternsIgnored(workspacePath) {
  for (const [fileName, patterns] of Object.entries(REQUIRED_IGNORE_PATTERNS)) {
    let lines;

    try {
      lines = readFileSync(join(workspacePath, fileName), "utf8")
        .split(/\r?\n/)
        .map((line) => line.trim());
    } catch {
      throw new Error(`${fileName} must exist in the project root and ignore local secret files.`);
    }

    for (const pattern of patterns) {
      if (!lines.includes(pattern)) {
        throw new Error(
          `${fileName} must contain the line "${pattern}" so secrets are never committed or copied into images.`,
        );
      }
    }
  }
}

// Global Compose options that change which Compose file, .env file, or
// project directory is used. Any of them could make Compose read a secret
// path the preflight did not validate.
const BLOCKED_GLOBAL_OPTIONS = ["-f", "--file", "--env-file", "--project-directory"];
// Global options that take a separate value argument (for example `-p name`).
const GLOBAL_OPTIONS_WITH_VALUES = [
  "-p",
  "--project-name",
  "--profile",
  "--ansi",
  "--progress",
  "--parallel",
];

/**
 * Checks only the global options that appear before the Compose subcommand.
 * Subcommand options are left alone, so `logs -f` (follow) still works.
 */
export function assertSafeComposeArguments(args) {
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];

    if (!argument.startsWith("-")) {
      return;
    }

    const option = argument.split("=", 1)[0];
    const name = /^-f./.test(option) ? "-f" : option;

    if (BLOCKED_GLOBAL_OPTIONS.includes(name)) {
      throw new Error(
        `The global option ${name} is not allowed with this wrapper, because Compose could then read a secret file the preflight did not check.`,
      );
    }

    if (GLOBAL_OPTIONS_WITH_VALUES.includes(option) && !argument.includes("=")) {
      index += 1;
    }
  }
}

// Environment variables that do the same job as the blocked global options:
// COMPOSE_FILE selects Compose files (like -f) and COMPOSE_ENV_FILES selects
// interpolation files (like --env-file). Compose honors both from the process
// environment and from the project's .env file.
const BLOCKED_COMPOSE_VARIABLES = ["COMPOSE_FILE", "COMPOSE_ENV_FILES"];

function unquote(value) {
  const trimmed = value.trim();
  const quoted = /^(['"])(.*)\1$/.exec(trimmed);

  return quoted ? quoted[2].trim() : trimmed;
}

/**
 * Refuses COMPOSE_FILE and COMPOSE_ENV_FILES when they are set to a non-empty
 * value in the given environment or assigned a non-empty value in .env.
 */
export function assertNoComposeFileOverrides(environment, workspacePath) {
  for (const name of BLOCKED_COMPOSE_VARIABLES) {
    if (typeof environment[name] === "string" && environment[name].trim() !== "") {
      throw new Error(
        `The environment variable ${name} is not allowed with this wrapper, because Compose could then read a secret file the preflight did not check. Unset it and try again.`,
      );
    }
  }

  let dotEnv;

  try {
    dotEnv = readFileSync(join(workspacePath, ".env"), "utf8");
  } catch {
    return;
  }

  for (const line of dotEnv.split(/\r?\n/)) {
    const assignment = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);

    if (
      assignment &&
      BLOCKED_COMPOSE_VARIABLES.includes(assignment[1]) &&
      unquote(assignment[2]) !== ""
    ) {
      throw new Error(
        `.env sets ${assignment[1]}, which is not allowed with this wrapper, because Compose could then read a secret file the preflight did not check. Remove it from .env.`,
      );
    }
  }
}

/**
 * Compose reads .env by itself, but this wrapper only sees exported variables.
 * Explain that clearly instead of failing with a generic message.
 */
export function describeMissingSecretVariable(
  workspacePath,
  variable = SECRET_FILES.postgres.variable,
) {
  const secret = Object.values(SECRET_FILES).find((entry) => entry.variable === variable);

  if (!secret) {
    return undefined;
  }

  try {
    const dotEnv = readFileSync(join(workspacePath, ".env"), "utf8");

    if (new RegExp(`^\\s*(export\\s+)?${variable}\\s*=`, "m").test(dotEnv)) {
      return `${variable} is set in .env, but this wrapper checks only exported shell variables. Run: export ${variable}="$HOME/.config/devmirror/${secret.fileName}"`;
    }
  } catch {
    // No .env file: fall through to the standard guidance.
  }

  return undefined;
}
