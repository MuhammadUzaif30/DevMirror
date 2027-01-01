import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DatabaseConfig } from "../src/config/database.js";
import {
  buildRunnerOptions,
  computeMigrationStatus,
  isMigrationFileName,
  listMigrationNames,
  MIGRATIONS_TABLE,
  migrationCheckProblems,
  parseMigrateArgs,
  redactSecret,
  resolveMigrationsDir,
  runMigrateCommand,
  toClientConfig,
  type MigrationStatus,
} from "../src/db/migrate.js";

const PASSWORD = "unit-test-secret-value";

const config: DatabaseConfig = {
  host: "postgres",
  port: 5432,
  database: "devmirror",
  user: "devmirror",
  password: PASSWORD,
  max: 5,
  connectionTimeoutMillis: 2_000,
  idleTimeoutMillis: 30_000,
};

function upToDate(): MigrationStatus {
  return { tablePresent: true, applied: ["001_a"], pending: [], missingFiles: [] };
}

function harness(overrides: Parameters<typeof runMigrateCommand>[1] = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const run = vi.fn(async () => [] as string[]);
  const readStatus = vi.fn(async () => upToDate());

  return {
    out,
    err,
    run,
    readStatus,
    deps: {
      loadConfig: () => config,
      run,
      readStatus,
      directory: "/migrations",
      out: (message: string) => out.push(message),
      err: (message: string) => err.push(message),
      ...overrides,
    },
  };
}

describe("resolveMigrationsDir", () => {
  it("resolves next to the source module in development", () => {
    const moduleUrl = pathToFileURL("/workspace/apps/api/src/db/migrate.ts").href;

    expect(resolveMigrationsDir(moduleUrl)).toBe("/workspace/apps/api/src/db/migrations");
  });

  it("resolves next to the compiled module in the production image", () => {
    const moduleUrl = pathToFileURL("/workspace/apps/api/dist/db/migrate.js").href;

    expect(resolveMigrationsDir(moduleUrl)).toBe("/workspace/apps/api/dist/db/migrations");
  });

  it("defaults to the repository's src/db/migrations directory", () => {
    const directory = resolveMigrationsDir();

    expect(isAbsolute(directory)).toBe(true);
    expect(directory.endsWith(join("apps", "api", "src", "db", "migrations"))).toBe(true);
  });
});

describe("migration file selection", () => {
  let directory: string | undefined;

  afterEach(() => {
    if (directory) rmSync(directory, { recursive: true, force: true });
    directory = undefined;
  });

  it("accepts only non-hidden .sql files", () => {
    expect(isMigrationFileName("1700000000000_create_users.sql")).toBe(true);
    expect(isMigrationFileName(".gitkeep")).toBe(false);
    expect(isMigrationFileName(".hidden.sql")).toBe(false);
    expect(isMigrationFileName("README.md")).toBe(false);
    expect(isMigrationFileName("1700000000000_notes.sql.bak")).toBe(false);
    expect(isMigrationFileName("1700000000000_script.ts")).toBe(false);
  });

  it("lists migration names without the extension, sorted", () => {
    directory = mkdtempSync(join(tmpdir(), "devmirror-migrations-"));
    writeFileSync(join(directory, "1700000000002_second.sql"), "");
    writeFileSync(join(directory, "1700000000001_first.sql"), "");
    writeFileSync(join(directory, ".gitkeep"), "");
    writeFileSync(join(directory, "README.md"), "");
    mkdirSync(join(directory, "nested"));

    expect(listMigrationNames(directory)).toEqual(["1700000000001_first", "1700000000002_second"]);
  });

  it("finds the repository's migrations (the first is the worker probe table)", () => {
    expect(listMigrationNames(resolveMigrationsDir())).toEqual([
      "1796671288817_create_worker_probe_results",
      "1797267394150_create_auth_tables",
      "1797945971049_grant_runtime_roles",
      "1797954000000_create_analysis_tables",
      "1798023515127_create_symbols",
      "1798243200000_create_relations",
      "1798329600000_analyze_again",
      "1798372800000_create_insights",
      "1798502400000_create_ai_requests",
      "1798506000000_create_explanations",
      "1798542000000_explain_analyses",
      "1798804800000_create_text_reports",
    ]);
  });
});

describe("computeMigrationStatus", () => {
  it("reports a missing migrations table with every file pending", () => {
    expect(computeMigrationStatus(["001_a", "002_b"], undefined)).toEqual({
      tablePresent: false,
      applied: [],
      pending: ["001_a", "002_b"],
      missingFiles: [],
    });
  });

  it("separates applied, pending, and applied-without-file migrations", () => {
    expect(computeMigrationStatus(["001_a", "003_c"], ["001_a", "002_b"])).toEqual({
      tablePresent: true,
      applied: ["001_a", "002_b"],
      pending: ["003_c"],
      missingFiles: ["002_b"],
    });
  });
});

describe("migrationCheckProblems", () => {
  it("passes only when the table exists, nothing is pending, and no file is missing", () => {
    expect(migrationCheckProblems(upToDate())).toEqual([]);
    expect(
      migrationCheckProblems({ ...upToDate(), tablePresent: false, applied: [] }),
    ).toHaveLength(1);
    expect(migrationCheckProblems({ ...upToDate(), pending: ["002_b"] })).toHaveLength(1);
    expect(migrationCheckProblems({ ...upToDate(), missingFiles: ["000_x"] })).toHaveLength(1);
  });
});

