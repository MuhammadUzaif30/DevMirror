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
  assertDistinctSecretFiles,
  assertNoComposeFileOverrides,
  assertSafeComposeArguments,
  assertSecretPatternsIgnored,
  describeMissingSecretVariable,
  validatePostgresPasswordFile,
  validateRedisPasswordFile,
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

  it("keeps the exact PostgreSQL messages from before Redis was added", () => {
    const messageFor = (path: string | undefined) => {
      try {
        validatePostgresPasswordFile(workspacePath, path);
        return "accepted";
      } catch (error) {
        return (error as Error).message;
      }
    };
    const insideSecret = join(workspacePath, "postgres_password");
    writeFileSync(insideSecret, "test-only secret value");
    const hardLinked = join(externalDirectory, "hard_linked_password");
    writeFileSync(hardLinked, "test-only secret value");
    linkSync(hardLinked, join(externalDirectory, "second_name"));

    expect([
      messageFor(undefined),
      messageFor("relative/password"),
      messageFor(join(externalDirectory, "missing")),
      messageFor(externalDirectory),
      messageFor(hardLinked),
      messageFor(insideSecret),
    ]).toEqual([
      "Set DEVMIRROR_POSTGRES_PASSWORD_FILE to an existing regular file outside the project workspace. A safe location is $HOME/.config/devmirror/postgres_password.",
      "DEVMIRROR_POSTGRES_PASSWORD_FILE must be an absolute path to a regular file outside the project workspace.",
      "The PostgreSQL secret file must exist. Create it outside the project workspace, then set DEVMIRROR_POSTGRES_PASSWORD_FILE to its absolute path.",
      "The PostgreSQL secret file must be a regular file outside the project workspace.",
      "The PostgreSQL secret file must not have hard links. Create a new file outside the project workspace instead of linking an existing one.",
      "The PostgreSQL secret file must be outside the project workspace, including through symlinks. Store it in $HOME/.config/devmirror/postgres_password and set DEVMIRROR_POSTGRES_PASSWORD_FILE to that absolute path.",
    ]);
  });
});

describe("validateRedisPasswordFile", () => {
  let workspacePath: string;
  let externalDirectory: string;
  let redisSecret: string;

  beforeEach(() => {
    workspacePath = mkdtempSync(join(tmpdir(), "devmirror-project-"));
    externalDirectory = mkdtempSync(join(tmpdir(), "devmirror-external-secret-"));
    redisSecret = join(externalDirectory, "redis_password");
    writeFileSync(redisSecret, "test-only redis secret value", { mode: 0o600 });
  });

  afterEach(() => {
    rmSync(workspacePath, { recursive: true, force: true });
    rmSync(externalDirectory, { recursive: true, force: true });
  });

  it("accepts and canonicalizes an existing regular secret file outside the workspace", () => {
    expect(validateRedisPasswordFile(workspacePath, redisSecret)).toBe(realpathSync(redisSecret));
  });

  it("names the Redis variable and location in its guidance", () => {
    expect(() => validateRedisPasswordFile(workspacePath, undefined)).toThrow(
      "Set DEVMIRROR_REDIS_PASSWORD_FILE to an existing regular file outside the project workspace. A safe location is $HOME/.config/devmirror/redis_password.",
    );
    expect(() => validateRedisPasswordFile(workspacePath, "  ")).toThrow(
      "Set DEVMIRROR_REDIS_PASSWORD_FILE",
    );
  });

  it("rejects relative, missing, and non-file paths", () => {
    expect(() => validateRedisPasswordFile(workspacePath, "relative/redis_password")).toThrow(
      "DEVMIRROR_REDIS_PASSWORD_FILE must be an absolute path",
    );
    expect(() =>
      validateRedisPasswordFile(workspacePath, join(externalDirectory, "missing")),
    ).toThrow("The Redis secret file must exist");
    expect(() => validateRedisPasswordFile(workspacePath, externalDirectory)).toThrow(
      "The Redis secret file must be a regular file",
    );
  });

  it("rejects a Redis secret file inside the workspace", () => {
    const insideSecret = join(workspacePath, "redis_password");
    writeFileSync(insideSecret, "test-only redis secret value");

    expect(() => validateRedisPasswordFile(workspacePath, insideSecret)).toThrow(
      "The Redis secret file must be outside the project workspace",
    );
  });

  it("rejects symlinks into or out of the workspace", () => {
    const inWorkspaceLink = join(workspacePath, "redis_password");
    symlinkSync(redisSecret, inWorkspaceLink);
    expect(() => validateRedisPasswordFile(workspacePath, inWorkspaceLink)).toThrow(
      "outside the project workspace",
    );

    const insideTarget = join(workspacePath, "real_redis_password");
    writeFileSync(insideTarget, "test-only redis secret value");
    const externalLink = join(externalDirectory, "linked_redis_password");
    symlinkSync(insideTarget, externalLink);
    expect(() => validateRedisPasswordFile(workspacePath, externalLink)).toThrow(
      "outside the project workspace",
    );
  });

  it("rejects a Redis secret file that has a hard link", () => {
    linkSync(redisSecret, join(workspacePath, "redis_password"));

    expect(() => validateRedisPasswordFile(workspacePath, redisSecret)).toThrow(
      "The Redis secret file must not have hard links",
    );
  });

  it("never includes the secret contents in error messages", () => {
    const insideSecret = join(workspacePath, "redis_password");
    writeFileSync(insideSecret, "test-only redis secret value");

    try {
      validateRedisPasswordFile(workspacePath, insideSecret);
      expect.unreachable("expected the preflight to reject the in-workspace secret");
    } catch (error) {
      expect(String(error)).not.toContain("test-only redis secret value");
    }
  });
});

