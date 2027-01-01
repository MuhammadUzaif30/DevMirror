import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { PG_MIGRATE_LOCK_ID } from "node-pg-migrate";
import { Client, type ClientConfig } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { loadDatabaseConfig } from "../src/config/database.js";
import {
  listMigrationNames,
  migrationCheckProblems,
  readMigrationStatus,
  resolveMigrationsDir,
  runMigrateCommand,
  runMigrations,
  toClientConfig,
} from "../src/db/migrate.js";
import { prepareDatabase } from "../src/db/roles.js";
import { roleClientConfig, roleDatabaseConfig } from "./db-privileges-helpers.js";

// Every test runs against its own temporary database. The configured database
// (devmirror) is used only as the maintenance connection that creates and
// drops those temporary databases; nothing is ever migrated or dropped in it.
// The superuser (admin path) creates, prepares and drops them, because
// devmirror_migrator may not; every migration runs as devmirror_migrator.
const shouldRun = process.env.DEVMIRROR_RUN_POSTGRES_INTEGRATION === "1";

const TEMP_DATABASE_PATTERN = /^devmirror_migtest_[0-9a-f]{16}$/;
const fixtures = (name: string) =>
  fileURLToPath(new URL(`./fixtures/migrations/${name}/`, import.meta.url));

function assertTemporaryDatabaseName(name: string, adminDatabase: string): void {
  if (!TEMP_DATABASE_PATTERN.test(name) || name === adminDatabase) {
    throw new Error(`Refusing to use "${name}" as a temporary migration test database.`);
  }
}