describe("parseMigrateArgs", () => {
  it("accepts the supported commands", () => {
    expect(parseMigrateArgs(["up"])).toEqual({ command: "up", check: false });
    expect(parseMigrateArgs(["down"])).toEqual({ command: "down", check: false });
    expect(parseMigrateArgs(["status"])).toEqual({ command: "status", check: false });
    expect(parseMigrateArgs(["status", "--check"])).toEqual({ command: "status", check: true });
  });

  it.each([[[]], [["sideways"]], [["up", "5"]], [["down", "--all"]], [["status", "--force"]]])(
    "rejects %j",
    (args) => {
      expect(() => parseMigrateArgs(args)).toThrow();
    },
  );
});

describe("buildRunnerOptions", () => {
  it("passes a connection object, never a URL string with the password", () => {
    const options = buildRunnerOptions({
      clientConfig: toClientConfig(config),
      direction: "up",
      directory: "/migrations",
    });

    expect("databaseUrl" in options && typeof options.databaseUrl).toBe("object");
    expect(JSON.stringify(options)).not.toMatch(/postgres(ql)?:\/\//);
  });

  it("uses the approved safety defaults", () => {
    const options = buildRunnerOptions({
      clientConfig: toClientConfig(config),
      direction: "up",
      directory: "/migrations",
    });

    expect(options).toMatchObject({
      dir: "/migrations",
      direction: "up",
      count: Infinity,
      migrationsTable: MIGRATIONS_TABLE,
      checkOrder: true,
      singleTransaction: true,
      advisoryLockMode: "fail",
      verbose: false,
    });
    expect(options).not.toHaveProperty("noLock");
    expect(options).not.toHaveProperty("fake");
  });

  it("rolls back exactly one migration by default", () => {
    const options = buildRunnerOptions({
      clientConfig: toClientConfig(config),
      direction: "down",
      directory: "/migrations",
    });

    expect(options.count).toBe(1);
  });

  it("does not pass pool settings to the one-off client", () => {
    expect(toClientConfig(config)).not.toHaveProperty("max");
    expect(toClientConfig(config)).not.toHaveProperty("idleTimeoutMillis");
  });
});

describe("runMigrateCommand", () => {
  it("returns 2 and prints usage for invalid arguments without loading credentials", async () => {
    const loadConfig = vi.fn(() => config);
    const h = harness({ loadConfig });

    expect(await runMigrateCommand(["bogus"], h.deps)).toBe(2);
    expect(loadConfig).not.toHaveBeenCalled();
    expect(h.err.join("\n")).toContain("Usage:");
  });

  it("applies pending migrations and reports their names", async () => {
    const h = harness();
    h.run.mockResolvedValueOnce(["001_a", "002_b"]);

    expect(await runMigrateCommand(["up"], h.deps)).toBe(0);
    expect(h.run).toHaveBeenCalledWith(
      expect.objectContaining({ direction: "up", directory: "/migrations" }),
    );
    expect(h.out.join("\n")).toContain("Applied 2 migration(s): 001_a, 002_b.");
  });

  it("rolls back with the down direction", async () => {
    const h = harness();
    h.run.mockResolvedValueOnce(["002_b"]);

    expect(await runMigrateCommand(["down"], h.deps)).toBe(0);
    expect(h.run).toHaveBeenCalledWith(expect.objectContaining({ direction: "down" }));
    expect(h.out.join("\n")).toContain("Rolled back 1 migration(s): 002_b.");
  });

  it("status exits 0 even when migrations are pending", async () => {
    const h = harness();
    h.readStatus.mockResolvedValueOnce({ ...upToDate(), pending: ["002_b"] });

    expect(await runMigrateCommand(["status"], h.deps)).toBe(0);
    expect(h.out.join("\n")).toContain("Pending (1):");
  });

  it("status --check exits 1 when migrations are pending", async () => {
    const h = harness();
    h.readStatus.mockResolvedValueOnce({ ...upToDate(), pending: ["002_b"] });

    expect(await runMigrateCommand(["status", "--check"], h.deps)).toBe(1);
    expect(h.err.join("\n")).toContain("Migration check failed");
  });

  it("status --check exits 1 when the migrations table is missing", async () => {
    const h = harness();
    h.readStatus.mockResolvedValueOnce(computeMigrationStatus([], undefined));

    expect(await runMigrateCommand(["status", "--check"], h.deps)).toBe(1);
  });

  it("status --check exits 0 when the database is up to date", async () => {
    const h = harness();

    expect(await runMigrateCommand(["status", "--check"], h.deps)).toBe(0);
    expect(h.out.join("\n")).toContain("Migration check passed");
  });

  it("returns 1 when status cannot be retrieved", async () => {
    const h = harness();
    h.readStatus.mockRejectedValueOnce(new Error("connect ECONNREFUSED"));

    expect(await runMigrateCommand(["status"], h.deps)).toBe(1);
    expect(h.err.join("\n")).toContain("Migration status failed: connect ECONNREFUSED");
  });

  it("returns 1 when configuration cannot be loaded", async () => {
    const h = harness({
      loadConfig: () => {
        throw new Error("DATABASE_URL is required.");
      },
    });

    expect(await runMigrateCommand(["up"], h.deps)).toBe(1);
    expect(h.run).not.toHaveBeenCalled();
    expect(h.err.join("\n")).toContain("DATABASE_URL is required.");
  });

  it("never prints the password, even if an error message contains it", async () => {
    const h = harness();
    h.run.mockRejectedValueOnce(new Error(`failure mentioning ${PASSWORD} somehow`));

    expect(await runMigrateCommand(["up"], h.deps)).toBe(1);
    const output = [...h.out, ...h.err].join("\n");
    expect(output).not.toContain(PASSWORD);
    expect(output).toContain("[redacted]");
  });

  it("redactSecret leaves messages unchanged when there is no secret", () => {
    expect(redactSecret("plain message", "")).toBe("plain message");
  });
});
