import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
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
 * fields, so every secret gets the same checks and wording. PostgreSQL has
 * the bootstrap superuser's file and one per least-privilege role. Redis has one
 * password file per ACL user (see compose.yaml): `api` for the API, `ops`
 * for the health check and operator commands, and `worker` for the BullMQ
 * worker.
 */
const SECRET_FILES = {
  postgres: {
    variable: "DEVMIRROR_POSTGRES_PASSWORD_FILE",
    label: "PostgreSQL",
    fileName: "postgres_password",
  },
  postgresMigrator: {
    variable: "DEVMIRROR_POSTGRES_MIGRATOR_PASSWORD_FILE",
    label: "PostgreSQL migrator role",
    fileName: "postgres_migrator_password",
  },
  postgresApi: {
    variable: "DEVMIRROR_POSTGRES_API_PASSWORD_FILE",
    label: "PostgreSQL api role",
    fileName: "postgres_api_password",
  },
  postgresWorker: {
    variable: "DEVMIRROR_POSTGRES_WORKER_PASSWORD_FILE",
    label: "PostgreSQL worker role",
    fileName: "postgres_worker_password",
  },
  redisApi: {
    variable: "DEVMIRROR_REDIS_API_PASSWORD_FILE",
    label: "Redis api user",
    fileName: "redis_api_password",
  },
  redisOps: {
    variable: "DEVMIRROR_REDIS_OPS_PASSWORD_FILE",
    label: "Redis ops user",
    fileName: "redis_ops_password",
  },
  redisWorker: {
    variable: "DEVMIRROR_REDIS_WORKER_PASSWORD_FILE",
    label: "Redis worker user",
    fileName: "redis_worker_password",
  },
};

/**
 * The optional GitHub App private key. Unlike the files above it is not
 * required: the wrapper checks it, and adds compose.github.yaml, only when
 * DEVMIRROR_GITHUB_APP_PRIVATE_KEY_FILE is exported.
 */
const GITHUB_APP_PRIVATE_KEY = {
  variable: "DEVMIRROR_GITHUB_APP_PRIVATE_KEY_FILE",
  label: "GitHub App private key",
  fileName: "github_app_private_key.pem",
};
/** The settings that must be exported together to enable the GitHub App. */
export const GITHUB_APP_COMPOSE_VARIABLES = [
  GITHUB_APP_PRIVATE_KEY.variable,
  "GITHUB_APP_ID",
  "GITHUB_APP_INSTALLATION_ID",
];
/** The Compose file that wires the GitHub App into the api service. */
export const GITHUB_APP_COMPOSE_FILE = "compose.github.yaml";
// The API refuses larger key files (apps/api/src/config/secret-file.ts).
const GITHUB_APP_PRIVATE_KEY_MAX_BYTES = 16_384;
// Same rule as the API (apps/api/src/config/github.ts).
const NUMERIC_ID = /^[1-9][0-9]{0,14}$/;

/** Every secret-file variable the wrapper requires, in a fixed order. */
export const SECRET_FILE_VARIABLES = Object.values(SECRET_FILES).map((secret) => secret.variable);

