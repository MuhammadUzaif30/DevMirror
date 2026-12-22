// The role setup on a throwaway PostgreSQL server (scripts/ci/smoke/
// db-roles-scratch.sh): upgrade of a database made before the roles existed,
// repeat runs, password rotation, and the server log. The server is started
// with every kind of statement logging on, and its log is read back here.
// The tests build on each other and run in order.
import { createHash, randomBytes } from "node:crypto";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, type ClientConfig } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  listMigrationNames,
  readMigrationStatus,
  resolveMigrationsDir,
  runMigrations,
} from "../src/db/migrate.js";
import {
  bootstrapDatabaseRoles,
  DATABASE_ROLE_KEYS,
  DATABASE_ROLES,
  describeRoleSetupFailure,
  type DatabaseRoleKey,
  type DatabaseRolePasswords,
} from "../src/db/roles.js";
import { createScramVerifier } from "../src/db/scram.js";
import { adminClientConfig, expectedPrivileges, readPrivileges } from "./db-privileges-helpers.js";

const shouldRun = process.env.DEVMIRROR_RUN_DB_ROLES_SCRATCH === "1";
const SERVER_LOG = "/tmp/pglog/all.log";
const GRANTS_MIGRATION = "1797945971049_grant_runtime_roles";
const VERIFIER = /SCRAM-SHA-256\$/;

const newPasswords = (): DatabaseRolePasswords => ({
  migrator: randomBytes(32).toString("hex"),
  api: randomBytes(32).toString("hex"),
  worker: randomBytes(32).toString("hex"),
});

