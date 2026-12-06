import { Pool } from "pg";
import { loadDatabaseConfig } from "../config/database.js";
import { createPostgresSocketFactory } from "./socket.js";

export function createDatabasePool(): Pool {
  // Connects through CancellableDnsSocket, so a DNS lookup of a stopped or
  // unreachable PostgreSQL host never delays the API's exit.
  const pool = new Pool({ ...loadDatabaseConfig(), stream: createPostgresSocketFactory() });

  pool.on("error", () => {
    console.error("Unexpected error from an idle PostgreSQL connection.");
  });

  return pool;
}
