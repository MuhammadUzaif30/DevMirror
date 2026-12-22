import type { KeyObject } from "node:crypto";
import { readExternalRsaPrivateKey, repositoryRoot } from "./secret-file.js";

/**
 * The GitHub App settings. All three are set together or not at all:
 * - GITHUB_APP_ID and GITHUB_APP_INSTALLATION_ID: plain numeric settings
 *   (identifiers, not secrets);
 * - GITHUB_APP_PRIVATE_KEY_FILE: an external secret file (in Compose,
 *   /run/secrets/github_app_private_key, mounted into the worker service only by
 *   compose.github.yaml).
 */
export const GITHUB_APP_SETTINGS = [
  "GITHUB_APP_ID",
  "GITHUB_APP_INSTALLATION_ID",
  "GITHUB_APP_PRIVATE_KEY_FILE",
] as const;

export type GitHubAppConfig =
  | { configured: false }
  | {
      configured: true;
      appId: number;
      installationId: number;
      privateKey: KeyObject;
    };

// A positive integer without a sign, spaces or leading zeros, small enough to
// be exact in a JavaScript number.
const NUMERIC_ID = /^[1-9][0-9]{0,14}$/;

function parseId(name: string, value: string): number {
  if (!NUMERIC_ID.test(value)) {
    throw new Error(`${name} must be a positive whole number (digits only).`);
  }

  return Number(value);
}

/**
 * Reads the GitHub App configuration. None of the three settings set (or all
 * empty): not configured, and GitHub features stay disabled. Some but not all
 * set: refused, naming the missing ones. Throws with messages that never
 * contain the key file's path or contents.
 */
export function loadGitHubAppConfig(
  environment: NodeJS.ProcessEnv = process.env,
  workspaceRoot = repositoryRoot,
): GitHubAppConfig {
  const values = GITHUB_APP_SETTINGS.map((name) => environment[name]?.trim() ?? "");
  const missing = GITHUB_APP_SETTINGS.filter((_name, index) => values[index] === "");

  if (missing.length === GITHUB_APP_SETTINGS.length) {
    return { configured: false };
  }

  if (missing.length > 0) {
    throw new Error(
      `The GitHub App configuration is incomplete: set ${GITHUB_APP_SETTINGS.join(", ")} together (missing: ${missing.join(", ")}).`,
    );
  }

  const [appIdValue, installationIdValue] = values as [string, string, string];

  return {
    configured: true,
    appId: parseId("GITHUB_APP_ID", appIdValue),
    installationId: parseId("GITHUB_APP_INSTALLATION_ID", installationIdValue),
    privateKey: readExternalRsaPrivateKey(
      "GITHUB_APP_PRIVATE_KEY_FILE",
      environment.GITHUB_APP_PRIVATE_KEY_FILE,
      workspaceRoot,
    ),
  };
}

/** The worker's one startup line about GitHub; never contains the key. */
export function describeGitHubAppConfig(config: GitHubAppConfig): string {
  return config.configured
    ? `DevMirror worker: GitHub App configured (app ID ${config.appId}, installation ID ${config.installationId}).`
    : "DevMirror worker: GitHub App not configured; analyses will fail with GITHUB_NOT_CONFIGURED.";
}
