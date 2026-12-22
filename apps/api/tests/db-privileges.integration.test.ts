// The least-privilege roles on the real, migrated Compose database: the exact
// privilege matrix, every granted right used, and every other one refused.
// Runs in the db-roles container, the only one with all four password files
// (CI smoke step 02). Nothing it writes is committed.
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DatabaseRoleKey } from "../src/db/roles.js";
import {
  adminClientConfig,
  EXPECTED_PRIVILEGES,
  expectedPrivileges,
  readPrivileges,
  roleClientConfig,
} from "./db-privileges-helpers.js";

const shouldRun = process.env.DEVMIRROR_RUN_DB_PRIVILEGES === "1";
const TABLES = Object.keys(EXPECTED_PRIVILEGES);
const DENIED = "42501";

/** One statement per right that needs exactly that right and touches no row. */
const STATEMENTS: Record<string, (table: string, column: string) => string> = {
  SELECT: (table) => `SELECT 1 FROM ${table} LIMIT 0`,
  INSERT: (table) => `INSERT INTO ${table} DEFAULT VALUES`,
  UPDATE: (table, column) => `UPDATE ${table} SET ${column} = DEFAULT WHERE false`,
  DELETE: (table) => `DELETE FROM ${table} WHERE false`,
  TRUNCATE: (table) => `TRUNCATE ${table}`,
};
const FIRST_COLUMN: Record<string, string> = {
  oauth_transactions: "id_hash",
  sessions: "id_hash",
  worker_probe_results: "probe_id",
};