// Each test creates and drops its own database, which can take seconds on a
// loaded machine: bound tests and hooks at 30 s instead of the 5 s/10 s defaults.
describe.skipIf(!shouldRun)("PostgreSQL migrations integration", { timeout: 30_000 }, () => {
  let baseConfig: ClientConfig;
  let adminDatabase: string;
  let admin: Client;
  const created = new Set<string>();

  async function dropTemporaryDatabase(name: string): Promise<void> {
    assertTemporaryDatabaseName(name, adminDatabase);
    // The name is validated against a strict pattern above, so quoting it as
    // an identifier is safe. FORCE ends any leftover session from a failed test.
    await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    created.delete(name);
  }

  async function createTemporaryDatabase(): Promise<ClientConfig> {
    const name = `devmirror_migtest_${randomBytes(8).toString("hex")}`;
    assertTemporaryDatabaseName(name, adminDatabase);

    // Record the name before creating it, so cleanup runs even if a later
    // verification step throws.
    created.add(name);
    await admin.query(`CREATE DATABASE "${name}"`);

    const exists = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [name]);

    if (exists.rowCount !== 1) {
      throw new Error("The temporary database could not be verified after creation.");
    }

    const probe = new Client({ ...baseConfig, database: name });
    await probe.connect();

    try {
      const identity = await probe.query<{ name: string }>("SELECT current_database() AS name");

      if (identity.rows[0]?.name !== name) {
        throw new Error("Connected to an unexpected database; refusing to run migrations.");
      }

      await prepareDatabase(probe);
    } finally {
      await probe.end();
    }

    return { ...roleClientConfig("migrator"), database: name };
  }

  async function query<T extends object>(target: ClientConfig, sql: string): Promise<T[]> {
    const client = new Client(target);
    await client.connect();

    try {
      return (await client.query<T>(sql)).rows;
    } finally {
      await client.end();
    }
  }

  async function tables(target: ClientConfig): Promise<string[]> {
    const rows = await query<{ table_name: string }>(
      target,
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name LIKE 'migtest_%' ORDER BY table_name",
    );

    return rows.map((row) => row.table_name);
  }

  async function recordedNames(target: ClientConfig): Promise<string[]> {
    const rows = await query<{ name: string }>(
      target,
      "SELECT name FROM public.pgmigrations ORDER BY run_on, id",
    );

    return rows.map((row) => row.name);
  }

  beforeAll(async () => {
    const config = loadDatabaseConfig();
    baseConfig = toClientConfig(config);
    adminDatabase = config.database;
    admin = new Client(baseConfig);
    await admin.connect();
  }, 30_000);

  afterEach(async () => {
    for (const name of [...created]) {
      await dropTemporaryDatabase(name);
    }
  }, 30_000);

  afterAll(async () => {
    try {
      for (const name of [...created]) {
        await dropTemporaryDatabase(name);
      }
    } finally {
      await admin?.end();
    }
  }, 30_000);

  it("refuses unsafe temporary database names", () => {
    expect(() => assertTemporaryDatabaseName("devmirror", "devmirror")).toThrow(/Refusing/);
    expect(() => assertTemporaryDatabaseName('devmirror_migtest_x"; DROP', "devmirror")).toThrow(
      /Refusing/,
    );
  });

  it("applies pending migrations once and reports status", async () => {
    const target = await createTemporaryDatabase();
    const directory = fixtures("valid");

    const before = await readMigrationStatus(target, directory);
    expect(before).toMatchObject({
      tablePresent: false,
      pending: ["1700000000001_create_alpha", "1700000000002_create_beta"],
    });

    expect(await runMigrations({ clientConfig: target, direction: "up", directory })).toEqual([
      "1700000000001_create_alpha",
      "1700000000002_create_beta",
    ]);
    expect(await tables(target)).toEqual(["migtest_alpha", "migtest_beta"]);
    expect(await recordedNames(target)).toEqual([
      "1700000000001_create_alpha",
      "1700000000002_create_beta",
    ]);

    // Applying again is a no-op.
    expect(await runMigrations({ clientConfig: target, direction: "up", directory })).toEqual([]);
    expect(migrationCheckProblems(await readMigrationStatus(target, directory))).toEqual([]);
  });

  it("rolls back one migration at a time and reapplies", async () => {
    const target = await createTemporaryDatabase();
    const directory = fixtures("valid");
    await runMigrations({ clientConfig: target, direction: "up", directory });

    expect(await runMigrations({ clientConfig: target, direction: "down", directory })).toEqual([
      "1700000000002_create_beta",
    ]);
    expect(await tables(target)).toEqual(["migtest_alpha"]);
    expect(await recordedNames(target)).toEqual(["1700000000001_create_alpha"]);
    expect((await readMigrationStatus(target, directory)).pending).toEqual([
      "1700000000002_create_beta",
    ]);

    expect(await runMigrations({ clientConfig: target, direction: "up", directory })).toEqual([
      "1700000000002_create_beta",
    ]);
    expect(await tables(target)).toEqual(["migtest_alpha", "migtest_beta"]);

    await runMigrations({ clientConfig: target, direction: "down", directory });
    await runMigrations({ clientConfig: target, direction: "down", directory });
    expect(await tables(target)).toEqual([]);
    expect(await recordedNames(target)).toEqual([]);
  });

  it("rolls back every pending migration when one of them fails", async () => {
    const target = await createTemporaryDatabase();
    const directory = fixtures("failing");

    await expect(
      runMigrations({ clientConfig: target, direction: "up", directory }),
    ).rejects.toThrow();

    expect(await tables(target)).toEqual([]);
    expect(await recordedNames(target)).toEqual([]);
    expect((await readMigrationStatus(target, directory)).pending).toHaveLength(2);
  });

  it("fails fast instead of running concurrently with another migration", async () => {
    const target = await createTemporaryDatabase();
    const directory = fixtures("valid");
    const holder = new Client(target);
    await holder.connect();

    try {
      await holder.query("SELECT pg_advisory_lock($1)", [PG_MIGRATE_LOCK_ID]);

      await expect(
        runMigrations({ clientConfig: target, direction: "up", directory }),
      ).rejects.toThrow(/Another migration is already running/);
      expect(await tables(target)).toEqual([]);
    } finally {
      await holder.end();
    }
  });

  it("the repository's own migrations apply, roll back completely, and reapply", async () => {
    const target = await createTemporaryDatabase();
    const directory = resolveMigrationsDir();
    const names = listMigrationNames(directory);
    const probeTable = async () =>
      (
        await query<{ name: string | null }>(
          target,
          "SELECT to_regclass('public.worker_probe_results')::text AS name",
        )
      )[0]?.name ?? null;

    // The directory is no longer empty: without this the test would pass
    // trivially with zero migrations.
    expect(names).toContain("1796671288817_create_worker_probe_results");

    expect(await runMigrations({ clientConfig: target, direction: "up", directory })).toEqual(
      names,
    );
    const applied = (await readMigrationStatus(target, directory)).applied;
    expect(applied).toEqual(names);
    expect(await probeTable()).toBe("worker_probe_results");

    for (let index = 0; index < applied.length; index += 1) {
      await runMigrations({ clientConfig: target, direction: "down", directory });
    }

    expect((await readMigrationStatus(target, directory)).applied).toEqual([]);
    expect(await probeTable()).toBeNull();

    await runMigrations({ clientConfig: target, direction: "up", directory });
    expect(migrationCheckProblems(await readMigrationStatus(target, directory))).toEqual([]);
    expect(await probeTable()).toBe("worker_probe_results");
  });

  it("without relations: marked repositories do not come back, results stay but are not reused", async () => {
    const target = await createTemporaryDatabase();
    const directory = resolveMigrationsDir();
    const last = "1798243200000_create_relations";
    await runMigrations({ clientConfig: target, direction: "up", directory });
    const superuser = { ...baseConfig, database: target.database as string };
    await query(
      superuser,
      `INSERT INTO users (id, display_name) VALUES ('00000000-0000-4000-8000-000000000001', 'x');
       INSERT INTO repositories (owner_user_id, github_repo_id, full_name, visibility, default_branch,
                                 last_commit_sha, delete_requested_at)
       SELECT '00000000-0000-4000-8000-000000000001', n, 'a/r' || n, 'public', 'main',
              repeat('a', 40), CASE WHEN n = 1 THEN now() END
       FROM generate_series(1, 2) n;
       INSERT INTO analysis_runs (user_id, requested_name, repository_id, status, engine_version,
                                  commit_sha, summary, completed_at)
       SELECT owner_user_id, full_name, r.id, 'COMPLETED', engine, repeat('a', 40),
              '{"files": 1, "relations": {}}', now()
       FROM repositories r, unnest(ARRAY['scan-2', 'scan-3']) engine;`,
    );
    const runs = () =>
      query<{ name: string; engine: string; summary: object }>(
        superuser,
        `SELECT requested_name AS name, regexp_replace(engine_version, id::text, '<id>') AS engine,
                summary FROM analysis_runs ORDER BY engine_version`,
      );
    expect(await runs()).toHaveLength(4);

    while ((await readMigrationStatus(target, directory)).applied.includes(last)) {
      await runMigrations({ clientConfig: target, direction: "down", directory });
    }

    expect(await query(superuser, "SELECT full_name FROM repositories")).toEqual([
      { full_name: "a/r2" },
    ]);
    const kept = [
      { name: "a/r2", engine: "scan-2", summary: { files: 1, relations: {} } },
      { name: "a/r2", engine: "scan-3-without-relations-<id>", summary: { files: 1 } },
    ];
    expect(await runs()).toEqual(kept);
    await runMigrations({ clientConfig: target, direction: "up", directory });
    expect(await runs()).toEqual(kept);
  });

  it("without flows: notes go, results stay but are not reused as complete ones", async () => {
    const target = await createTemporaryDatabase();
    const directory = resolveMigrationsDir();
    const last = "1798372800000_create_insights";
    await runMigrations({ clientConfig: target, direction: "up", directory });
    const superuser = { ...baseConfig, database: target.database as string };
    const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    await query(
      superuser,
      `INSERT INTO users (id, display_name) VALUES ('${id(1)}', 'x');
       INSERT INTO repositories (id, owner_user_id, github_repo_id, full_name, visibility,
                                 default_branch, last_commit_sha)
       VALUES ('${id(2)}', '${id(1)}', 1, 'a/r', 'public', 'main', repeat('a', 40));
       INSERT INTO analysis_runs (user_id, requested_name, repository_id, status, engine_version,
                                  commit_sha, summary, completed_at)
       SELECT '${id(1)}', 'a/r', '${id(2)}', 'COMPLETED', engine, repeat('a', 40),
              '{"files": 1, "flows": {}}', now()
       FROM unnest(ARRAY['scan-3', 'scan-4', 'scan-5']) engine;
       INSERT INTO personalizations (user_id, repository_id, version, items)
       VALUES ('${id(1)}', '${id(2)}', 1, '[]');`,
    );

    while ((await readMigrationStatus(target, directory)).applied.includes(last)) {
      await runMigrations({ clientConfig: target, direction: "down", directory });
    }
    await runMigrations({ clientConfig: target, direction: "up", directory });

    expect(
      await query(
        superuser,
        `SELECT regexp_replace(engine_version, id::text, '<id>') AS engine, summary
         FROM analysis_runs ORDER BY engine_version`,
      ),
    ).toEqual([
      { engine: "scan-3", summary: { files: 1, flows: {} } },
      { engine: "scan-4-without-flows-<id>", summary: { files: 1 } },
      { engine: "scan-5-without-flows-<id>", summary: { files: 1 } },
    ]);
    expect(await query(superuser, "SELECT * FROM personalizations")).toEqual([]);
  });

  it("without analyze again: replaced results go, waiting runs end, one result per commit", async () => {
    const target = await createTemporaryDatabase();
    const directory = resolveMigrationsDir();
    await runMigrations({ clientConfig: target, direction: "up", directory });
    const superuser = { ...baseConfig, database: target.database as string };
    const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    await query(
      superuser,
      `INSERT INTO users (id, display_name) VALUES ('${id(1)}', 'x');
       INSERT INTO repositories (id, owner_user_id, github_repo_id, full_name, visibility,
                                 default_branch, last_commit_sha)
       VALUES ('${id(2)}', '${id(1)}', 1, 'a/r', 'public', 'main', repeat('a', 40));
       INSERT INTO analysis_runs (id, user_id, requested_name, repository_id, status, engine_version,
                                  commit_sha, summary, completed_at, superseded_at)
       SELECT run::uuid, '${id(1)}', 'a/r', '${id(2)}', 'COMPLETED', 'scan-3', repeat('a', 40), '{}',
              now(), gone FROM (VALUES ('${id(3)}', now()), ('${id(4)}', NULL)) AS v (run, gone);
       INSERT INTO analysis_runs (id, user_id, requested_name, replaces_run_id)
       VALUES ('${id(5)}', '${id(1)}', 'a/r', '${id(4)}');`,
    );
    const last = "1798329600000_analyze_again";
    while ((await readMigrationStatus(target, directory)).applied.includes(last)) {
      await runMigrations({ clientConfig: target, direction: "down", directory });
    }
    expect(
      await query(superuser, "SELECT id, status, error_code FROM analysis_runs ORDER BY id"),
    ).toEqual([
      { id: id(4), status: "COMPLETED", error_code: null },
      { id: id(5), status: "FAILED", error_code: "INTERRUPTED" },
    ]);
    await runMigrations({ clientConfig: target, direction: "up", directory });
    await expect(
      query(
        superuser,
        `INSERT INTO analysis_runs (user_id, requested_name, repository_id, status, engine_version,
                                    commit_sha, summary, completed_at)
         SELECT user_id, requested_name, repository_id, status, engine_version, commit_sha, summary,
                completed_at FROM analysis_runs WHERE id = '${id(4)}'`,
      ),
    ).rejects.toMatchObject({ code: "23505" });
  });

  it("the command reports a fresh database as not up to date until migrated", async () => {
    const target = await createTemporaryDatabase();
    const baseDatabaseConfig = roleDatabaseConfig("migrator");
    const silent = { out: () => undefined, err: () => undefined };
    const deps = {
      ...silent,
      loadConfig: () => ({ ...baseDatabaseConfig, database: String(target.database) }),
      directory: fixtures("valid"),
    };

    expect(await runMigrateCommand(["status"], deps)).toBe(0);
    expect(await runMigrateCommand(["status", "--check"], deps)).toBe(1);
    expect(await runMigrateCommand(["up"], deps)).toBe(0);
    expect(await runMigrateCommand(["status", "--check"], deps)).toBe(0);
    expect(await runMigrateCommand(["down"], deps)).toBe(0);
    expect(await runMigrateCommand(["status", "--check"], deps)).toBe(1);
  });
});
