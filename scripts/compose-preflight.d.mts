export function validatePostgresPasswordFile(
  workspacePath: string,
  configuredPath: string | undefined,
): string;

export function validateRedisPasswordFile(
  workspacePath: string,
  configuredPath: string | undefined,
): string;

export function assertDistinctSecretFiles(
  postgresSecretPath: string,
  redisSecretPath: string,
): void;

export function assertSecretPatternsIgnored(workspacePath: string): void;

export function assertSafeComposeArguments(args: readonly string[]): void;

export function assertNoComposeFileOverrides(
  environment: Readonly<Record<string, string | undefined>>,
  workspacePath: string,
): void;

export function describeMissingSecretVariable(
  workspacePath: string,
  variable?: "DEVMIRROR_POSTGRES_PASSWORD_FILE" | "DEVMIRROR_REDIS_PASSWORD_FILE",
): string | undefined;
