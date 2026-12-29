import {
  chmodSync,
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
  SECRET_FILE_VARIABLES,
  assertDistinctSecretFiles,
  assertNoComposeFileOverrides,
  assertRetiredSecretVariablesUnset,
  assertSafeComposeArguments,
  assertSecretPatternsIgnored,
  buildComposeFileArguments,
  describeMissingSecretVariable,
  resolveAiKeyFile,
  resolveSignInSecretFile,
  validatePostgresApiPasswordFile,
  validatePostgresMigratorPasswordFile,
  validatePostgresPasswordFile,
  validatePostgresWorkerPasswordFile,
  validateRedisApiPasswordFile,
  validateRedisOpsPasswordFile,
  validateRedisWorkerPasswordFile,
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

describe.each([
  {
    name: "validatePostgresMigratorPasswordFile",
    validate: validatePostgresMigratorPasswordFile,
    variable: "DEVMIRROR_POSTGRES_MIGRATOR_PASSWORD_FILE",
    label: "PostgreSQL migrator role",
    fileName: "postgres_migrator_password",
  },
  {
    name: "validatePostgresApiPasswordFile",
    validate: validatePostgresApiPasswordFile,
    variable: "DEVMIRROR_POSTGRES_API_PASSWORD_FILE",
    label: "PostgreSQL api role",
    fileName: "postgres_api_password",
  },
  {
    name: "validatePostgresWorkerPasswordFile",
    validate: validatePostgresWorkerPasswordFile,
    variable: "DEVMIRROR_POSTGRES_WORKER_PASSWORD_FILE",
    label: "PostgreSQL worker role",
    fileName: "postgres_worker_password",
  },
  {
    name: "validateRedisApiPasswordFile",
    validate: validateRedisApiPasswordFile,
    variable: "DEVMIRROR_REDIS_API_PASSWORD_FILE",
    label: "Redis api user",
    fileName: "redis_api_password",
  },
  {
    name: "validateRedisOpsPasswordFile",
    validate: validateRedisOpsPasswordFile,
    variable: "DEVMIRROR_REDIS_OPS_PASSWORD_FILE",
    label: "Redis ops user",
    fileName: "redis_ops_password",
  },
  {
    name: "validateRedisWorkerPasswordFile",
    validate: validateRedisWorkerPasswordFile,
    variable: "DEVMIRROR_REDIS_WORKER_PASSWORD_FILE",
    label: "Redis worker user",
    fileName: "redis_worker_password",
  },
])("$name", ({ validate, variable, label, fileName }) => {
  let workspacePath: string;
  let externalDirectory: string;
  let secretFile: string;

  beforeEach(() => {
    workspacePath = mkdtempSync(join(tmpdir(), "devmirror-project-"));
    externalDirectory = mkdtempSync(join(tmpdir(), "devmirror-external-secret-"));
    secretFile = join(externalDirectory, fileName);
    writeFileSync(secretFile, "test-only secret file value", { mode: 0o600 });
  });

  afterEach(() => {
    rmSync(workspacePath, { recursive: true, force: true });
    rmSync(externalDirectory, { recursive: true, force: true });
  });

  it("accepts and canonicalizes an existing regular secret file outside the workspace", () => {
    expect(validate(workspacePath, secretFile)).toBe(realpathSync(secretFile));
  });

  it("names its own variable and location in its guidance", () => {
    expect(() => validate(workspacePath, undefined)).toThrow(
      `Set ${variable} to an existing regular file outside the project workspace. A safe location is $HOME/.config/devmirror/${fileName}.`,
    );
    expect(() => validate(workspacePath, "  ")).toThrow(`Set ${variable}`);
  });

  it("rejects relative, missing, and non-file paths", () => {
    expect(() => validate(workspacePath, "relative/" + fileName)).toThrow(
      `${variable} must be an absolute path`,
    );
    expect(() => validate(workspacePath, join(externalDirectory, "missing"))).toThrow(
      `The ${label} secret file must exist`,
    );
    expect(() => validate(workspacePath, externalDirectory)).toThrow(
      `The ${label} secret file must be a regular file`,
    );
  });

  it("rejects a secret file inside the workspace", () => {
    const insideSecret = join(workspacePath, fileName);
    writeFileSync(insideSecret, "test-only secret file value");

    expect(() => validate(workspacePath, insideSecret)).toThrow(
      `The ${label} secret file must be outside the project workspace`,
    );
  });

  it("rejects symlinks into or out of the workspace", () => {
    const inWorkspaceLink = join(workspacePath, fileName);
    symlinkSync(secretFile, inWorkspaceLink);
    expect(() => validate(workspacePath, inWorkspaceLink)).toThrow("outside the project workspace");

    const insideTarget = join(workspacePath, "real_" + fileName);
    writeFileSync(insideTarget, "test-only secret file value");
    const externalLink = join(externalDirectory, "linked_" + fileName);
    symlinkSync(insideTarget, externalLink);
    expect(() => validate(workspacePath, externalLink)).toThrow("outside the project workspace");
  });

  it("rejects a secret file that has a hard link", () => {
    linkSync(secretFile, join(workspacePath, fileName));

    expect(() => validate(workspacePath, secretFile)).toThrow(
      `The ${label} secret file must not have hard links`,
    );
  });

  it("never includes the secret contents in error messages", () => {
    const insideSecret = join(workspacePath, fileName);
    writeFileSync(insideSecret, "test-only secret file value");

    try {
      validate(workspacePath, insideSecret);
      expect.unreachable("expected the preflight to reject the in-workspace secret");
    } catch (error) {
      expect(String(error)).not.toContain("test-only secret file value");
    }
  });
});

describe("SECRET_FILE_VARIABLES", () => {
  it("lists exactly the four PostgreSQL and the three Redis user secrets, without the retired variable", () => {
    expect(SECRET_FILE_VARIABLES).toEqual([
      "DEVMIRROR_POSTGRES_PASSWORD_FILE",
      "DEVMIRROR_POSTGRES_MIGRATOR_PASSWORD_FILE",
      "DEVMIRROR_POSTGRES_API_PASSWORD_FILE",
      "DEVMIRROR_POSTGRES_WORKER_PASSWORD_FILE",
      "DEVMIRROR_REDIS_API_PASSWORD_FILE",
      "DEVMIRROR_REDIS_OPS_PASSWORD_FILE",
      "DEVMIRROR_REDIS_WORKER_PASSWORD_FILE",
    ]);
  });
});

describe("assertDistinctSecretFiles", () => {
  let externalDirectory: string;
  let postgresSecret: string;
  let apiSecret: string;
  let opsSecret: string;
  let workerSecret: string;

  beforeEach(() => {
    externalDirectory = mkdtempSync(join(tmpdir(), "devmirror-external-secret-"));
    postgresSecret = join(externalDirectory, "postgres_password");
    apiSecret = join(externalDirectory, "redis_api_password");
    opsSecret = join(externalDirectory, "redis_ops_password");
    workerSecret = join(externalDirectory, "redis_worker_password");
    writeFileSync(postgresSecret, "test-only postgres value");
    for (const role of ["migrator", "api", "worker"]) {
      writeFileSync(join(externalDirectory, `postgres_${role}_password`), `test-only ${role}`);
    }
    writeFileSync(apiSecret, "test-only api value");
    writeFileSync(opsSecret, "test-only ops value");
    writeFileSync(workerSecret, "test-only worker value");
  });

  afterEach(() => {
    rmSync(externalDirectory, { recursive: true, force: true });
  });

  function secrets(overrides: Partial<Record<string, string>> = {}): Record<string, string> {
    return {
      DEVMIRROR_POSTGRES_PASSWORD_FILE: postgresSecret,
      DEVMIRROR_POSTGRES_MIGRATOR_PASSWORD_FILE: join(
        externalDirectory,
        "postgres_migrator_password",
      ),
      DEVMIRROR_POSTGRES_API_PASSWORD_FILE: join(externalDirectory, "postgres_api_password"),
      DEVMIRROR_POSTGRES_WORKER_PASSWORD_FILE: join(externalDirectory, "postgres_worker_password"),
      DEVMIRROR_REDIS_API_PASSWORD_FILE: apiSecret,
      DEVMIRROR_REDIS_OPS_PASSWORD_FILE: opsSecret,
      DEVMIRROR_REDIS_WORKER_PASSWORD_FILE: workerSecret,
      ...overrides,
    } as Record<string, string>;
  }

  it("accepts seven different files", () => {
    expect(() => assertDistinctSecretFiles(secrets())).not.toThrow();
  });

  it("accepts different files even when their contents are identical (contents are never read)", () => {
    writeFileSync(apiSecret, "test-only postgres value");
    writeFileSync(opsSecret, "test-only postgres value");
    writeFileSync(workerSecret, "test-only postgres value");

    expect(() => assertDistinctSecretFiles(secrets())).not.toThrow();
  });

  // Every pair of the seven secret files, in the order the wrapper passes them.
  const secretFileNames = {
    DEVMIRROR_POSTGRES_PASSWORD_FILE: "postgres_password",
    DEVMIRROR_POSTGRES_MIGRATOR_PASSWORD_FILE: "postgres_migrator_password",
    DEVMIRROR_POSTGRES_API_PASSWORD_FILE: "postgres_api_password",
    DEVMIRROR_POSTGRES_WORKER_PASSWORD_FILE: "postgres_worker_password",
    DEVMIRROR_REDIS_API_PASSWORD_FILE: "redis_api_password",
    DEVMIRROR_REDIS_OPS_PASSWORD_FILE: "redis_ops_password",
    DEVMIRROR_REDIS_WORKER_PASSWORD_FILE: "redis_worker_password",
  } as const;
  const secretVariables = Object.keys(secretFileNames) as (keyof typeof secretFileNames)[];
  const pairs = secretVariables.flatMap((first, index) =>
    secretVariables.slice(index + 1).map((second) => [first, second] as const),
  );

  it("covers all 21 pairs", () => {
    expect(pairs).toHaveLength(21);
  });

  it.each(pairs)("rejects the same path for %s and %s", (first, second) => {
    const paths = secrets();
    const reused = secrets({ [second]: paths[first] ?? "" });

    expect(() => assertDistinctSecretFiles(reused)).toThrow(
      `${first} and ${second} point to the same file. Each secret needs its own file. For example $HOME/.config/devmirror/${secretFileNames[second]}.`,
    );
  });

  it("rejects another secret reached through a symlink", () => {
    const link = join(externalDirectory, "ops_link");
    symlinkSync(apiSecret, link);

    expect(() =>
      assertDistinctSecretFiles(secrets({ DEVMIRROR_REDIS_OPS_PASSWORD_FILE: link })),
    ).toThrow("point to the same file");
  });

  it("rejects a hard link to another secret (same inode)", () => {
    const hardLink = join(externalDirectory, "ops_hard_link");
    linkSync(postgresSecret, hardLink);

    expect(() =>
      assertDistinctSecretFiles(secrets({ DEVMIRROR_REDIS_OPS_PASSWORD_FILE: hardLink })),
    ).toThrow("point to the same file");
  });

  it("reports a missing file by its variable only", () => {
    const missing = join(externalDirectory, "missing");

    expect(() =>
      assertDistinctSecretFiles(secrets({ DEVMIRROR_REDIS_OPS_PASSWORD_FILE: missing })),
    ).toThrow("The secret file named by DEVMIRROR_REDIS_OPS_PASSWORD_FILE must exist.");
  });

  it("never includes secret contents or paths in the message", () => {
    try {
      assertDistinctSecretFiles(secrets({ DEVMIRROR_REDIS_API_PASSWORD_FILE: postgresSecret }));
      expect.unreachable("expected same-file detection to throw");
    } catch (error) {
      expect(String(error)).not.toContain("test-only postgres value");
      expect(String(error)).not.toContain(externalDirectory);
    }
  });
});

describe("assertRetiredSecretVariablesUnset", () => {
  let workspacePath: string;

  beforeEach(() => {
    workspacePath = mkdtempSync(join(tmpdir(), "devmirror-retired-"));
  });

  afterEach(() => {
    rmSync(workspacePath, { recursive: true, force: true });
  });

  it("accepts an environment without the retired variable", () => {
    expect(() =>
      assertRetiredSecretVariablesUnset(
        { DEVMIRROR_REDIS_API_PASSWORD_FILE: "/x", DEVMIRROR_REDIS_OPS_PASSWORD_FILE: "/y" },
        workspacePath,
      ),
    ).not.toThrow();
  });

  it.each(["/home/someone/.config/devmirror/redis_password", "", "   "])(
    "refuses DEVMIRROR_REDIS_PASSWORD_FILE exported as %j, with migration guidance and without the value",
    (value) => {
      let message = "accepted";

      try {
        assertRetiredSecretVariablesUnset({ DEVMIRROR_REDIS_PASSWORD_FILE: value }, workspacePath);
      } catch (error) {
        message = (error as Error).message;
      }

      expect(message).toMatch(/^DEVMIRROR_REDIS_PASSWORD_FILE is set, but it is no longer used\./);
      expect(message).toContain("unset DEVMIRROR_REDIS_PASSWORD_FILE");
      expect(message).toContain("Migrate from the single Redis password");
      expect(message).toContain(
        "DEVMIRROR_REDIS_API_PASSWORD_FILE, DEVMIRROR_REDIS_OPS_PASSWORD_FILE and DEVMIRROR_REDIS_WORKER_PASSWORD_FILE",
      );
      if (value.trim() !== "") {
        expect(message).not.toContain(value);
      }
    },
  );

  it.each([
    "DEVMIRROR_REDIS_PASSWORD_FILE=/somewhere/redis_password\n",
    "  export DEVMIRROR_REDIS_PASSWORD_FILE = /somewhere/redis_password\n",
    "OTHER=1\nDEVMIRROR_REDIS_PASSWORD_FILE=\n",
  ])("refuses the retired variable assigned in .env (%j)", (dotEnv) => {
    writeFileSync(join(workspacePath, ".env"), dotEnv);

    let message = "accepted";
    try {
      assertRetiredSecretVariablesUnset({}, workspacePath);
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toMatch(
      /^\.env sets DEVMIRROR_REDIS_PASSWORD_FILE, but it is no longer used\./,
    );
    expect(message).not.toContain("/somewhere");
  });

  it("ignores comments and similar names in .env", () => {
    writeFileSync(
      join(workspacePath, ".env"),
      "# DEVMIRROR_REDIS_PASSWORD_FILE=/old\nDEVMIRROR_REDIS_API_PASSWORD_FILE=/x\n",
    );

    expect(() => assertRetiredSecretVariablesUnset({}, workspacePath)).not.toThrow();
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
    writeFileSync(
      join(workspacePath, ".gitignore"),
      ".env\npostgres_password\npostgres_migrator_password\npostgres_api_password\npostgres_worker_password\nredis_password\nredis_api_password\nredis_ops_password\nredis_worker_password\ngoogle_oauth_client_secret\ngithub_app_client_secret\nai_provider_key\n*.pem\n",
    );

    expect(() => assertSecretPatternsIgnored(workspacePath)).toThrow(".dockerignore must exist");
  });

  it.each([
    "**/postgres_password",
    "postgres_migrator_password",
    "**/postgres_migrator_password",
    "postgres_api_password",
    "**/postgres_api_password",
    "postgres_worker_password",
    "**/postgres_worker_password",
    "**/.env",
    "**/.env.*",
    "redis_password",
    "**/redis_password",
    "redis_api_password",
    "**/redis_api_password",
    "redis_ops_password",
    "**/redis_ops_password",
    "redis_worker_password",
    "**/redis_worker_password",
    "google_oauth_client_secret",
    "**/google_oauth_client_secret",
    "github_app_client_secret",
    "**/github_app_client_secret",
    "ai_provider_key",
    "**/ai_provider_key",
    "*.pem",
    "**/*.pem",
  ])(
    "rejects a .dockerignore that does not exclude secret files (%s missing)",
    (missingPattern) => {
      const dockerIgnore = [
        ".env",
        "**/.env",
        "**/.env.*",
        "postgres_password",
        "**/postgres_password",
        "postgres_migrator_password",
        "**/postgres_migrator_password",
        "postgres_api_password",
        "**/postgres_api_password",
        "postgres_worker_password",
        "**/postgres_worker_password",
        "redis_password",
        "**/redis_password",
        "redis_api_password",
        "**/redis_api_password",
        "redis_ops_password",
        "**/redis_ops_password",
        "redis_worker_password",
        "**/redis_worker_password",
        "google_oauth_client_secret",
        "**/google_oauth_client_secret",
        "github_app_client_secret",
        "**/github_app_client_secret",
        "ai_provider_key",
        "**/ai_provider_key",
        "*.pem",
        "**/*.pem",
      ]
        .filter((pattern) => pattern !== missingPattern)
        .join("\n");
      writeFileSync(
        join(workspacePath, ".gitignore"),
        ".env\npostgres_password\npostgres_migrator_password\npostgres_api_password\npostgres_worker_password\nredis_password\nredis_api_password\nredis_ops_password\nredis_worker_password\ngoogle_oauth_client_secret\ngithub_app_client_secret\nai_provider_key\n*.pem\n",
      );
      writeFileSync(join(workspacePath, ".dockerignore"), dockerIgnore + "\n");

      expect(() => assertSecretPatternsIgnored(workspacePath)).toThrow(
        `.dockerignore must contain the line "${missingPattern}"`,
      );
    },
  );

  it.each([
    "postgres_migrator_password",
    "postgres_api_password",
    "postgres_worker_password",
    "redis_password",
    "redis_api_password",
    "redis_ops_password",
    "redis_worker_password",
    "google_oauth_client_secret",
    "github_app_client_secret",
    "ai_provider_key",
    "*.pem",
  ])("rejects a .gitignore that does not ignore %s", (missingPattern) => {
    const gitIgnore = [
      ".env",
      "postgres_password",
      "postgres_migrator_password",
      "postgres_api_password",
      "postgres_worker_password",
      "redis_password",
      "redis_api_password",
      "redis_ops_password",
      "redis_worker_password",
      "google_oauth_client_secret",
      "github_app_client_secret",
      "ai_provider_key",
      "*.pem",
    ]
      .filter((pattern) => pattern !== missingPattern)
      .join("\n");
    writeFileSync(join(workspacePath, ".gitignore"), gitIgnore + "\n");
    writeFileSync(join(workspacePath, ".dockerignore"), "");

    expect(() => assertSecretPatternsIgnored(workspacePath)).toThrow(
      `.gitignore must contain the line "${missingPattern}"`,
    );
  });

  it("requires the nested forms even when the root-only patterns are present", () => {
    writeFileSync(
      join(workspacePath, ".gitignore"),
      ".env\npostgres_password\npostgres_migrator_password\npostgres_api_password\npostgres_worker_password\nredis_password\nredis_api_password\nredis_ops_password\nredis_worker_password\ngoogle_oauth_client_secret\ngithub_app_client_secret\nai_provider_key\n*.pem\n",
    );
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

describe("buildComposeFileArguments", () => {
  let workspacePath: string;

  beforeEach(() => {
    workspacePath = mkdtempSync(join(tmpdir(), "devmirror-compose-files-"));
    writeFileSync(join(workspacePath, "compose.yaml"), "services: {}\n");
    writeFileSync(join(workspacePath, "compose.github.yaml"), "services: {}\n");
  });

  afterEach(() => {
    rmSync(workspacePath, { recursive: true, force: true });
  });

  it("names no file when GitHub is not configured, with or without an override", () => {
    expect(buildComposeFileArguments(workspacePath, false)).toEqual([]);

    writeFileSync(join(workspacePath, "compose.override.yaml"), "services: {}\n");
    writeFileSync(join(workspacePath, "compose.override.yml"), "services: {}\n");

    expect(buildComposeFileArguments(workspacePath, false)).toEqual([]);
  });

  it("names compose.yaml, compose.override.yaml and compose.github.yaml, in that order", () => {
    writeFileSync(join(workspacePath, "compose.override.yaml"), "services: {}\n");

    expect(buildComposeFileArguments(workspacePath, true)).toEqual([
      "--file",
      join(workspacePath, "compose.yaml"),
      "--file",
      join(workspacePath, "compose.override.yaml"),
      "--file",
      join(workspacePath, "compose.github.yaml"),
    ]);
  });

  it("leaves the override out when it does not exist", () => {
    expect(buildComposeFileArguments(workspacePath, true)).toEqual([
      "--file",
      join(workspacePath, "compose.yaml"),
      "--file",
      join(workspacePath, "compose.github.yaml"),
    ]);
  });

  it("refuses compose.override.yml when GitHub is configured", () => {
    writeFileSync(join(workspacePath, "compose.override.yml"), "services: {}\n");

    expect(() => buildComposeFileArguments(workspacePath, true)).toThrow(
      "compose.override.yml is not supported with the GitHub App settings exported: rename it to compose.override.yaml, so the wrapper can load it before compose.github.yaml.",
    );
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

  it.each([
    ["DEVMIRROR_POSTGRES_MIGRATOR_PASSWORD_FILE", "postgres_migrator_password"],
    ["DEVMIRROR_POSTGRES_API_PASSWORD_FILE", "postgres_api_password"],
    ["DEVMIRROR_POSTGRES_WORKER_PASSWORD_FILE", "postgres_worker_password"],
    ["DEVMIRROR_REDIS_API_PASSWORD_FILE", "redis_api_password"],
    ["DEVMIRROR_REDIS_OPS_PASSWORD_FILE", "redis_ops_password"],
    ["DEVMIRROR_REDIS_WORKER_PASSWORD_FILE", "redis_worker_password"],
  ] as const)("explains the same for %s, naming it and its file", (variable, fileName) => {
    writeFileSync(join(workspacePath, ".env"), `export ${variable}=/somewhere\n`);

    expect(describeMissingSecretVariable(workspacePath, variable)).toBe(
      `${variable} is set in .env, but this wrapper checks only exported shell variables. Run: export ${variable}="$HOME/.config/devmirror/${fileName}"`,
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

describe("resolveSignInSecretFile (Phase 1c PR2)", () => {
  let workspacePath: string;
  let externalDirectory: string;
  const GOOGLE_ID = "123456789012-fakeclientidfortests.apps.googleusercontent.com";
  const GITHUB_ID = "Iv23liFakeClientId0000";

  beforeEach(() => {
    workspacePath = mkdtempSync(join(tmpdir(), "devmirror-project-"));
    externalDirectory = mkdtempSync(join(tmpdir(), "devmirror-external-oauth-"));
  });

  afterEach(() => {
    rmSync(workspacePath, { recursive: true, force: true });
    rmSync(externalDirectory, { recursive: true, force: true });
  });

  function secret(
    name = "client_secret",
    mode = 0o600,
    contents = "fake-client-secret-0123456789",
  ) {
    const path = join(externalDirectory, name);
    writeFileSync(path, contents);
    chmodSync(path, mode);
    return path;
  }

  it("is not configured when neither setting is exported (stack unchanged)", () => {
    expect(resolveSignInSecretFile({}, workspacePath, "google")).toBeUndefined();
    expect(
      resolveSignInSecretFile(
        { GITHUB_APP_CLIENT_ID: " ", DEVMIRROR_GITHUB_APP_CLIENT_SECRET_FILE: "" },
        workspacePath,
        "github",
      ),
    ).toBeUndefined();
  });

  it("returns the canonical path for a mode-600 file outside the workspace", () => {
    const path = secret();

    expect(
      resolveSignInSecretFile(
        { GOOGLE_OAUTH_CLIENT_ID: GOOGLE_ID, DEVMIRROR_GOOGLE_OAUTH_CLIENT_SECRET_FILE: path },
        workspacePath,
        "google",
      ),
    ).toBe(realpathSync(path));
    expect(
      resolveSignInSecretFile(
        { GITHUB_APP_CLIENT_ID: GITHUB_ID, DEVMIRROR_GITHUB_APP_CLIENT_SECRET_FILE: path },
        workspacePath,
        "github",
      ),
    ).toBe(realpathSync(path));
  });

  it("refuses one setting without the other", () => {
    expect(() =>
      resolveSignInSecretFile({ GOOGLE_OAUTH_CLIENT_ID: GOOGLE_ID }, workspacePath, "google"),
    ).toThrow("(missing: DEVMIRROR_GOOGLE_OAUTH_CLIENT_SECRET_FILE)");
    expect(() =>
      resolveSignInSecretFile(
        { DEVMIRROR_GITHUB_APP_CLIENT_SECRET_FILE: secret() },
        workspacePath,
        "github",
      ),
    ).toThrow("(missing: GITHUB_APP_CLIENT_ID)");
  });

  it("refuses a client ID of the wrong form", () => {
    expect(() =>
      resolveSignInSecretFile(
        {
          GITHUB_APP_CLIENT_ID: "not-a-client-id",
          DEVMIRROR_GITHUB_APP_CLIENT_SECRET_FILE: secret(),
        },
        workspacePath,
        "github",
      ),
    ).toThrow("GITHUB_APP_CLIENT_ID does not have the form of a GitHub client ID.");
  });

  it.each([0o644, 0o640, 0o400, 0o700])("refuses mode %o (only 600 is accepted)", (mode) => {
    expect(() =>
      resolveSignInSecretFile(
        {
          GOOGLE_OAUTH_CLIENT_ID: GOOGLE_ID,
          DEVMIRROR_GOOGLE_OAUTH_CLIENT_SECRET_FILE: secret("s", mode),
        },
        workspacePath,
        "google",
      ),
    ).toThrow("must have mode 600");
  });

  it("refuses a file inside the workspace, a symlink into it, a directory, a hard link, empty and oversized files", () => {
    const inside = join(workspacePath, "google_oauth_client_secret");
    writeFileSync(inside, "fake-client-secret-0123456789");
    chmodSync(inside, 0o600);
    const link = join(externalDirectory, "link");
    symlinkSync(inside, link);
    const hardLinked = secret("hard");
    linkSync(hardLinked, join(externalDirectory, "hard-2"));
    const env = (path: string) => ({
      GOOGLE_OAUTH_CLIENT_ID: GOOGLE_ID,
      DEVMIRROR_GOOGLE_OAUTH_CLIENT_SECRET_FILE: path,
    });

    for (const path of [inside, link, externalDirectory, hardLinked, "relative/path"]) {
      expect(() => resolveSignInSecretFile(env(path), workspacePath, "google")).toThrow();
    }

    expect(() =>
      resolveSignInSecretFile(env(secret("empty", 0o600, "")), workspacePath, "google"),
    ).toThrow("must be non-empty and at most 1024 bytes");
    expect(() =>
      resolveSignInSecretFile(env(secret("big", 0o600, "x".repeat(1025))), workspacePath, "google"),
    ).toThrow("must be non-empty and at most 1024 bytes");
  });

  it("never names the path or the contents in an error", () => {
    const path = secret("s", 0o644, "fake-client-secret-0123456789");
    let message = "";

    try {
      resolveSignInSecretFile(
        { GOOGLE_OAUTH_CLIENT_ID: GOOGLE_ID, DEVMIRROR_GOOGLE_OAUTH_CLIENT_SECRET_FILE: path },
        workspacePath,
        "google",
      );
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).not.toBe("");
    expect(message).not.toContain(path);
    expect(message).not.toContain("fake-client-secret");
  });

  it("adds the overlays after compose.yaml, the override and compose.github.yaml", () => {
    writeFileSync(join(workspacePath, "compose.yaml"), "services: {}\n");

    expect(buildComposeFileArguments(workspacePath, false, ["compose.auth-google.yaml"])).toEqual([
      "--file",
      join(workspacePath, "compose.yaml"),
      "--file",
      join(workspacePath, "compose.auth-google.yaml"),
    ]);

    writeFileSync(join(workspacePath, "compose.override.yaml"), "services: {}\n");
    expect(
      buildComposeFileArguments(workspacePath, true, [
        "compose.auth-google.yaml",
        "compose.auth-github.yaml",
      ]),
    ).toEqual(
      [
        "compose.yaml",
        "compose.override.yaml",
        "compose.github.yaml",
        "compose.auth-google.yaml",
        "compose.auth-github.yaml",
      ].flatMap((file) => ["--file", join(workspacePath, file)]),
    );
  });

  it("each overlay mounts its secret into the api service only, from the exported path", () => {
    for (const [file, secretName, variable] of [
      [
        "compose.auth-google.yaml",
        "google_oauth_client_secret",
        "DEVMIRROR_GOOGLE_OAUTH_CLIENT_SECRET_FILE",
      ],
      [
        "compose.auth-github.yaml",
        "github_app_client_secret",
        "DEVMIRROR_GITHUB_APP_CLIENT_SECRET_FILE",
      ],
    ] as const) {
      const text = readFileSync(join(repositoryRoot, file), "utf8");
      const services = text.slice(text.indexOf("services:"), text.indexOf("\nsecrets:"));

      expect(services.match(/^ {2}[a-z]+:$/gm)).toEqual(["  api:"]);
      expect(services).toContain(`      - ${secretName}`);
      expect(text).toContain(`  ${secretName}:\n    file: "\${${variable}:?`);
    }
  });
});

describe("resolveAiKeyFile", () => {
  let workspacePath: string;
  let externalDirectory: string;

  beforeEach(() => {
    workspacePath = mkdtempSync(join(tmpdir(), "devmirror-project-"));
    externalDirectory = mkdtempSync(join(tmpdir(), "devmirror-external-ai-"));
  });

  afterEach(() => {
    rmSync(workspacePath, { recursive: true, force: true });
    rmSync(externalDirectory, { recursive: true, force: true });
  });

  const variable = "DEVMIRROR_AI_PROVIDER_KEY_FILE";

  function keyFile(folder = externalDirectory, mode = 0o600, contents = "fake-key-for-the-tests") {
    const path = join(folder, "ai_provider_key");
    writeFileSync(path, contents);
    chmodSync(path, mode);
    return path;
  }

  it("is off without a key (the stack is unchanged)", () => {
    expect(resolveAiKeyFile({}, workspacePath)).toBeUndefined();
    expect(resolveAiKeyFile({ [variable]: " " }, workspacePath)).toBeUndefined();
  });

  it("keeps an exported key out of the containers when AI is turned off", () => {
    const environment = { [variable]: keyFile(), DEVMIRROR_AI: "off" };
    expect(resolveAiKeyFile(environment, workspacePath)).toBeUndefined();
  });

  it("returns the real path of a good key file", () => {
    const path = keyFile();
    expect(resolveAiKeyFile({ [variable]: path }, workspacePath)).toBe(realpathSync(path));
    expect(resolveAiKeyFile({ [variable]: path, DEVMIRROR_AI: "on" }, workspacePath)).toBe(
      realpathSync(path),
    );
  });

  it("refuses AI without a key, and any other word for the switch", () => {
    expect(() => resolveAiKeyFile({ DEVMIRROR_AI: "on" }, workspacePath)).toThrow(
      "there is no key: export DEVMIRROR_AI_PROVIDER_KEY_FILE",
    );
    expect(() => resolveAiKeyFile({ DEVMIRROR_AI: "false" }, workspacePath)).toThrow(
      'DEVMIRROR_AI must be "on" or "off".',
    );
  });

  it("refuses a key in the workspace, also through a symlink, and one that others can read", () => {
    const inside = keyFile(workspacePath);
    const link = join(externalDirectory, "link");
    symlinkSync(inside, link);

    for (const path of [inside, link]) {
      expect(() => resolveAiKeyFile({ [variable]: path }, workspacePath)).toThrow(
        "must be outside the project workspace",
      );
    }

    expect(() =>
      resolveAiKeyFile({ [variable]: keyFile(externalDirectory, 0o644) }, workspacePath),
    ).toThrow("must have mode 600");
    expect(() =>
      resolveAiKeyFile({ [variable]: keyFile(externalDirectory, 0o600, "") }, workspacePath),
    ).toThrow("must be non-empty");
  });

  it("compose.ai.yaml mounts the key into the worker only", () => {
    const text = readFileSync(join(repositoryRoot, "compose.ai.yaml"), "utf8");
    const services = text.slice(text.indexOf("services:"), text.indexOf("\nsecrets:"));

    expect(services.match(/^ {2}[a-z]+:$/gm)).toEqual(["  worker:"]);
    expect(services).toContain("      - ai_provider_key");
    // The wrapper does not read .env, Compose does: "off" in there reaches the worker.
    expect(services).toContain(`      DEVMIRROR_AI: "\${DEVMIRROR_AI:-}"`);
    expect(text).toContain(`  ai_provider_key:\n    file: "\${${variable}:?`);
  });
});
