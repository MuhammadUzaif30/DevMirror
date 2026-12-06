import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertNoComposeFileOverrides,
  assertSafeComposeArguments,
  assertSecretPatternsIgnored,
  describeMissingSecretVariable,
  validatePostgresPasswordFile,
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

    if (!process.env.DEVMIRROR_POSTGRES_PASSWORD_FILE?.trim()) {
      const dotEnvHint = describeMissingSecretVariable(projectRoot);

      if (dotEnvHint) {
        throw new Error(dotEnvHint);
      }
    }

    const secretFile = validatePostgresPasswordFile(
      projectRoot,
      process.env.DEVMIRROR_POSTGRES_PASSWORD_FILE,
    );
    const result = spawnSync("docker", ["compose", ...args], {
      cwd: projectRoot,
      env: {
        ...process.env,
        DEVMIRROR_POSTGRES_PASSWORD_FILE: secretFile,
      },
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
