import { readExternalSecretFile, repositoryRoot } from "./secret-file.js";
import { POSTGRES_CONNECT_TIMEOUT_MS } from "./timeouts.js";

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

  const password = readExternalSecretFile(
    "DATABASE_PASSWORD_FILE",
    environment.DATABASE_PASSWORD_FILE,
    workspaceRoot,
  );

  return {
    host: parsedConnectionString.hostname,
    port: parsedConnectionString.port ? Number(parsedConnectionString.port) : 5432,
    database,
    user,
    password,
    max: 5,
    connectionTimeoutMillis: POSTGRES_CONNECT_TIMEOUT_MS,
    idleTimeoutMillis: 30_000,
  };
}