describe.skipIf(!shouldRun)("PostgreSQL least-privilege roles", { timeout: 30_000 }, () => {
  const clients = {} as Record<DatabaseRoleKey | "admin", Client>;

  beforeAll(async () => {
    clients.admin = new Client(adminClientConfig());
    clients.migrator = new Client(roleClientConfig("migrator"));
    clients.api = new Client(roleClientConfig("api"));
    clients.worker = new Client(roleClientConfig("worker"));
    for (const client of Object.values(clients)) {
      await client.connect();
    }
  });

  afterAll(async () => {
    await Promise.allSettled(Object.values(clients).map((client) => client.end()));
  });

  /** The SQLSTATE of the refusal, or "allowed". Always rolled back. */
  async function outcome(client: Client, sql: string): Promise<string> {
    await client.query("BEGIN");
    try {
      await client.query(sql);
      return "allowed";
    } catch (error) {
      return (error as { code?: string }).code ?? "no SQLSTATE";
    } finally {
      await client.query("ROLLBACK");
    }
  }

  it("the catalogs hold exactly the expected matrix, owners, ACLs and attributes", async () => {
    expect(await readPrivileges(clients.admin)).toEqual(expectedPrivileges("devmirror"));
  });

  it.each(["migrator", "api", "worker"] as const)("%s logs in as itself", async (key) => {
    const result = await clients[key].query(
      "SELECT current_user AS name, session_user AS session, rolsuper FROM pg_roles WHERE rolname = current_user",
    );

    expect(result.rows).toEqual([
      { name: `devmirror_${key}`, session: `devmirror_${key}`, rolsuper: false },
    ]);
  });

  it("the matrix check itself fails for an extra grant, a PUBLIC grant and an unlisted table", async () => {
    for (const sql of [
      "GRANT INSERT ON access_allowlist TO devmirror_api",
      "GRANT SELECT ON sessions TO devmirror_worker",
      "GRANT SELECT ON users TO PUBLIC",
      "GRANT SELECT (email) ON users TO devmirror_worker",
      "GRANT USAGE ON SEQUENCE pgmigrations_id_seq TO devmirror_api",
      "CREATE TABLE unlisted (id integer)",
      "CREATE SCHEMA unlisted",
      "CREATE TYPE unlisted AS ENUM ('a')",
      "GRANT TEMPORARY ON DATABASE devmirror TO PUBLIC",
      "GRANT devmirror_migrator TO devmirror_api",
      "ALTER ROLE devmirror_api CREATEDB",
      "ALTER DEFAULT PRIVILEGES FOR ROLE devmirror_migrator GRANT SELECT ON TABLES TO devmirror_api",
    ]) {
      await clients.admin.query("BEGIN");
      try {
        await clients.admin.query(sql);
        expect(await readPrivileges(clients.admin), sql).not.toEqual(
          expectedPrivileges("devmirror"),
        );
      } finally {
        await clients.admin.query("ROLLBACK");
      }
    }
  });

  it("api: every granted right works on real rows", async () => {
    const { api } = clients;
    const used: string[] = [];
    const run = async (cell: string, sql: string, rows = 1) => {
      const result = await api.query(sql);
      expect(result.rowCount, cell).toBe(rows);
      used.push(cell);
    };
    const id = "'00000000-0000-4000-8000-000000000001'";
    const hash = `decode(repeat('ab', 32), 'hex')`;

    await api.query("BEGIN");
    try {
      await run("users INSERT", `INSERT INTO users (id, display_name) VALUES (${id}, 'Fake')`);
      await run("users SELECT", `SELECT * FROM users WHERE id = ${id}`);
      await run("users UPDATE", `UPDATE users SET deleted_at = now() WHERE id = ${id}`);
      await run(
        "auth_identities INSERT",
        `INSERT INTO auth_identities (user_id, provider, provider_user_id) VALUES (${id}, 'google', 'matrix-test')`,
      );
      await run(
        "auth_identities SELECT",
        `SELECT * FROM auth_identities WHERE user_id = ${id} FOR UPDATE`,
      );
      await run(
        "auth_identities UPDATE",
        `UPDATE auth_identities SET email_verified = true WHERE user_id = ${id}`,
      );
      await run(
        "sessions INSERT",
        `INSERT INTO sessions VALUES (${hash}, ${id}, repeat('c', 43), now(), now(), now() + interval '1 hour')`,
      );
      await run("sessions SELECT", `SELECT * FROM sessions WHERE id_hash = ${hash}`);
      await run(
        "sessions UPDATE",
        `UPDATE sessions SET last_seen_at = now() WHERE id_hash = ${hash}`,
      );
      await run("sessions DELETE", `DELETE FROM sessions WHERE id_hash = ${hash}`);
      await run(
        "oauth_transactions INSERT",
        `INSERT INTO oauth_transactions (id_hash, state_hash, code_verifier, provider, intent, created_at, expires_at)
         VALUES (${hash}, ${hash}, repeat('v', 43), 'github', 'sign-in', now(), now() + interval '1 minute')`,
      );
      await run(
        "oauth_transactions SELECT",
        `SELECT * FROM oauth_transactions WHERE id_hash = ${hash}`,
      );
      await run(
        "oauth_transactions DELETE",
        `DELETE FROM oauth_transactions WHERE id_hash = ${hash} RETURNING state_hash`,
      );
      await api.query("SELECT * FROM access_allowlist");
      used.push("access_allowlist SELECT");
    } finally {
      await api.query("ROLLBACK");
    }

    expect(used.sort()).toEqual(granted("devmirror_api"));
  });

  it("worker: every granted right works on a real row", async () => {
    const { worker } = clients;

    await worker.query("BEGIN");
    try {
      const inserted = await worker.query(
        "INSERT INTO worker_probe_results (probe_id, job_id, attempts_made) VALUES ('matrix-test', 'x', 1) ON CONFLICT (probe_id) DO NOTHING",
      );
      const selected = await worker.query(
        "SELECT * FROM worker_probe_results WHERE probe_id = 'matrix-test'",
      );
      expect([inserted.rowCount, selected.rowCount]).toEqual([1, 1]);
    } finally {
      await worker.query("ROLLBACK");
    }

    expect(granted("devmirror_worker")).toEqual([
      "worker_probe_results INSERT",
      "worker_probe_results SELECT",
    ]);
  });

  function granted(role: "devmirror_api" | "devmirror_worker"): string[] {
    return Object.entries(EXPECTED_PRIVILEGES)
      .flatMap(([table, roles]) => roles[role].map((privilege) => `${table} ${privilege}`))
      .sort();
  }

  describe.each(["api", "worker"] as const)("%s is refused", (key) => {
    const role = `devmirror_${key}` as const;

    it("every table right that is not in the matrix (42501)", async () => {
      const wrong: string[] = [];
      let refused = 0;

      for (const table of TABLES) {
        for (const [privilege, statement] of Object.entries(STATEMENTS)) {
          if (EXPECTED_PRIVILEGES[table]?.[role].includes(privilege)) {
            continue;
          }
          const result = await outcome(clients[key], statement(table, FIRST_COLUMN[table] ?? "id"));
          refused += 1;
          if (result !== DENIED) {
            wrong.push(`${privilege} on ${table}: ${result}`);
          }
        }
      }

      expect(wrong).toEqual([]);
      expect(refused).toBe(TABLES.length * 5 - granted(role).length);
    });

    it.each([
      ["CREATE TABLE", "CREATE TABLE intruder (id integer)"],
      ["CREATE TEMP TABLE", "CREATE TEMP TABLE intruder (id integer)"],
      ["CREATE SCHEMA", "CREATE SCHEMA intruder"],
      ["CREATE FUNCTION", "CREATE FUNCTION intruder() RETURNS integer LANGUAGE sql AS 'SELECT 1'"],
      ["CREATE ROLE", "CREATE ROLE intruder"],
      ["its own attributes", `ALTER ROLE devmirror_${key} SUPERUSER`],
      ["becoming the migrator", "SET ROLE devmirror_migrator"],
      ["becoming the superuser", "SET ROLE devmirror"],
      ["COPY FROM PROGRAM", "COPY worker_probe_results FROM PROGRAM 'true'"],
      ["COPY TO PROGRAM", "COPY (SELECT 1) TO PROGRAM 'true'"],
      ["server files", "SELECT pg_read_file('/etc/hostname')"],
      ["password verifiers", "SELECT rolpassword FROM pg_authid"],
      [
        "ALTER DEFAULT PRIVILEGES",
        "ALTER DEFAULT PRIVILEGES FOR ROLE devmirror_migrator GRANT SELECT ON TABLES TO PUBLIC",
      ],
      ...TABLES.flatMap((table) => [
        [`ALTER TABLE ${table}`, `ALTER TABLE ${table} ADD COLUMN intruder integer`],
        [`DROP TABLE ${table}`, `DROP TABLE ${table} CASCADE`],
        [`CREATE INDEX on ${table}`, `CREATE INDEX ON ${table} ((1))`],
      ]),
    ])("%s (42501)", async (_label, sql) => {
      expect(await outcome(clients[key], sql)).toBe(DENIED);
    });

    // Neither can run inside a transaction block.
    it.each(["CREATE DATABASE intruder", "ALTER SYSTEM SET log_statement = 'none'"])(
      "%s (42501)",
      async (sql) => {
        await expect(clients[key].query(sql)).rejects.toMatchObject({ code: DENIED });
      },
    );

    it.each(["postgres", "template1"])(
      "connecting to the database %s (42501)",
      async (database) => {
        const client = new Client({ ...roleClientConfig(key), database });
        await expect(client.connect()).rejects.toMatchObject({ code: DENIED });
      },
    );
  });
});
