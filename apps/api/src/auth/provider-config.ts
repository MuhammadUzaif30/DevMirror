import { readExternalSecretFile, repositoryRoot } from "../config/secret-file.js";

/**
 * Sign-in provider settings (ADR 0002). Each provider is all-or-nothing, like
 * loadGitHubAppConfig: both settings unset means not configured (its routes
 * answer 503 and the API still starts); one without the other is refused at
 * startup. The client ID is a plain setting; the client secret is read from
 * an external file (in Compose, /run/secrets/..., mounted into the api
 * service only by compose.auth-google.yaml or compose.auth-github.yaml).
 * Messages name settings and rules only, never a value or a path.
 */

export const GOOGLE_SETTINGS = [
  "GOOGLE_OAUTH_CLIENT_ID",
  "GOOGLE_OAUTH_CLIENT_SECRET_FILE",
] as const;
export const GITHUB_SIGN_IN_SETTINGS = [
  "GITHUB_APP_CLIENT_ID",
  "GITHUB_APP_CLIENT_SECRET_FILE",
] as const;

export interface ProviderCredentials {
  clientId: string;
  clientSecret: string;
}

export type ProviderConfig = { configured: false } | ({ configured: true } & ProviderCredentials);

// Google web client IDs: <digits>-<lowercase letters and digits>.apps.googleusercontent.com
const GOOGLE_CLIENT_ID = /^[0-9]{1,30}-[a-z0-9]{1,64}\.apps\.googleusercontent\.com$/;
// GitHub App client IDs ("Iv1.<hex>" or "Iv23<letters and digits>"): letters,
// digits and dots only, so the ID is safe in a URL path segment.
const GITHUB_CLIENT_ID = /^Iv[A-Za-z0-9.]{8,60}$/;
// Client secrets: printable ASCII without spaces, of a plausible length.
const CLIENT_SECRET = /^[\x21-\x7e]{16,256}$/;

function loadProvider(
  names: readonly [string, string],
  label: string,
  clientIdForm: RegExp,
  environment: NodeJS.ProcessEnv,
  workspaceRoot: string,
): ProviderConfig {
  const [idName, secretName] = names;
  const clientId = environment[idName]?.trim() ?? "";
  const secretPath = environment[secretName]?.trim() ?? "";

  if (clientId === "" && secretPath === "") {
    return { configured: false };
  }

  if (clientId === "" || secretPath === "") {
    throw new Error(
      `The ${label} sign-in configuration is incomplete: set ${idName} and ${secretName} together (missing: ${clientId === "" ? idName : secretName}).`,
    );
  }

  if (!clientIdForm.test(clientId)) {
    throw new Error(`${idName} does not have the form of a ${label} client ID.`);
  }

  const clientSecret = readExternalSecretFile(secretName, secretPath, workspaceRoot);

  if (!CLIENT_SECRET.test(clientSecret)) {
    throw new Error(
      `${secretName} must refer to a file holding one client secret (16-256 printable characters, no spaces).`,
    );
  }

  return { configured: true, clientId, clientSecret };
}

export function loadGoogleSignInConfig(
  environment: NodeJS.ProcessEnv = process.env,
  workspaceRoot = repositoryRoot,
): ProviderConfig {
  return loadProvider(GOOGLE_SETTINGS, "Google", GOOGLE_CLIENT_ID, environment, workspaceRoot);
}

export function loadGitHubSignInConfig(
  environment: NodeJS.ProcessEnv = process.env,
  workspaceRoot = repositoryRoot,
): ProviderConfig {
  return loadProvider(
    GITHUB_SIGN_IN_SETTINGS,
    "GitHub",
    GITHUB_CLIENT_ID,
    environment,
    workspaceRoot,
  );
}

/** The startup line for one provider; never contains the client ID or secret. */
export function describeProviderConfig(label: string, config: ProviderConfig): string {
  return config.configured
    ? `DevMirror API: ${label} sign-in configured.`
    : `DevMirror API: ${label} sign-in not configured; its routes answer 503.`;
}
