import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runner, type RunnerOption } from "node-pg-migrate";
import { Client, type ClientConfig } from "pg";
import { loadDatabaseConfig, type DatabaseConfig } from "../config/database.js";

/** Table where node-pg-migrate records applied migrations (in the `public` schema). */
export const MIGRATIONS_TABLE = "pgmigrations";

/**
 * Resolves the SQL migration directory next to this module:
 * `src/db/migrations` when run from source with tsx, and
 * `dist/db/migrations` in the production image (the Dockerfile copies the
 * SQL files there, because tsc does not copy `.sql` files).
 */
export function resolveMigrationsDir(moduleUrl: string = import.meta.url): string {
  return resolve(fileURLToPath(new URL("./migrations/", moduleUrl)));
}

/**
 * node-pg-migrate loads every file in the directory that this pattern does
 * not match (it is anchored as `^(?:...)$`). Ignore dotfiles such as
 * `.gitkeep` and anything that is not a `.sql` file, so the runner and
 * `listMigrationNames` always agree on which files are migrations.
 */
export const MIGRATION_IGNORE_PATTERN = String.raw`(?:\..*|(?!.*\.sql$).*)`;

export function isMigrationFileName(fileName: string): boolean {
  return !new RegExp(`^${MIGRATION_IGNORE_PATTERN}$`).test(fileName);
}

/** Migration names (file names without `.sql`), sorted. */
export function listMigrationNames(directory: string): string[] {
  return readdirSync(directory)
    .filter(isMigrationFileName)
    .map((fileName) => fileName.slice(0, -".sql".length))
    .sort();
}

export interface MigrationStatus {
  tablePresent: boolean;
  applied: string[];
  pending: string[];
  /** Recorded as applied in the database, but no matching file exists. */
  missingFiles: string[];
}

export function computeMigrationStatus(
  fileNames: readonly string[],
  appliedNames: readonly string[] | undefined,
): MigrationStatus {
  const applied = appliedNames ?? [];
  const appliedSet = new Set(applied);
  const fileSet = new Set(fileNames);

  return {
    tablePresent: appliedNames !== undefined,
    applied: [...applied],
    pending: fileNames.filter((name) => !appliedSet.has(name)),
    missingFiles: applied.filter((name) => !fileSet.has(name)),
  };
}

/** Only connection settings; pool sizing is not relevant for a one-off migration client. */
export function toClientConfig(config: DatabaseConfig): ClientConfig {
  return {
    host: config.host,
    port: config.port,
    database: config.database,
    user: config.user,
    password: config.password,
    connectionTimeoutMillis: config.connectionTimeoutMillis,
  };
}

export type MigrationDirection = "up" | "down";

export interface RunMigrationsInput {
  clientConfig: ClientConfig;
  direction: MigrationDirection;
  directory?: string;
  /** Defaults: all pending migrations for `up`, exactly one for `down`. */
  count?: number;
}

const migrationLogger = {
  debug: () => undefined,
  info: (message: string) => console.info(message),
  warn: (message: string) => console.warn(message),
  error: (message: string) => console.error(message),
};

export function buildRunnerOptions({
  clientConfig,
  direction,
  directory = resolveMigrationsDir(),
  count = direction === "down" ? 1 : Infinity,
}: RunMigrationsInput): RunnerOption {
  return {
    // A config object, never a connection string: the password stays out of URLs.
    databaseUrl: clientConfig,
    dir: directory,
    ignorePattern: MIGRATION_IGNORE_PATTERN,
    direction,
    count,
    migrationsTable: MIGRATIONS_TABLE,
    checkOrder: true,
    // All pending migrations commit together or roll back together.
    singleTransaction: true,
    // A second concurrent run fails immediately instead of running twice.
    advisoryLockMode: "fail",
    verbose: false,
    logger: migrationLogger,
  };
}

export async function runMigrations(input: RunMigrationsInput): Promise<string[]> {
  const ran = await runner(buildRunnerOptions(input));

  return ran.map((migration) => migration.name);
}

export async function readMigrationStatus(
  clientConfig: ClientConfig,
  directory: string = resolveMigrationsDir(),
): Promise<MigrationStatus> {
  const fileNames = listMigrationNames(directory);
  const client = new Client(clientConfig);

  await client.connect();

  try {
    const table = await client.query<{ present: boolean }>(
      "SELECT to_regclass($1) IS NOT NULL AS present",
      ["public." + MIGRATIONS_TABLE],
    );

    if (!table.rows[0]?.present) {
      return computeMigrationStatus(fileNames, undefined);
    }

    const rows = await client.query<{ name: string }>(
      `SELECT name FROM public.${MIGRATIONS_TABLE} ORDER BY run_on, id`,
    );

    return computeMigrationStatus(
      fileNames,
      rows.rows.map((row) => row.name),
    );
  } finally {
    await client.end();
  }
}