describe.skipIf(!shouldRun)("database role setup on a scratch server", { timeout: 60_000 }, () => {
  let admin: Client;
  let directory: string;
  let before: string[];
  const first = newPasswords();
  const second = newPasswords();
  const refused = newPasswords();

  beforeAll(async () => {
    admin = new Client(adminClientConfig());
    await admin.connect();
    directory = mkdtempSync(join(tmpdir(), "devmirror-migrations-"));
  });

  afterAll(async () => {
    await admin?.end();
    rmSync(directory, { recursive: true, force: true });
  });

  async function setUpRoles(passwords: DatabaseRolePasswords | undefined): Promise<string[]> {
    const client = new Client(adminClientConfig());
    const lines: string[] = [];
    await client.connect();
    try {
      await bootstrapDatabaseRoles(client, { passwords, log: (line) => lines.push(line) });
      return lines;
    } finally {
      await client.end();
    }
  }

  const as = (key: DatabaseRoleKey, password: string): ClientConfig => ({
    ...adminClientConfig(),
    user: DATABASE_ROLES[key],
    password,
  });

  async function login(key: DatabaseRoleKey, password: string): Promise<string> {
    const client = new Client(as(key, password));
    try {
      await client.connect();
      return (await client.query<{ name: string }>("SELECT current_user AS name")).rows[0]!.name;
    } catch (error) {
      return (error as { code?: string }).code ?? "no SQLSTATE";
    } finally {
      await client.end().catch(() => undefined);
    }
  }

  /** Every row of every application table, as text. */
  async function rows(): Promise<string[]> {
    const result = await admin.query<{ line: string }>(
      [
        "users",
        "auth_identities",
        "access_allowlist",
        "sessions",
        "oauth_transactions",
        "worker_probe_results",
        "pgmigrations",
      ]
        .map(
          (table) =>
            `SELECT '${table} ' || (to_jsonb(t) - 'later_note')::text AS line FROM ${table} t` +
            (table === "pgmigrations" ? " WHERE id <= 2" : ""),
        )
        .join(" UNION ALL "),
    );
    return result.rows.map((row) => row.line).sort();
  }

  /** The role rows with their physical version: any rewrite changes xmin. */
  async function roleRows(): Promise<unknown[]> {
    return (
      await admin.query(
        "SELECT xmin::text, * FROM pg_authid WHERE rolname LIKE 'devmirror\\_%' ORDER BY rolname",
      )
    ).rows.map((row: { rolpassword: string | null }) => ({
      ...row,
      // Hashed, so that a failing comparison never prints a verifier.
      rolpassword: createHash("sha256")
        .update(row.rolpassword ?? "")
        .digest("hex"),
    }));
  }

  async function verifiers(): Promise<string[]> {
    const result = await admin.query<{ rolpassword: string }>(
      "SELECT rolpassword FROM pg_authid WHERE rolname LIKE 'devmirror\\_%'",
    );
    return result.rows.map((row) => row.rolpassword);
  }

  const readServerLog = async () =>
    (await admin.query<{ log: string }>("SELECT pg_read_file($1) AS log", [SERVER_LOG])).rows[0]!
      .log;

  function migrationsIn(name: string, names: string[], extra: Record<string, string> = {}): string {
    const target = mkdtempSync(join(directory, `${name}-`));
    for (const file of names) {
      copyFileSync(join(resolveMigrationsDir(), `${file}.sql`), join(target, `${file}.sql`));
    }
    for (const [file, sql] of Object.entries(extra)) {
      writeFileSync(join(target, `${file}.sql`), sql);
    }
    return target;
  }

  it("starts from a database of the previous version, with data in every table", async () => {
    const old = migrationsIn(
      "old",
      listMigrationNames(resolveMigrationsDir()).filter((name) => name < GRANTS_MIGRATION),
    );
    expect(
      await runMigrations({ clientConfig: adminClientConfig(), direction: "up", directory: old }),
    ).toHaveLength(2);
    await admin.query(`
      INSERT INTO users (id, email, display_name)
        VALUES ('00000000-0000-4000-8000-000000000001', 'fake@example.test', 'Fake');
      INSERT INTO auth_identities (user_id, provider, provider_user_id)
        SELECT id, 'github', '12345678' FROM users;
      INSERT INTO access_allowlist (identifier_type, identifier, added_by)
        VALUES ('github_id', '12345678', 'scratch-test');
      INSERT INTO sessions SELECT decode(repeat('ab', 32), 'hex'), id, repeat('c', 43),
        now(), now(), now() + interval '1 day' FROM users;
      INSERT INTO oauth_transactions (id_hash, state_hash, code_verifier, provider, intent, created_at, expires_at)
        VALUES (decode(repeat('cd', 32), 'hex'), decode(repeat('ef', 32), 'hex'), repeat('v', 43),
                'github', 'sign-in', now(), now() + interval '1 day');
      INSERT INTO worker_probe_results (probe_id, job_id, attempts_made) VALUES ('scratch', 'x', 1);
      CREATE SEQUENCE scratch_standalone_seq;
      CREATE TABLE scratch_serial (id serial PRIMARY KEY, other integer GENERATED ALWAYS AS IDENTITY);
    `);
    before = await rows();
    expect(before).toHaveLength(8);
  });

  it("the grants migration fails, and is not recorded, while the roles do not exist", async () => {
    await expect(
      runMigrations({ clientConfig: adminClientConfig(), direction: "up" }),
    ).rejects.toMatchObject({ code: "42704" });

    const status = await readMigrationStatus(adminClientConfig());
    expect(status.pending).toEqual([GRANTS_MIGRATION]);
    expect(status.applied).toHaveLength(2);
  });

  it("creates the roles without a login while no password file is configured", async () => {
    const lines = await setUpRoles(undefined);

    expect(lines.filter((line) => line.startsWith("created role "))).toHaveLength(3);
    expect(lines).toContain("moved table users to devmirror_migrator");
    expect(lines).toContain("moved sequence scratch_standalone_seq to devmirror_migrator");
    const roles = await admin.query(
      "SELECT DISTINCT rolcanlogin, rolpassword FROM pg_authid WHERE rolname LIKE 'devmirror\\_%'",
    );
    expect(roles.rows).toEqual([{ rolcanlogin: false, rolpassword: null }]);
    expect(await login("api", first.api)).not.toBe("devmirror_api");
    expect(await rows()).toEqual(before);
    expect(await setUpRoles(undefined)).toEqual([]);
  });

  it("sequences move with their table; everything in public belongs to the migrator", async () => {
    const owners = await admin.query(
      `SELECT DISTINCT pg_get_userbyid(relowner)::text AS owner FROM pg_class
       WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'S', 'i')`,
    );
    expect(owners.rows).toEqual([{ owner: "devmirror_migrator" }]);
    await admin.query("DROP TABLE scratch_serial; DROP SEQUENCE scratch_standalone_seq");
  });

  it("with the password files every role can log in; the database itself stays with the superuser", async () => {
    expect(await setUpRoles(first)).toEqual(
      DATABASE_ROLE_KEYS.map((key) => `set the password of ${DATABASE_ROLES[key]}`),
    );
    for (const key of DATABASE_ROLE_KEYS) {
      expect(await login(key, first[key])).toBe(DATABASE_ROLES[key]);
      expect(await login(key, second[key])).toBe("28P01");
    }
    const owner = await admin.query(
      "SELECT pg_get_userbyid(datdba)::text AS owner FROM pg_database WHERE datname = current_database()",
    );
    expect(owner.rows).toEqual([{ owner: "devmirror" }]);
  });

  it("the migrator applies the grants migration, and the matrix is exact", async () => {
    expect(
      await runMigrations({ clientConfig: as("migrator", first.migrator), direction: "up" }),
    ).toEqual([GRANTS_MIGRATION]);
    expect(await readPrivileges(admin)).toEqual(expectedPrivileges("devmirror"));
    expect(await rows()).toEqual(before);
  });

  it("a second run changes nothing", async () => {
    const roles = await roleRows();
    const privileges = await readPrivileges(admin);

    expect(await setUpRoles(first)).toEqual([]);
    expect(await roleRows()).toEqual(roles);
    expect(await readPrivileges(admin)).toEqual(privileges);
    expect(await rows()).toEqual(before);
  });

  it("later migrations work as the migrator: ALTER an old table, create one with its own GRANT", async () => {
    const later = migrationsIn("later", listMigrationNames(resolveMigrationsDir()), {
      "9000000000001_alter_users":
        "-- Up Migration\nALTER TABLE users ADD COLUMN later_note text;\n" +
        "UPDATE users SET later_note = 'x';\n-- Down Migration\nALTER TABLE users DROP COLUMN later_note;\n",
      "9000000000002_create_later":
        "-- Up Migration\nCREATE TABLE later (id integer);\nGRANT SELECT ON later TO devmirror_worker;\n" +
        "-- Down Migration\nDROP TABLE later;\n",
    });
    const clientConfig = as("migrator", first.migrator);

    expect(await runMigrations({ clientConfig, direction: "up", directory: later })).toHaveLength(
      2,
    );
    expect(await rows()).toEqual(before);
    // The new table is not in the reviewed matrix, so the matrix check fails.
    expect((await readPrivileges(admin)).grants).toContain("later devmirror_worker SELECT");
    expect(await readPrivileges(admin)).not.toEqual(expectedPrivileges("devmirror"));

    await runMigrations({ clientConfig, direction: "down", directory: later, count: 2 });
    expect(await readPrivileges(admin)).toEqual(expectedPrivileges("devmirror"));
    expect(await rows()).toEqual(before);
  });

  it("after a rotation the old passwords fail and the new ones work", async () => {
    expect(await setUpRoles(second)).toHaveLength(3);
    for (const key of DATABASE_ROLE_KEYS) {
      expect(await login(key, first[key])).toBe("28P01");
      expect(await login(key, second[key])).toBe(DATABASE_ROLES[key]);
    }
  });

  it("restores the restricted attributes, removes memberships, and refuses to run as a role that is not superuser", async () => {
    await admin.query("ALTER ROLE devmirror_api CREATEDB INHERIT VALID UNTIL '2020-01-01'");
    await admin.query("GRANT devmirror_migrator TO devmirror_api WITH ADMIN OPTION");
    await admin.query("GRANT pg_read_all_data TO devmirror_worker");
    expect((await setUpRoles(second)).sort()).toEqual([
      "removed devmirror_api from devmirror_migrator",
      "removed devmirror_worker from pg_read_all_data",
      "restored the restricted attributes of devmirror_api",
    ]);
    expect(await login("api", second.api)).toBe("devmirror_api");
    expect(await readPrivileges(admin)).toEqual(expectedPrivileges("devmirror"));

    const client = new Client(as("migrator", second.migrator));
    await client.connect();
    try {
      await expect(bootstrapDatabaseRoles(client, { passwords: second })).rejects.toThrow(
        "must connect as the bootstrap superuser",
      );
    } finally {
      await client.end();
    }
  });

  it("a failed password statement changes nothing and reports only its SQLSTATE", async () => {
    // Read-only transactions make ALTER ROLE ... PASSWORD fail; with the
    // roles already in place it is the first statement that writes.
    await admin.query("ALTER ROLE devmirror SET default_transaction_read_only = on");
    let failure: unknown;
    try {
      await setUpRoles(refused);
    } catch (error) {
      failure = error;
    } finally {
      await admin.query("ALTER ROLE devmirror RESET default_transaction_read_only");
    }

    expect(describeRoleSetupFailure(failure)).toBe(
      "PostgreSQL refused a statement (SQLSTATE 25006); nothing was changed.",
    );
    for (const key of DATABASE_ROLE_KEYS) {
      expect(await login(key, second[key])).toBe(DATABASE_ROLES[key]);
    }
  });

  it("no password or verifier is in the server log, although it logs every statement", async () => {
    const log = await readServerLog();

    // The log does cover this: ordinary statements, and the failure above.
    // Compared as booleans: a failure must not print the log.
    expect(log.includes("ADD COLUMN later_note")).toBe(true);
    expect(log.includes("cannot execute ALTER ROLE in a read-only transaction")).toBe(true);
    expect(VERIFIER.test(log)).toBe(false);
    for (const secret of [
      ...(await verifiers()),
      ...[first, second, refused].flatMap((passwords) => Object.values(passwords)),
    ]) {
      expect(log.includes(secret)).toBe(false);
    }

    // Control: the same kind of statement without the quiet session settings
    // is logged with its verifier, both when it works and when it fails.
    const canary = createScramVerifier("test-only-canary");
    await admin.query(`CREATE ROLE canary PASSWORD '${canary}'`);
    await admin.query("DROP ROLE canary");
    expect((await readServerLog()).includes(canary)).toBe(true);
    const failedCanary = createScramVerifier("test-only-canary");
    await admin.query(
      "SET log_statement = 'none'; SET log_min_duration_statement = -1; SET debug_print_parse = off; SET log_transaction_sample_rate = 0",
    );
    await expect(admin.query(`ALTER ROLE canary PASSWORD '${failedCanary}'`)).rejects.toThrow();
    expect((await readServerLog()).includes(failedCanary)).toBe(true);
  });
});
