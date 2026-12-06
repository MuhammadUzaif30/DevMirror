export function validatePostgresPasswordFile(
  workspacePath: string,
  configuredPath: string | undefined,
): string;

export function assertSecretPatternsIgnored(workspacePath: string): void;

export function assertSafeComposeArguments(args: readonly string[]): void;

export function assertNoComposeFileOverrides(
  environment: Readonly<Record<string, string | undefined>>,
  workspacePath: string,
): void;

export function describeMissingSecretVariable(workspacePath: string): string | undefined;
