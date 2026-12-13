import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  GITHUB_APP_COMPOSE_FILE,
  SECRET_FILE_VARIABLES,
  assertDistinctSecretFiles,
  assertNoComposeFileOverrides,
  assertRetiredSecretVariablesUnset,
  assertSafeComposeArguments,
  assertSecretPatternsIgnored,
  describeMissingSecretVariable,
  resolveGitHubAppKeyFile,
  validatePostgresPasswordFile,
  validateRedisApiPasswordFile,
  validateRedisOpsPasswordFile,
  validateRedisWorkerPasswordFile,
} from "./compose-preflight.mjs";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);

if (args.length === 0) {
  console.error("Usage: node scripts/dev-compose.mjs <docker-compose arguments>");
  process.exitCode = 2;
} else {
  try {
    assertSafeComposeArguments(args);
    assertNoComposeFileOverrides(process.env, projectRoot);
    assertSecretPatternsIgnored(projectRoot);

    assertRetiredSecretVariablesUnset(process.env, projectRoot);

    for (const variable of SECRET_FILE_VARIABLES) {
      if (!process.env[variable]?.trim()) {
        const dotEnvHint = describeMissingSecretVariable(projectRoot, variable);

        if (dotEnvHint) {
          throw new Error(dotEnvHint);
        }
      }
    }

    // Metadata-only checks: the secret files are never opened or printed here.
    const secretFiles = {
      DEVMIRROR_POSTGRES_PASSWORD_FILE: validatePostgresPasswordFile(
        projectRoot,
        process.env.DEVMIRROR_POSTGRES_PASSWORD_FILE,
      ),
      DEVMIRROR_REDIS_API_PASSWORD_FILE: validateRedisApiPasswordFile(
        projectRoot,
        process.env.DEVMIRROR_REDIS_API_PASSWORD_FILE,
      ),
      DEVMIRROR_REDIS_OPS_PASSWORD_FILE: validateRedisOpsPasswordFile(
        projectRoot,
        process.env.DEVMIRROR_REDIS_OPS_PASSWORD_FILE,
      ),
      DEVMIRROR_REDIS_WORKER_PASSWORD_FILE: validateRedisWorkerPasswordFile(
        projectRoot,
        process.env.DEVMIRROR_REDIS_WORKER_PASSWORD_FILE,
      ),
    };
    // Optional: the GitHub App key, only when its settings are exported. Then
    // the wrapper itself names both Compose files; otherwise Compose loads
    // compose.yaml exactly as before.
    const gitHubAppKeyFile = resolveGitHubAppKeyFile(process.env, projectRoot);
    const composeFiles = [];

    if (gitHubAppKeyFile !== undefined) {
      secretFiles.DEVMIRROR_GITHUB_APP_PRIVATE_KEY_FILE = gitHubAppKeyFile;
      composeFiles.push(
        "--file",
        join(projectRoot, "compose.yaml"),
        "--file",
        join(projectRoot, GITHUB_APP_COMPOSE_FILE),
      );
    }

    assertDistinctSecretFiles(secretFiles);

    const result = spawnSync("docker", ["compose", ...composeFiles, ...args], {
      cwd: projectRoot,
      env: { ...process.env, ...secretFiles },
      stdio: "inherit",
    });

    if (result.error) {
      console.error("Could not start Docker Compose. Check that Docker is installed and running.");
      process.exitCode = 1;
    } else {
      process.exitCode = result.status ?? 1;
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Docker Compose preflight failed.");
    process.exitCode = 1;
  }
}