// Variables from earlier versions that must no longer be used. Setting one
// means the local setup has not been migrated, so the wrapper stops instead
// of silently ignoring it.
const RETIRED_SECRET_VARIABLES = {
  DEVMIRROR_REDIS_PASSWORD_FILE:
    'Redis now uses one password file per ACL user. Run: unset DEVMIRROR_REDIS_PASSWORD_FILE (and remove it from ~/.bashrc or .env), then follow "Migrate from the single Redis password" in README.md to set DEVMIRROR_REDIS_API_PASSWORD_FILE, DEVMIRROR_REDIS_OPS_PASSWORD_FILE and DEVMIRROR_REDIS_WORKER_PASSWORD_FILE.',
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

export function validatePostgresMigratorPasswordFile(workspacePath, configuredPath) {
  return validateSecretFile(workspacePath, configuredPath, SECRET_FILES.postgresMigrator);
}

export function validatePostgresApiPasswordFile(workspacePath, configuredPath) {
  return validateSecretFile(workspacePath, configuredPath, SECRET_FILES.postgresApi);
}

export function validatePostgresWorkerPasswordFile(workspacePath, configuredPath) {
  return validateSecretFile(workspacePath, configuredPath, SECRET_FILES.postgresWorker);
}

export function validateRedisApiPasswordFile(workspacePath, configuredPath) {
  return validateSecretFile(workspacePath, configuredPath, SECRET_FILES.redisApi);
}

export function validateRedisOpsPasswordFile(workspacePath, configuredPath) {
  return validateSecretFile(workspacePath, configuredPath, SECRET_FILES.redisOps);
}

export function validateRedisWorkerPasswordFile(workspacePath, configuredPath) {
  return validateSecretFile(workspacePath, configuredPath, SECRET_FILES.redisWorker);
}

/**
 * Decides whether the optional GitHub App wiring is used. None of
 * DEVMIRROR_GITHUB_APP_PRIVATE_KEY_FILE, GITHUB_APP_ID and
 * GITHUB_APP_INSTALLATION_ID exported: not configured, and the stack starts
 * exactly as without this feature. Some but not all exported: refused. All
 * three: the IDs must be numeric and the key file passes the same metadata
 * checks as the password files (absolute, existing regular file, outside the
 * workspace even through symlinks, no hard links) plus a size limit. The key
 * is never opened here.
 *
 * Returns undefined when not configured, else the canonical key path.
 */
export function resolveGitHubAppKeyFile(environment, workspacePath) {
  const values = GITHUB_APP_COMPOSE_VARIABLES.map((name) =>
    typeof environment[name] === "string" ? environment[name].trim() : "",
  );
  const missing = GITHUB_APP_COMPOSE_VARIABLES.filter((_name, index) => values[index] === "");

  if (missing.length === GITHUB_APP_COMPOSE_VARIABLES.length) {
    let dotEnv;

    try {
      dotEnv = readFileSync(join(workspacePath, ".env"), "utf8");
    } catch {
      return undefined;
    }

    for (const line of dotEnv.split(/\r?\n/)) {
      const assignment = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);

      if (
        assignment &&
        assignment[1] === GITHUB_APP_PRIVATE_KEY.variable &&
        unquote(assignment[2]) !== ""
      ) {
        throw new Error(
          `${GITHUB_APP_PRIVATE_KEY.variable} is set in .env, but this wrapper checks only exported shell variables. Export it, GITHUB_APP_ID and GITHUB_APP_INSTALLATION_ID in your shell, or remove it from .env to run without GitHub.`,
        );
      }
    }

    return undefined;
  }

  if (missing.length > 0) {
    throw new Error(
      `The GitHub App configuration is incomplete: export ${GITHUB_APP_COMPOSE_VARIABLES.join(", ")} together, or none of them to run without GitHub (missing: ${missing.join(", ")}).`,
    );
  }

  for (const [index, name] of GITHUB_APP_COMPOSE_VARIABLES.entries()) {
    if (index > 0 && !NUMERIC_ID.test(values[index])) {
      throw new Error(`${name} must be a positive whole number (digits only).`);
    }
  }

  const keyPath = validateSecretFile(workspacePath, values[0], GITHUB_APP_PRIVATE_KEY);
  const { size } = statSync(keyPath);

  if (size === 0 || size > GITHUB_APP_PRIVATE_KEY_MAX_BYTES) {
    throw new Error(
      `The ${GITHUB_APP_PRIVATE_KEY.label} file must be non-empty and at most ${GITHUB_APP_PRIVATE_KEY_MAX_BYTES} bytes.`,
    );
  }

  return keyPath;
}

/**
 * The optional sign-in providers (Phase 1c, ADR 0002). Each is all-or-nothing:
 * the client ID and the secret-file path are exported together, or neither.
 * The client ID forms match apps/api/src/auth/provider-config.ts.
 */
export const SIGN_IN_PROVIDERS = {
  google: {
    label: "Google OAuth client secret",
    clientIdVariable: "GOOGLE_OAUTH_CLIENT_ID",
    clientIdForm: /^[0-9]{1,30}-[a-z0-9]{1,64}\.apps\.googleusercontent\.com$/,
    variable: "DEVMIRROR_GOOGLE_OAUTH_CLIENT_SECRET_FILE",
    fileName: "google_oauth_client_secret",
    composeFile: "compose.auth-google.yaml",
  },
  github: {
    label: "GitHub App client secret",
    clientIdVariable: "GITHUB_APP_CLIENT_ID",
    clientIdForm: /^Iv[A-Za-z0-9.]{8,60}$/,
    variable: "DEVMIRROR_GITHUB_APP_CLIENT_SECRET_FILE",
    fileName: "github_app_client_secret",
    composeFile: "compose.auth-github.yaml",
  },
};
// A client secret file is tiny; larger files are refused unread.
const CLIENT_SECRET_FILE_MAX_BYTES = 1024;

/**
 * Decides whether one sign-in provider's wiring is used. Neither setting
 * exported: not configured (undefined), and the stack starts unchanged. One
 * without the other: refused. Both: the client ID must have the provider's
 * form, and the secret file passes the password-file checks (absolute,
 * existing regular file, outside the workspace even through symlinks, no hard
 * links) plus mode 600 exactly and a size limit. The file is never opened.
 *
 * Returns undefined when not configured, else the canonical secret path.
 */