describe("assertDistinctSecretFiles", () => {
  let externalDirectory: string;
  let postgresSecret: string;
  let redisSecret: string;

  beforeEach(() => {
    externalDirectory = mkdtempSync(join(tmpdir(), "devmirror-external-secret-"));
    postgresSecret = join(externalDirectory, "postgres_password");
    redisSecret = join(externalDirectory, "redis_password");
    writeFileSync(postgresSecret, "test-only postgres value");
    writeFileSync(redisSecret, "test-only redis value");
  });

  afterEach(() => {
    rmSync(externalDirectory, { recursive: true, force: true });
  });

  it("accepts two different files", () => {
    expect(() => assertDistinctSecretFiles(postgresSecret, redisSecret)).not.toThrow();
  });

  it("accepts different files even when their contents are identical (contents are never read)", () => {
    writeFileSync(redisSecret, "test-only postgres value");

    expect(() => assertDistinctSecretFiles(postgresSecret, redisSecret)).not.toThrow();
  });

  it("rejects the same path used for both secrets", () => {
    expect(() => assertDistinctSecretFiles(postgresSecret, postgresSecret)).toThrow(
      "point to the same file",
    );
  });

  it("rejects the PostgreSQL secret reached through a symlink", () => {
    const link = join(externalDirectory, "redis_link");
    symlinkSync(postgresSecret, link);

    expect(() => assertDistinctSecretFiles(postgresSecret, link)).toThrow("point to the same file");
  });

  it("rejects a hard link to the PostgreSQL secret (same inode)", () => {
    const hardLink = join(externalDirectory, "redis_hard_link");
    linkSync(postgresSecret, hardLink);

    expect(() => assertDistinctSecretFiles(postgresSecret, hardLink)).toThrow(
      "point to the same file",
    );
  });

  it("never includes secret contents in the message", () => {
    try {
      assertDistinctSecretFiles(postgresSecret, postgresSecret);
      expect.unreachable("expected same-file detection to throw");
    } catch (error) {
      expect(String(error)).not.toContain("test-only postgres value");
    }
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
    writeFileSync(join(workspacePath, ".gitignore"), ".env\npostgres_password\nredis_password\n");

    expect(() => assertSecretPatternsIgnored(workspacePath)).toThrow(".dockerignore must exist");
  });

  it.each(["**/postgres_password", "**/.env", "**/.env.*", "redis_password", "**/redis_password"])(
    "rejects a .dockerignore that does not exclude secret files (%s missing)",
    (missingPattern) => {
      const dockerIgnore = [
        ".env",
        "**/.env",
        "**/.env.*",
        "postgres_password",
        "**/postgres_password",
        "redis_password",
        "**/redis_password",
      ]
        .filter((pattern) => pattern !== missingPattern)
        .join("\n");
      writeFileSync(join(workspacePath, ".gitignore"), ".env\npostgres_password\nredis_password\n");
      writeFileSync(join(workspacePath, ".dockerignore"), dockerIgnore + "\n");

      expect(() => assertSecretPatternsIgnored(workspacePath)).toThrow(
        `.dockerignore must contain the line "${missingPattern}"`,
      );
    },
  );

  it("rejects a .gitignore that does not ignore the Redis password file", () => {
    writeFileSync(join(workspacePath, ".gitignore"), ".env\npostgres_password\n");
    writeFileSync(join(workspacePath, ".dockerignore"), "");

    expect(() => assertSecretPatternsIgnored(workspacePath)).toThrow(
      '.gitignore must contain the line "redis_password"',
    );
  });

  it("requires the nested forms even when the root-only patterns are present", () => {
    writeFileSync(join(workspacePath, ".gitignore"), ".env\npostgres_password\nredis_password\n");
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

  it("explains the same for the Redis variable, naming it and its file", () => {
    writeFileSync(join(workspacePath, ".env"), "export DEVMIRROR_REDIS_PASSWORD_FILE=/somewhere\n");

    expect(describeMissingSecretVariable(workspacePath, "DEVMIRROR_REDIS_PASSWORD_FILE")).toBe(
      'DEVMIRROR_REDIS_PASSWORD_FILE is set in .env, but this wrapper checks only exported shell variables. Run: export DEVMIRROR_REDIS_PASSWORD_FILE="$HOME/.config/devmirror/redis_password"',
    );
    expect(describeMissingSecretVariable(workspacePath)).toBeUndefined();
  });

  it("keeps the exact PostgreSQL hint", () => {
    writeFileSync(join(workspacePath, ".env"), "DEVMIRROR_POSTGRES_PASSWORD_FILE=/somewhere\n");

    expect(describeMissingSecretVariable(workspacePath)).toBe(
      'DEVMIRROR_POSTGRES_PASSWORD_FILE is set in .env, but this wrapper checks only exported shell variables. Run: export DEVMIRROR_POSTGRES_PASSWORD_FILE="$HOME/.config/devmirror/postgres_password"',
    );
  });
});
