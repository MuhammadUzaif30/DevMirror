const REDACTED = "[REDACTED]";

// Shapes of GitHub credentials, removed even when the exact value is not
// known to the caller: tokens with a gh*_ prefix (installation tokens are
// ghs_; the stateless format, ghs_<app id>_<header>.<payload>.<signature>,
// has dots, hyphens and underscores and is removed whole), JSON Web Tokens
// (the app JWT), and anything after "Bearer" or "token" in an
// Authorization-style text.
//
// Sign-in (Phase 1c PR2) adds Google shapes (client secrets start GOCSPX-,
// access tokens ya29.) and, in token and error bodies, the value after any of
// the keys code, access_token, refresh_token, id_token and client_secret, as
// JSON ("key": "value") or form (key=value) text. GitHub user tokens (ghu_)
// and refresh tokens (ghr_) are already covered by the gh*_ rule. API keys of
// Google (AIza..., AQ....) are the ones of the AI provider. Patterns
// are only ever added or broadened, never narrowed.
const CREDENTIAL_PATTERNS = [
  /\bgh[a-z]_[A-Za-z0-9._-]+/g,
  /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
  /\b(Bearer|token)\s+[^\s"',;]+/gi,
  /\bGOCSPX-[A-Za-z0-9._~+/=-]*/g,
  /\bya29\.[A-Za-z0-9._~+/=-]*/g,
  /\bAIza[A-Za-z0-9_-]{8,}/g,
  /\bAQ\.[A-Za-z0-9_-]{8,}/g,
];
// The key keeps its name and separator; only the value is replaced.
const SECRET_KEY_VALUE =
  /\b(code|access_token|refresh_token|id_token|client_secret)("?\s*[:=]\s*"?)[^\s"&,;}]+/gi;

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

  return redacted.replace(
    SECRET_KEY_VALUE,
    (_match, key: string, separator: string) => `${key}${separator}${REDACTED}`,
  );
}