export function resolveSignInSecretFile(environment, workspacePath, providerName) {
  const provider = SIGN_IN_PROVIDERS[providerName];
  const clientId =
    typeof environment[provider.clientIdVariable] === "string"
      ? environment[provider.clientIdVariable].trim()
      : "";
  const secretPath =
    typeof environment[provider.variable] === "string" ? environment[provider.variable].trim() : "";

  if (clientId === "" && secretPath === "") {
    return undefined;
  }

  if (clientId === "" || secretPath === "") {
    throw new Error(
      `The ${providerName === "google" ? "Google" : "GitHub"} sign-in configuration is incomplete: export ${provider.clientIdVariable} and ${provider.variable} together, or neither to run without it (missing: ${clientId === "" ? provider.clientIdVariable : provider.variable}).`,
    );
  }

  if (!provider.clientIdForm.test(clientId)) {
    throw new Error(
      `${provider.clientIdVariable} does not have the form of a ${providerName === "google" ? "Google" : "GitHub"} client ID.`,
    );
  }

  const canonical = validateSecretFile(workspacePath, secretPath, provider);
  const { mode, size } = statSync(canonical);

  if ((mode & 0o777) !== 0o600) {
    throw new Error(
      `The ${provider.label} file must have mode 600 (owner read and write only). Run chmod 600 on it.`,
    );
  }

  if (size === 0 || size > CLIENT_SECRET_FILE_MAX_BYTES) {
    throw new Error(
      `The ${provider.label} file must be non-empty and at most ${CLIENT_SECRET_FILE_MAX_BYTES} bytes.`,
    );
  }

  return canonical;
}

/** The key of the AI provider (optional, for the worker only). */
export const AI_PROVIDER_KEY = {
  label: "AI provider key",
  variable: "DEVMIRROR_AI_PROVIDER_KEY_FILE",
  fileName: "ai_provider_key",
  composeFile: "compose.ai.yaml",
};

/**
 * Returns the canonical path of the AI key, or undefined if AI is off: no key
 * file exported, or DEVMIRROR_AI=off, which also keeps an exported key out of
 * the containers. Checks metadata only; the key is never opened.
 */
export function resolveAiKeyFile(environment, workspacePath) {
  const setting = (name) => (typeof environment[name] === "string" ? environment[name].trim() : "");
  const wanted = setting("DEVMIRROR_AI");

  if (!["", "on", "off"].includes(wanted)) {
    throw new Error('DEVMIRROR_AI must be "on" or "off".');
  }

  const configuredPath = setting(AI_PROVIDER_KEY.variable);

  if (wanted === "off") {
    return undefined;
  }

  if (configuredPath === "") {
    if (wanted === "on") {
      throw new Error(
        `DEVMIRROR_AI is on, but there is no key: export ${AI_PROVIDER_KEY.variable}, or unset DEVMIRROR_AI to run without AI.`,
      );
    }

    return undefined;
  }

  const canonical = validateSecretFile(workspacePath, configuredPath, AI_PROVIDER_KEY);
  const { mode, size } = statSync(canonical);

  if ((mode & 0o777) !== 0o600) {
    throw new Error(
      `The ${AI_PROVIDER_KEY.label} file must have mode 600 (owner read and write only). Run chmod 600 on it.`,
    );
  }

  if (size === 0 || size > CLIENT_SECRET_FILE_MAX_BYTES) {
    throw new Error(
      `The ${AI_PROVIDER_KEY.label} file must be non-empty and at most ${CLIENT_SECRET_FILE_MAX_BYTES} bytes.`,
    );
  }

  return canonical;
}

/** The Compose files that Compose loads by itself when no --file is given. */
export const COMPOSE_BASE_FILE = "compose.yaml";
export const COMPOSE_OVERRIDE_FILE = "compose.override.yaml";
// Compose would also load this spelling of the override; the wrapper does not
// pass it on, so it is refused rather than silently dropped.
const COMPOSE_OVERRIDE_FILE_YML = "compose.override.yml";

/**
 * The --file arguments the wrapper puts before the caller's Compose
 * arguments. Not configured: none, so Compose picks its files exactly as
 * without this feature (compose.yaml plus compose.override.yaml if present).
 * Configured: naming any file stops Compose from loading the override by
 * itself, so the wrapper names compose.yaml, compose.override.yaml (only if it
 * exists) and compose.github.yaml, in that order. The configured stack is
 * then the default stack plus the GitHub App key.
 */
