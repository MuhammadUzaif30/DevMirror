import {
  linkSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  assertNoComposeFileOverrides,
  assertSafeComposeArguments,
  assertSecretPatternsIgnored,
  describeMissingSecretVariable,
  validatePostgresPasswordFile,
} from "../../../scripts/compose-preflight.mjs";

const repositoryRoot = fileURLToPath(new URL("../../..", import.meta.url));

describe("validatePostgresPasswordFile", () => {
  let workspacePath: string;
  let externalDirectory: string;
  let externalSecret: string;

  beforeEach(() => {
    workspacePath = mkdtempSync(join(tmpdir(), "devmirror-project-"));
    externalDirectory = mkdtempSync(join(tmpdir(), "devmirror-external-secret-"));
    externalSecret = join(externalDirectory, "postgres_password");
    writeFileSync(externalSecret, "test-only secret value", { mode: 0o600 });
  });

  afterEach(() => {
    rmSync(workspacePath, { recursive: true, force: true });
    rmSync(externalDirectory, { recursive: true, force: true });
  });

  it("accepts and canonicalizes an existing regular secret file outside the workspace", () => {
    expect(validatePostgresPasswordFile(workspacePath, externalSecret)).toBe(
      realpathSync(externalSecret),
    );
  });

  it("rejects a secret file inside the workspace", () => {
    const insideSecret = join(workspacePath, "postgres_password");
    writeFileSync(insideSecret, "test-only secret value");

    expect(() => validatePostgresPasswordFile(workspacePath, insideSecret)).toThrow(
      "outside the project workspace",
    );
  });

  it("rejects an in-workspace symlink even if its target is outside", () => {
    const link = join(workspacePath, "postgres_password");
    symlinkSync(externalSecret, link);

    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(() => validatePostgresPasswordFile(workspacePath, link)).toThrow(
      "outside the project workspace",
    );
  });

  it("rejects an external symlink whose target is inside the workspace", () => {
    const insideSecret = join(workspacePath, "postgres_password");
    const link = join(externalDirectory, "linked_password");
    writeFileSync(insideSecret, "test-only secret value");
    symlinkSync(insideSecret, link);

    expect(() => validatePostgresPasswordFile(workspacePath, link)).toThrow(
      "outside the project workspace",
    );
  });

  it("rejects a secret file that has a hard link inside the workspace", () => {
    linkSync(externalSecret, join(workspacePath, "postgres_password"));

    expect(() => validatePostgresPasswordFile(workspacePath, externalSecret)).toThrow(
      "must not have hard links",
    );
  });

  it("never includes the secret contents in error messages", () => {
    const insideSecret = join(workspacePath, "postgres_password");
    writeFileSync(insideSecret, "test-only secret value");

    try {
      validatePostgresPasswordFile(workspacePath, insideSecret);
      expect.unreachable("expected the preflight to reject the in-workspace secret");
    } catch (error) {
      expect(String(error)).not.toContain("test-only secret value");
    }
  });

  it("rejects missing, relative, and non-file paths with safe guidance", () => {
    expect(() => validatePostgresPasswordFile(workspacePath, undefined)).toThrow(
      "Set DEVMIRROR_POSTGRES_PASSWORD_FILE",
    );
    expect(() => validatePostgresPasswordFile(workspacePath, "relative/password")).toThrow(
      "absolute path",
    );
    expect(() =>
      validatePostgresPasswordFile(workspacePath, join(externalDirectory, "missing")),
    ).toThrow("must exist");
    expect(() => validatePostgresPasswordFile(workspacePath, externalDirectory)).toThrow(
      "regular file",
    );
  });
});

describe("assertSecretPatternsIgnored", () => {
  let workspacePath: string;

  beforeEach(() => {
    workspacePath = mkdtempSync(join(tmpdir(), "devmirror-ignore-"));
  });

  afterEach(() => {
    rmSync(workspacePath, { recursive: true, force: true });
  });

  it("accepts the repository's real .gitignore and .dockerignore", () => {
    expect(() => assertSecretPatternsIgnored(repositoryRoot)).not.toThrow();
  });

  it("rejects a workspace whose .gitignore does not ignore the password file", () => {
    writeFileSync(join(workspacePath, ".gitignore"), ".env\n");
    writeFileSync(join(workspacePath, ".dockerignore"), ".env\npostgres_password\n");

    expect(() => assertSecretPatternsIgnored(workspacePath)).toThrow(
      '.gitignore must contain the line "postgres_password"',
    );
  });

  it("rejects a workspace without a .dockerignore", () => {
    writeFileSync(join(workspacePath, ".gitignore"), ".env\npostgres_password\n");

    expect(() => assertSecretPatternsIgnored(workspacePath)).toThrow(".dockerignore must exist");
  });

  it.each(["**/postgres_password", "**/.env", "**/.env.*"])(
    "rejects a .dockerignore that does not exclude nested secret files (%s missing)",
    (missingPattern) => {
      const dockerIgnore = [
        ".env",
        "**/.env",
        "**/.env.*",
        "postgres_password",
        "**/postgres_password",
      ]
        .filter((pattern) => pattern !== missingPattern)
        .join("\n");
      writeFileSync(join(workspacePath, ".gitignore"), ".env\npostgres_password\n");
      writeFileSync(join(workspacePath, ".dockerignore"), dockerIgnore + "\n");

      expect(() => assertSecretPatternsIgnored(workspacePath)).toThrow(
        `.dockerignore must contain the line "${missingPattern}"`,
      );
    },
  );

  it("requires the nested forms even when the root-only patterns are present", () => {
    writeFileSync(join(workspacePath, ".gitignore"), ".env\npostgres_password\n");
    writeFileSync(join(workspacePath, ".dockerignore"), ".env\n.env.*\npostgres_password\n");

    expect(() => assertSecretPatternsIgnored(workspacePath)).toThrow(".dockerignore must contain");
  });

  it("keeps the .env.example exception after the nested .env rules in the real .dockerignore", () => {
    const lines = readFileSync(join(repositoryRoot, ".dockerignore"), "utf8")
      .split(/\r?\n/)
      .map((line) => line.trim());

    expect(lines).toContain("!**/.env.example");
    expect(lines.lastIndexOf("!**/.env.example")).toBeGreaterThan(lines.lastIndexOf("**/.env.*"));
  });
});

