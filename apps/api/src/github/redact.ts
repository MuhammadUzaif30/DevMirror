const REDACTED = "[REDACTED]";

// Shapes of GitHub credentials, removed even when the exact value is not
// known to the caller: tokens with a gh*_ prefix (installation tokens are
// ghs_), JSON Web Tokens (the app JWT), and anything after "Bearer" or
// "token" in an Authorization-style text.
const CREDENTIAL_PATTERNS = [
  /\bgh[a-z]_[A-Za-z0-9_]{8,}/g,
  /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
  /\b(Bearer|token)\s+[^\s"',;]+/gi,
];

/**
 * Removes every known secret value and every credential-shaped string from
 * a text. Used on every error message and log line of the GitHub client.
 */
export function redactSecrets(text: string, secrets: readonly string[] = []): string {
  let redacted = text;

  for (const secret of secrets) {
    if (secret.length >= 8) {
      redacted = redacted.split(secret).join(REDACTED);
    }
  }

  for (const pattern of CREDENTIAL_PATTERNS) {
    redacted = redacted.replace(pattern, (match, prefix?: string) =>
      typeof prefix === "string" && /^(bearer|token)$/i.test(prefix)
        ? `${prefix} ${REDACTED}`
        : REDACTED,
    );
  }

  return redacted;
}