export function buildComposeFileArguments(
  workspacePath,
  gitHubAppConfigured,
  signInComposeFiles = [],
) {
  const overlays = [
    ...(gitHubAppConfigured ? [GITHUB_APP_COMPOSE_FILE] : []),
    ...signInComposeFiles,
  ];

  if (overlays.length === 0) {
    return [];
  }

  if (existsSync(join(workspacePath, COMPOSE_OVERRIDE_FILE_YML))) {
    throw new Error(
      `${COMPOSE_OVERRIDE_FILE_YML} is not supported with ${signInComposeFiles.length === 0 ? "the GitHub App settings" : "optional settings"} exported: rename it to ${COMPOSE_OVERRIDE_FILE}, so the wrapper can load it before ${overlays.join(", ")}.`,
    );
  }

  const files = [COMPOSE_BASE_FILE];

  if (existsSync(join(workspacePath, COMPOSE_OVERRIDE_FILE))) {
    files.push(COMPOSE_OVERRIDE_FILE);
  }

  files.push(...overlays);

  return files.flatMap((file) => ["--file", join(workspacePath, file)]);
}

/**
 * Every secret must use its own file, so one leaked or rotated password never
 * affects another service or user. Takes a map from variable name to path and
 * compares every pair by canonical path and by file identity (device and
 * inode); contents are never read.
 */
export function assertDistinctSecretFiles(secretPaths) {
  const entries = Object.entries(secretPaths).map(([variable, path]) => {
    try {
      return { variable, path, stats: statSync(path) };
    } catch {
      throw new Error(`The secret file named by ${variable} must exist.`);
    }
  });

  for (let first = 0; first < entries.length; first += 1) {
    for (let second = first + 1; second < entries.length; second += 1) {
      const a = entries[first];
      const b = entries[second];

      if (
        resolve(a.path) === resolve(b.path) ||
        (a.stats.dev === b.stats.dev && a.stats.ino === b.stats.ino)
      ) {
        const secret = Object.values(SECRET_FILES).find((entry) => entry.variable === b.variable);
        const example = secret ? ` For example $HOME/.config/devmirror/${secret.fileName}.` : "";

        throw new Error(
          `${a.variable} and ${b.variable} point to the same file. Each secret needs its own file.${example}`,
        );
      }
    }
  }
}

/**
 * Refuses retired secret variables, whether exported in the shell (even with
 * an empty value) or assigned in .env. Values are never read into messages.
 */
export function assertRetiredSecretVariablesUnset(environment, workspacePath) {
  for (const [name, guidance] of Object.entries(RETIRED_SECRET_VARIABLES)) {
    if (environment[name] !== undefined) {
      throw new Error(`${name} is set, but it is no longer used. ${guidance}`);
    }
  }

  let dotEnv;

  try {
    dotEnv = readFileSync(join(workspacePath, ".env"), "utf8");
  } catch {
    return;
  }

  for (const line of dotEnv.split(/\r?\n/)) {
    const assignment = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);

    if (assignment && Object.hasOwn(RETIRED_SECRET_VARIABLES, assignment[1])) {
      throw new Error(
        `.env sets ${assignment[1]}, but it is no longer used. ${RETIRED_SECRET_VARIABLES[assignment[1]]}`,
      );
    }
  }
}

// .gitignore patterns without a slash match at any depth. .dockerignore
// patterns match only from the build-context root unless they start with
// `**/`, so nested copies need the explicit `**/` forms.
// `redis_password` is the retired single Redis secret; it stays ignored in
// case an old copy is still lying around.
const REQUIRED_IGNORE_PATTERNS = {
  ".gitignore": [
    ".env",
    "postgres_password",
    "postgres_migrator_password",
    "postgres_api_password",
    "postgres_worker_password",
    "redis_password",
    "redis_api_password",
    "redis_ops_password",
    "redis_worker_password",
    "google_oauth_client_secret",
    "github_app_client_secret",
    "ai_provider_key",
    "*.pem",
  ],
  ".dockerignore": [
    ".env",
    "**/.env",
    "**/.env.*",
    "postgres_password",
    "**/postgres_password",
    "postgres_migrator_password",
    "**/postgres_migrator_password",
    "postgres_api_password",
    "**/postgres_api_password",
    "postgres_worker_password",
    "**/postgres_worker_password",
    "redis_password",
    "**/redis_password",
    "redis_api_password",
    "**/redis_api_password",
    "redis_ops_password",
    "**/redis_ops_password",
    "redis_worker_password",
    "**/redis_worker_password",
    "google_oauth_client_secret",
    "**/google_oauth_client_secret",
    "github_app_client_secret",
    "**/github_app_client_secret",
    "ai_provider_key",
    "**/ai_provider_key",
    "*.pem",
    "**/*.pem",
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
