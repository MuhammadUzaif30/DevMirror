import { Pool } from "pg";
import { loadDatabaseConfig } from "../config/database.js";
import { createPostgresSocketFactory } from "./socket.js";

/** Server- and client-side limits for one statement; without them it may wait for ever. */
export interface QueryLimits {
  statement_timeout: number;
  idle_in_transaction_session_timeout: number;
  lock_timeout: number;
  query_timeout: number;
  /** Further settings of the session. */
  options?: string;
}

export function createDatabasePool(limits?: QueryLimits): Pool {
  // Connects through CancellableDnsSocket, so a DNS lookup of a stopped or
  // unreachable PostgreSQL host never delays the API's exit.
  const pool = new Pool({
    ...loadDatabaseConfig(),
    ...limits,
    stream: createPostgresSocketFactory(),
  });

  pool.on("error", () => {
    console.error("Unexpected error from an idle PostgreSQL connection.");
  });

  // The pool listens only to idle clients. When a connection is lost in the
  // middle of a transaction, its query fails and the caller deals with that;
  // without a listener the same loss would also end the whole process.
  pool.on("connect", (client) => {
    client.on("error", () => undefined);
  });

  return pool;
}
