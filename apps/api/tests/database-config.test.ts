import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadDatabaseConfig } from "../src/config/database.js";

describe("loadDatabaseConfig", () => {
  let workspaceRoot: string;
  let secretDirectory: string;
  let passwordFile: string;

  beforeEach(() => {
    workspaceRoot = mkdtempSync(join(tmpdir(), "devmirror-workspace-"));
    secretDirectory = mkdtempSync(join(tmpdir(), "devmirror-secret-"));
    passwordFile = join(secretDirectory, "postgres_password");
    writeFileSync(passwordFile, "phase1a2a-test-password\n", { mode: 0o600 });
  });

  afterEach(() => {
    rmSync(workspaceRoot, { recursive: true, force: true });
    rmSync(secretDirectory, { recursive: true, force: true });
  });

  function environment(
    secretPath = passwordFile,
    connectionString = "postgresql://devmirror@postgres:5432/devmirror",
  ) {
    return {
      DATABASE_URL: connectionString,
      DATABASE_PASSWORD_FILE: secretPath,
    };
  }

  it("reads the password from an absolute file outside the workspace and uses bounded pool defaults", () => {
    const config = loadDatabaseConfig(environment(), workspaceRoot);

    expect(config).toMatchObject({
      host: "postgres",
      port: 5432,
      database: "devmirror",
      user: "devmirror",
      password: "phase1a2a-test-password",
      max: 5,
      connectionTimeoutMillis: 2_000,
      idleTimeoutMillis: 30_000,
    });
  });

  it("rejects a connection URL that embeds a password", () => {
    expect(() =>
      loadDatabaseConfig(
        environment(
          passwordFile,
          "postgresql://devmirror:not-a-real-secret@postgres:5432/devmirror",
        ),
        workspaceRoot,
      ),
    ).toThrow("DATABASE_URL must not contain a password");
  });

  it("rejects secret files inside the repository workspace", () => {
    const inWorkspaceFile = join(workspaceRoot, ".env");
    writeFileSync(inWorkspaceFile, "test-only");
    expect(() => loadDatabaseConfig(environment(inWorkspaceFile), workspaceRoot)).toThrow(
      "DATABASE_PASSWORD_FILE must point outside the repository workspace",
    );
  });

  it("rejects a missing database URL", () => {
    expect(() =>
      loadDatabaseConfig({ DATABASE_PASSWORD_FILE: passwordFile }, workspaceRoot),
    ).toThrow("DATABASE_URL is required");
  });

  it("rejects a relative secret path", () => {
    expect(() => loadDatabaseConfig(environment("relative/password"), workspaceRoot)).toThrow(
      "DATABASE_PASSWORD_FILE must be an absolute path",
    );
  });
});