export interface ParsedMigrateArgs {
  command: "up" | "down" | "status";
  check: boolean;
}

export const MIGRATE_USAGE =
  "Usage: migrate-cli <up | down | status [--check]>\n" +
  "  up              apply all pending migrations\n" +
  "  down            roll back exactly one migration\n" +
  "  status          show applied and pending migrations (exit 0)\n" +
  "  status --check  exit 1 if migrations are pending, the migrations table is missing,\n" +
  "                  or an applied migration's file is missing";

export function parseMigrateArgs(args: readonly string[]): ParsedMigrateArgs {
  const [command, ...rest] = args;

  if (command === "up" || command === "down") {
    if (rest.length > 0) {
      throw new Error(`"${command}" takes no arguments.`);
    }

    return { command, check: false };
  }

  if (command === "status") {
    if (rest.length === 0) {
      return { command, check: false };
    }

    if (rest.length === 1 && rest[0] === "--check") {
      return { command, check: true };
    }

    throw new Error('"status" accepts only the optional flag --check.');
  }

  throw new Error(
    command === undefined ? "A command is required." : `Unknown command "${command}".`,
  );
}

export function formatMigrationStatus(status: MigrationStatus, directory: string): string {
  const list = (names: readonly string[]) =>
    names.length === 0 ? "  (none)" : names.map((name) => "  " + name).join("\n");

  return [
    "Migrations directory: " + directory,
    "Migrations table: " + (status.tablePresent ? "present" : "missing (no migration has run yet)"),
    `Applied (${status.applied.length}):`,
    list(status.applied),
    `Pending (${status.pending.length}):`,
    list(status.pending),
    ...(status.missingFiles.length > 0
      ? [`Applied but missing a file (${status.missingFiles.length}):`, list(status.missingFiles)]
      : []),
  ].join("\n");
}

/** Problems that make `status --check` fail. Empty means the database is up to date. */
export function migrationCheckProblems(status: MigrationStatus): string[] {
  const problems: string[] = [];

  if (!status.tablePresent) {
    problems.push("the migrations table does not exist");
  }

  if (status.pending.length > 0) {
    problems.push(`${status.pending.length} pending migration(s)`);
  }

  if (status.missingFiles.length > 0) {
    problems.push(`${status.missingFiles.length} applied migration(s) without a file`);
  }

  return problems;
}

/** Defense in depth: never echo the password, even if a library put it in a message. */
export function redactSecret(message: string, secret: string): string {
  return secret ? message.split(secret).join("[redacted]") : message;
}

export interface MigrateCommandDependencies {
  loadConfig: () => DatabaseConfig;
  run: (input: RunMigrationsInput) => Promise<string[]>;
  readStatus: (clientConfig: ClientConfig, directory: string) => Promise<MigrationStatus>;
  directory: string;
  out: (message: string) => void;
  err: (message: string) => void;
}

const defaultDependencies: MigrateCommandDependencies = {
  loadConfig: () => loadDatabaseConfig(),
  run: runMigrations,
  readStatus: readMigrationStatus,
  directory: resolveMigrationsDir(),
  out: (message) => console.info(message),
  err: (message) => console.error(message),
};

/**
 * Runs one migration command and returns the process exit code:
 * 0 success, 1 failure (or `status --check` found problems), 2 usage error.
 */
export async function runMigrateCommand(
  args: readonly string[],
  dependencies: Partial<MigrateCommandDependencies> = {},
): Promise<number> {
  const deps = { ...defaultDependencies, ...dependencies };
  let parsed: ParsedMigrateArgs;

  try {
    parsed = parseMigrateArgs(args);
  } catch (error) {
    deps.err(
      (error instanceof Error ? error.message : "Invalid arguments.") + "\n" + MIGRATE_USAGE,
    );
    return 2;
  }

  let password = "";

  try {
    const config = deps.loadConfig();
    password = config.password;
    const clientConfig = toClientConfig(config);

    if (parsed.command === "status") {
      const status = await deps.readStatus(clientConfig, deps.directory);
      deps.out(formatMigrationStatus(status, deps.directory));

      if (parsed.check) {
        const problems = migrationCheckProblems(status);

        if (problems.length > 0) {
          deps.err("Migration check failed: " + problems.join("; ") + ".");
          return 1;
        }

        deps.out("Migration check passed: the database is up to date.");
      }

      return 0;
    }

    const ran = await deps.run({
      clientConfig,
      direction: parsed.command,
      directory: deps.directory,
    });
    const verb = parsed.command === "up" ? "Applied" : "Rolled back";
    deps.out(
      ran.length === 0
        ? `${verb} 0 migrations.`
        : `${verb} ${ran.length} migration(s): ${ran.join(", ")}.`,
    );

    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error.";
    deps.err(`Migration ${parsed.command} failed: ${redactSecret(message, password)}`);
    return 1;
  }
}
