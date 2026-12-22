export function validatePostgresPasswordFile(
  workspacePath: string,
  configuredPath: string | undefined,
): string;

export type SecretFileVariable =
  | "DEVMIRROR_POSTGRES_PASSWORD_FILE"
  | "DEVMIRROR_REDIS_API_PASSWORD_FILE"
  | "DEVMIRROR_REDIS_OPS_PASSWORD_FILE"
  | "DEVMIRROR_REDIS_WORKER_PASSWORD_FILE";

export const SECRET_FILE_VARIABLES: readonly SecretFileVariable[];

export function validateRedisApiPasswordFile(
  workspacePath: string,
  configuredPath: string | undefined,
): string;

export function validateRedisOpsPasswordFile(
  workspacePath: string,
  configuredPath: string | undefined,
): string;

export function validateRedisWorkerPasswordFile(
  workspacePath: string,
  configuredPath: string | undefined,
): string;

export const DATABASE_ROLE_SECRET_VARIABLES: readonly string[];

export const DATABASE_ROLES_COMPOSE_FILE: string;

export function resolveDatabaseRolePasswordFiles(
  environment: Readonly<Record<string, string | undefined>>,
  workspacePath: string,
): Record<string, string> | undefined;

export function assertDistinctSecretFiles(secretPaths: Readonly<Record<string, string>>): void;

export function assertRetiredSecretVariablesUnset(
  environment: Readonly<Record<string, string | undefined>>,
  workspacePath: string,
): void;

export function assertSecretPatternsIgnored(workspacePath: string): void;

export function assertSafeComposeArguments(args: readonly string[]): void;

export function assertNoComposeFileOverrides(
  environment: Readonly<Record<string, string | undefined>>,
  workspacePath: string,
): void;

export function describeMissingSecretVariable(
  workspacePath: string,
  variable?: SecretFileVariable,
): string | undefined;

export const GITHUB_APP_COMPOSE_VARIABLES: readonly string[];

export const GITHUB_APP_COMPOSE_FILE: string;

export function resolveGitHubAppKeyFile(
  environment: Readonly<Record<string, string | undefined>>,
  workspacePath: string,
): string | undefined;

export const COMPOSE_BASE_FILE: string;

export const COMPOSE_OVERRIDE_FILE: string;

export function buildComposeFileArguments(
  workspacePath: string,
  gitHubAppConfigured: boolean,
  signInComposeFiles?: readonly string[],
): string[];

export const SIGN_IN_PROVIDERS: Readonly<
  Record<
    "google" | "github",
    {
      label: string;
      clientIdVariable: string;
      clientIdForm: RegExp;
      variable: string;
      fileName: string;
      composeFile: string;
    }
  >
>;

export function resolveSignInSecretFile(
  environment: Readonly<Record<string, string | undefined>>,
  workspacePath: string,
  providerName: "google" | "github",
): string | undefined;
