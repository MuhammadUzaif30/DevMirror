import { Pool } from "pg";
import { loadDatabaseConfig } from "../config/database.js";

export function createDatabasePool(): Pool {
  const pool = new Pool(loadDatabaseConfig());

  pool.on("error", () => {
    console.error("Unexpected error from an idle PostgreSQL connection.");
  });

  return pool;
}
