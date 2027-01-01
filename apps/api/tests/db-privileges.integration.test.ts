// The least-privilege roles on the real, migrated Compose database: the exact
// privilege matrix, every granted right used, and every other one refused.
// Runs in the db-roles container, the only one with all four password files
// (CI smoke step 02). Nothing it writes is committed.
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DatabaseRoleKey } from "../src/db/roles.js";
import {
  adminClientConfig,
  EXPECTED_COLUMN_PRIVILEGES,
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
  ai_status: "only_one",
  explanation_groups: "position",
  insight_items: "position",
  insights: "analysis_id",
  oauth_transactions: "id_hash",
  personalizations: "user_id",
  relations: "position",
  sessions: "id_hash",
  symbol_uses: "position",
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
      "GRANT UPDATE (status) ON analysis_runs TO devmirror_api",
      "GRANT INSERT ON symbols TO devmirror_api",
      "GRANT DELETE ON repositories TO devmirror_api",
      "GRANT UPDATE (full_name) ON repositories TO devmirror_api",
      "GRANT DELETE ON relations TO devmirror_api",
      "GRANT UPDATE ON relations TO devmirror_worker",
      "GRANT DELETE ON routes TO devmirror_worker",
      "REVOKE SELECT ON relations FROM devmirror_api",
      "GRANT SELECT ON personalizations TO devmirror_worker",
      "GRANT DELETE ON personalizations TO devmirror_api",
      "GRANT SELECT ON ai_requests TO devmirror_api",
      "GRANT INSERT ON explanations TO devmirror_api",
      "GRANT UPDATE (is_on) ON ai_status TO devmirror_api",
      "GRANT UPDATE (about) ON explanations TO devmirror_api",
      "GRANT UPDATE (user_id) ON explanations TO devmirror_worker",
      "GRANT UPDATE ON explanation_groups TO devmirror_worker",
      "GRANT SELECT (units_consumed) ON usage_records TO devmirror_worker",
      "GRANT DELETE ON ai_requests TO devmirror_worker",
      "GRANT UPDATE (created_at) ON ai_requests TO devmirror_worker",
      "GRANT UPDATE (user_id) ON personalizations TO devmirror_api",
      "GRANT SELECT ON text_reports TO devmirror_worker",
      "GRANT UPDATE (texts) ON text_reports TO devmirror_api",
      "GRANT INSERT (note) ON text_reports TO devmirror_api",
      "GRANT UPDATE ON insight_items TO devmirror_worker",
      "GRANT INSERT ON insights TO devmirror_api",
      "REVOKE SELECT ON symbol_uses FROM devmirror_api",
      "GRANT UPDATE ON symbols TO devmirror_worker",
      "REVOKE SELECT ON symbols FROM devmirror_api",
      "GRANT INSERT (commit_sha) ON analysis_runs TO devmirror_api",
      "REVOKE UPDATE (cancel_requested_at) ON analysis_runs FROM devmirror_api",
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
      await run(
        "analysis_runs.user_id devmirror_api INSERT",
        `INSERT INTO analysis_runs (user_id, requested_name, replaces_run_id)
         VALUES (${id}, 'fake/repository', NULL)`,
      );
      used.push(
        "analysis_runs.requested_name devmirror_api INSERT",
        "analysis_runs.replaces_run_id devmirror_api INSERT",
      );
      await run(
        "analysis_runs.cancel_requested_at devmirror_api UPDATE",
        `UPDATE analysis_runs SET cancel_requested_at = now() WHERE user_id = ${id}`,
      );
      await run("analysis_runs SELECT", `SELECT * FROM analysis_runs WHERE user_id = ${id}`);
      await run(
        "usage_records INSERT",
        `INSERT INTO usage_records (user_id, operation_type, units_consumed) VALUES (${id}, 'analysis', 1)`,
      );
      await run("usage_records SELECT", `SELECT * FROM usage_records WHERE user_id = ${id}`);
      await run("analysis_files SELECT", `SELECT * FROM analysis_files WHERE path = 'none'`, 0);
      await run("symbols SELECT", `SELECT * FROM symbols WHERE name = 'none'`, 0);
      await run("repositories SELECT", `SELECT * FROM repositories WHERE id = ${id}`, 0);
      await run(
        "repositories.delete_requested_at devmirror_api UPDATE",
        `UPDATE repositories SET delete_requested_at = now() WHERE id = ${id}`,
        0,
      );
      await run(
        "repositories.texts_wanted_at devmirror_api UPDATE",
        `UPDATE repositories SET texts_wanted_at = now() WHERE id = ${id}`,
        0,
      );
      await run("relations SELECT", `SELECT * FROM relations WHERE analysis_id = ${id}`, 0);
      await run("routes SELECT", `SELECT * FROM routes WHERE id = ${id}`, 0);
      await run("external_packages SELECT", "SELECT * FROM external_packages WHERE name = '-'", 0);
      await run("insights SELECT", `SELECT * FROM insights WHERE analysis_id = ${id}`, 0);
      await run("insight_items SELECT", `SELECT * FROM insight_items WHERE key = '-'`, 0);
      await run("explanations SELECT", `SELECT * FROM explanations WHERE id = ${id}`, 0);
      await run(
        "explanations.cancel_requested_at devmirror_api UPDATE",
        `UPDATE explanations SET cancel_requested_at = now() WHERE id = ${id}`,
        0,
      );
      await run("explanation_groups SELECT", "SELECT * FROM explanation_groups LIMIT 0", 0);
      await run("ai_status SELECT", "SELECT * FROM ai_status LIMIT 0", 0);
      await run("symbol_uses SELECT", `SELECT * FROM symbol_uses WHERE analysis_id = ${id}`, 0);
      await run("personalizations SELECT", "SELECT * FROM personalizations WHERE version = 0", 0);
      // Real rows, with their repository, are written in analysis-flows.integration.test.ts.
      await run(
        "personalizations INSERT",
        `INSERT INTO personalizations (user_id, repository_id, version, items)
         SELECT owner_user_id, id, 1, '[]' FROM repositories WHERE id = ${id}`,
        0,
      );
      await run(
        "personalizations.items devmirror_api UPDATE",
        `UPDATE personalizations SET version = 2, items = '[]', updated_at = now()
         WHERE user_id = ${id}`,
        0,
      );
      used.push(
        "personalizations.updated_at devmirror_api UPDATE",
        "personalizations.version devmirror_api UPDATE",
      );
      await run("text_reports SELECT", "SELECT * FROM text_reports LIMIT 0", 0);
      await run("text_reports DELETE", `DELETE FROM text_reports WHERE id = ${id}`, 0);
      // Real rows are written in explanations-job.integration.test.ts.
      await run(
        "text_reports.note devmirror_api UPDATE",
        `UPDATE text_reports SET note = 'x' WHERE id = ${id}`,
        0,
      );
      const reported = [
        "user_id",
        "repository_id",
        "commit_sha",
        "instructions_version",
        "model",
        "texts",
        "fingerprint",
      ];
      await api.query(
        `INSERT INTO text_reports (${reported.join()})
         SELECT owner_user_id, id, '', '', '', '[]', '' FROM repositories WHERE id = ${id}`,
      );
      used.push(...reported.map((name) => `text_reports.${name} devmirror_api INSERT`));
      await api.query("SELECT * FROM access_allowlist");
      used.push("access_allowlist SELECT");
    } finally {
      await api.query("ROLLBACK");
    }

    expect(used.sort()).toEqual(
      [...granted("devmirror_api"), ...columnsOf("devmirror_api")].sort(),
    );
  });

  it("api: every column of runs and repositories it was not given is refused (42501)", async () => {
    const columns = await clients.admin.query<{ table: string; name: string }>(
      `SELECT attrelid::regclass::text AS table, attname::text AS name FROM pg_attribute
       WHERE attrelid IN ('analysis_runs'::regclass, 'repositories'::regclass,
                          'personalizations'::regclass, 'explanations'::regclass,
                          'text_reports'::regclass,
                          'ai_status'::regclass)
         AND attnum > 0 AND NOT attisdropped`,
    );
    const allowed: string[] = [];
    // A right on the whole table is in the matrix, not in the list of columns.
    const whole = new Set(granted("devmirror_api"));

    for (const { table, name } of columns.rows) {
      for (const [privilege, sql] of [
        ["INSERT", `INSERT INTO ${table} (${name}) VALUES (DEFAULT)`],
        ["UPDATE", `UPDATE ${table} SET ${name} = DEFAULT WHERE false`],
      ] as const) {
        if (whole.has(`${table} ${privilege}`)) continue;
        if ((await outcome(clients.api, sql)) !== DENIED) {
          allowed.push(`${table}.${name} devmirror_api ${privilege}`);
        }
      }
    }

    expect(columns.rows.length).toBeGreaterThan(30);
    expect(allowed.sort()).toEqual(columnsOf("devmirror_api"));
  });

  // The worker's rights on the analysis tables are used on real rows by
  // analysis-store.integration.test.ts, through the worker's own code.
  it("worker: every granted right works", async () => {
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

      for (const cell of granted("devmirror_worker")) {
        const [table = "", privilege = ""] = cell.split(" ");
        await worker.query("SAVEPOINT cell");
        const result = await worker
          .query(STATEMENTS[privilege]!(table, FIRST_COLUMN[table] ?? "id"))
          .then(
            () => "allowed",
            (error: { code?: string }) => error.code,
          );
        await worker.query("ROLLBACK TO SAVEPOINT cell");
        // Default values may violate NOT NULL, which is checked after the right.
        expect(["allowed", "23502"], cell).toContain(result);
      }
    } finally {
      await worker.query("ROLLBACK");
    }

    expect(granted("devmirror_worker")).toEqual([
      "ai_requests SELECT",
      "ai_status SELECT",
      "analysis_files DELETE",
      "analysis_files INSERT",
      "analysis_files SELECT",
      "analysis_runs DELETE",
      "analysis_runs SELECT",
      "analysis_runs UPDATE",
      "explanation_groups INSERT",
      "explanation_groups SELECT",
      "explanations SELECT",
      "external_packages DELETE",
      "external_packages INSERT",
      "external_packages SELECT",
      "insight_items DELETE",
      "insight_items INSERT",
      "insight_items SELECT",
      "insights INSERT",
      "insights SELECT",
      "relations DELETE",
      "relations INSERT",
      "relations SELECT",
      "repositories DELETE",
      "repositories INSERT",
      "repositories SELECT",
      "repositories UPDATE",
      "routes INSERT",
      "symbol_uses DELETE",
      "symbol_uses INSERT",
      "symbol_uses SELECT",
      "symbols INSERT",
      "symbols SELECT",
      "usage_records INSERT",
      "worker_probe_results INSERT",
      "worker_probe_results SELECT",
    ]);
  });

  function granted(role: "devmirror_api" | "devmirror_worker"): string[] {
    return Object.entries(EXPECTED_PRIVILEGES)
      .flatMap(([table, roles]) => roles[role].map((privilege) => `${table} ${privilege}`))
      .sort();
  }

  function columnsOf(role: "devmirror_api" | "devmirror_worker"): string[] {
    return EXPECTED_COLUMN_PRIVILEGES.filter((line) => line.includes(` ${role} `));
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
          // With a right on some columns, "DEFAULT VALUES" and a SELECT without
          // columns need no other one: name a column that was not given.
          const partial = EXPECTED_COLUMN_PRIVILEGES.some(
            (line) => line.startsWith(`${table}.`) && line.endsWith(` ${role} ${privilege}`),
          );
          const sql =
            partial && privilege === "INSERT"
              ? `INSERT INTO ${table} (${FIRST_COLUMN[table] ?? "id"}) VALUES (DEFAULT)`
              : partial && privilege === "SELECT"
                ? `SELECT * FROM ${table} LIMIT 0`
                : statement(table, FIRST_COLUMN[table] ?? "id");
          const result = await outcome(clients[key], sql);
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
