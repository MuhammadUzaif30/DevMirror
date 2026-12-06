import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export interface DatabaseConfig {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  max: number;
  connectionTimeoutMillis: number;
  idleTimeoutMillis: number;
}

const repositoryRoot = fileURLToPath(new URL("../../../..", import.meta.url));

function isPathInside(parent: string, candidate: string): boolean {
  const pathFromParent = relative(resolve(parent), resolve(candidate));

  return (
    pathFromParent === "" ||
    (pathFromParent !== ".." &&
      !pathFromParent.startsWith(".." + sep) &&
      !isAbsolute(pathFromParent))
  );
}

export function loadDatabaseConfig(
  environment: NodeJS.ProcessEnv = process.env,
  workspaceRoot = repositoryRoot,
): DatabaseConfig {
  const connectionString = environment.DATABASE_URL?.trim();

  if (!connectionString) {
    throw new Error("DATABASE_URL is required.");
  }

  let parsedConnectionString: URL;

  try {
    parsedConnectionString = new URL(connectionString);
  } catch {
    throw new Error("DATABASE_URL must be a valid PostgreSQL connection URL.");
  }

  if (
    (parsedConnectionString.protocol !== "postgres:" &&
      parsedConnectionString.protocol !== "postgresql:") ||
    !parsedConnectionString.hostname ||
    parsedConnectionString.pathname.length <= 1
  ) {
    throw new Error("DATABASE_URL must identify a PostgreSQL host and database.");
  }

  const user = decodeURIComponent(parsedConnectionString.username);
  const database = decodeURIComponent(parsedConnectionString.pathname.slice(1));

  if (!user || !database) {
    throw new Error("DATABASE_URL must identify a PostgreSQL user and database.");
  }

  if (parsedConnectionString.password) {
    throw new Error("DATABASE_URL must not contain a password; use DATABASE_PASSWORD_FILE.");
  }

  const passwordFile = environment.DATABASE_PASSWORD_FILE?.trim();

  if (!passwordFile || !isAbsolute(passwordFile)) {
    throw new Error("DATABASE_PASSWORD_FILE must be an absolute path to an external secret file.");
  }

  const resolvedPasswordFile = resolve(passwordFile);
  const resolvedWorkspaceRoot = resolve(workspaceRoot);

  if (isPathInside(resolvedWorkspaceRoot, resolvedPasswordFile)) {
    throw new Error("DATABASE_PASSWORD_FILE must point outside the repository workspace.");
  }

  let realPasswordFile: string;

  try {
    realPasswordFile = realpathSync(resolvedPasswordFile);
  } catch {
    throw new Error("DATABASE_PASSWORD_FILE must refer to a readable external file.");
  }

  if (isPathInside(resolvedWorkspaceRoot, realPasswordFile)) {
    throw new Error("DATABASE_PASSWORD_FILE must point outside the repository workspace.");
  }

  let password: string;

  try {
    password = readFileSync(realPasswordFile, "utf8").replace(/[\r\n]+$/, "");
  } catch {
    throw new Error("DATABASE_PASSWORD_FILE must refer to a readable external file.");
  }

  if (!password) {
    throw new Error("DATABASE_PASSWORD_FILE must refer to a non-empty file.");
  }

  return {
    host: parsedConnectionString.hostname,
    port: parsedConnectionString.port ? Number(parsedConnectionString.port) : 5432,
    database,
    user,
    password,
    max: 5,
    connectionTimeoutMillis: 2_000,
    idleTimeoutMillis: 30_000,
  };
}
