import { REDIS_COMMAND_TIMEOUT_MS, REDIS_CONNECT_TIMEOUT_MS } from "./timeouts.js";
import { readExternalSecretFile, repositoryRoot } from "./secret-file.js";

/**
 * Validated Redis connection settings. This is a plain object: no client is
 * created here. The connection module maps it to ioredis options.
 */
export interface RedisConfig {
  host: string;
  port: number;
  db: number;
  password: string;
  connectTimeoutMs: number;
  commandTimeoutMs: number;
}

const DEFAULT_REDIS_PORT = 6379;
// Redis provides databases 0-15 by default.
const MAX_REDIS_DATABASE_INDEX = 15;

/**
 * Loads REDIS_URL (host, port and database only) and REDIS_PASSWORD_FILE.
 *
 * Credentials are never accepted in the URL: not as a username, a password,
 * or a query parameter. Error messages never repeat the URL, the path, or
 * the password.
 */
export function loadRedisConfig(
  environment: NodeJS.ProcessEnv = process.env,
  workspaceRoot = repositoryRoot,
): RedisConfig {
  const connectionString = environment.REDIS_URL?.trim();

  if (!connectionString) {
    throw new Error("REDIS_URL is required.");
  }

  let parsed: URL;

  try {
    parsed = new URL(connectionString);
  } catch {
    throw new Error("REDIS_URL must be a valid Redis connection URL.");
  }

  if (parsed.username || parsed.password) {
    throw new Error("REDIS_URL must not contain a username or password; use REDIS_PASSWORD_FILE.");
  }

  if (parsed.protocol !== "redis:") {
    throw new Error("REDIS_URL must use the redis: scheme (for example redis://redis:6379/0).");
  }

  // URL keeps the brackets of an IPv6 address; the client expects it without.
  const host = parsed.hostname.replace(/^\[(.*)\]$/, "$1");

  if (!host) {
    throw new Error("REDIS_URL must identify a Redis host.");
  }

  if (parsed.search || parsed.hash) {
    throw new Error("REDIS_URL must not contain query parameters or a fragment.");
  }

  const port = parsed.port ? Number(parsed.port) : DEFAULT_REDIS_PORT;

  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error("REDIS_URL must use a port from 1 to 65535.");
  }

  const databasePath = parsed.pathname === "/" ? "" : parsed.pathname.slice(1);

  if (databasePath !== "" && !/^\d{1,2}$/.test(databasePath)) {
    throw new Error(`REDIS_URL database must be a number from 0 to ${MAX_REDIS_DATABASE_INDEX}.`);
  }

  const db = databasePath === "" ? 0 : Number(databasePath);

  if (db > MAX_REDIS_DATABASE_INDEX) {
    throw new Error(`REDIS_URL database must be a number from 0 to ${MAX_REDIS_DATABASE_INDEX}.`);
  }

  const password = readExternalSecretFile(
    "REDIS_PASSWORD_FILE",
    environment.REDIS_PASSWORD_FILE,
    workspaceRoot,
  );

  // The Redis container refuses to start with such a password (see
  // compose.yaml), so reject it here too with a clear message.
  if (/\s/.test(password)) {
    throw new Error("REDIS_PASSWORD_FILE must contain a single-line password without spaces.");
  }

  return {
    host,
    port,
    db,
    password,
    connectTimeoutMs: REDIS_CONNECT_TIMEOUT_MS,
    commandTimeoutMs: REDIS_COMMAND_TIMEOUT_MS,
  };
}