describe("assertNoComposeFileOverrides", () => {
  let workspacePath: string;

  beforeEach(() => {
    workspacePath = mkdtempSync(join(tmpdir(), "devmirror-compose-vars-"));
  });

  afterEach(() => {
    rmSync(workspacePath, { recursive: true, force: true });
  });

  it.each(["COMPOSE_FILE", "COMPOSE_ENV_FILES"])(
    "rejects %s set in the process environment",
    (name) => {
      expect(() => assertNoComposeFileOverrides({ [name]: "other.yaml" }, workspacePath)).toThrow(
        `The environment variable ${name} is not allowed with this wrapper`,
      );
    },
  );

  it.each([
    ["COMPOSE_FILE", "COMPOSE_FILE=other.yaml"],
    ["COMPOSE_ENV_FILES", "COMPOSE_ENV_FILES=other.env"],
    ["COMPOSE_FILE", 'export COMPOSE_FILE="other.yaml"'],
    ["COMPOSE_ENV_FILES", "  COMPOSE_ENV_FILES = 'a.env,b.env'"],
  ])("rejects %s assigned in .env (%s)", (name, line) => {
    writeFileSync(join(workspacePath, ".env"), "NODE_ENV=development\n" + line + "\n");

    expect(() => assertNoComposeFileOverrides({}, workspacePath)).toThrow(`.env sets ${name}`);
  });

  it("allows an environment and .env without those variables", () => {
    writeFileSync(
      join(workspacePath, ".env"),
      "# COMPOSE_FILE=commented-out.yaml\nNODE_ENV=development\nMY_COMPOSE_FILE=unrelated\n",
    );

    expect(() =>
      assertNoComposeFileOverrides(
        { NODE_ENV: "development", COMPOSE_PROJECT_NAME: "devmirror-ci" },
        workspacePath,
      ),
    ).not.toThrow();
  });

  it("treats empty values as unset", () => {
    writeFileSync(join(workspacePath, ".env"), 'COMPOSE_FILE=\nCOMPOSE_ENV_FILES=""\n');

    expect(() =>
      assertNoComposeFileOverrides({ COMPOSE_FILE: "", COMPOSE_ENV_FILES: "  " }, workspacePath),
    ).not.toThrow();
  });

  it("allows a workspace without a .env file", () => {
    expect(() => assertNoComposeFileOverrides({}, workspacePath)).not.toThrow();
  });
});

describe("assertSafeComposeArguments", () => {
  it.each([
    [["-f", "other.yaml", "up"]],
    [["-fother.yaml", "up"]],
    [["--file", "other.yaml", "up"]],
    [["--file=other.yaml", "up"]],
    [["--env-file", "other.env", "up"]],
    [["--project-directory=/tmp", "up"]],
    [["--project-name", "devmirror-ci", "--env-file", "x", "up"]],
  ])("rejects global options that change what Compose reads: %j", (args) => {
    expect(() => assertSafeComposeArguments(args)).toThrow("is not allowed with this wrapper");
  });

  it.each([
    [["up", "--build"]],
    [["logs", "-f"]],
    [["--project-name", "devmirror-ci", "down", "--volumes"]],
    [["-p", "devmirror-ci", "up", "--detach"]],
    [["config", "--quiet"]],
  ])("allows ordinary commands and subcommand options: %j", (args) => {
    expect(() => assertSafeComposeArguments(args)).not.toThrow();
  });
});

describe("describeMissingSecretVariable", () => {
  let workspacePath: string;

  beforeEach(() => {
    workspacePath = mkdtempSync(join(tmpdir(), "devmirror-dotenv-"));
  });

  afterEach(() => {
    rmSync(workspacePath, { recursive: true, force: true });
  });

  it("explains that a value set only in .env must be exported", () => {
    writeFileSync(join(workspacePath, ".env"), "DEVMIRROR_POSTGRES_PASSWORD_FILE=/somewhere\n");

    expect(describeMissingSecretVariable(workspacePath)).toContain("export");
  });

  it("returns nothing when there is no .env file", () => {
    expect(describeMissingSecretVariable(workspacePath)).toBeUndefined();
  });
});
