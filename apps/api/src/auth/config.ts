/**
 * Authentication settings and the owner-only gate (Phase 1c, ADR 0002).
 *
 * Until the PostgreSQL least-privilege role slice is done, only the owner may
 * hold an allowlist entry or a session. The owner is identified by settings
 * the owner supplies at runtime; the real values never appear in the
 * repository. There is no off flag: lifting the gate needs a code change and
 * an ADR amendment.
 *
 * Fail closed: when the settings are missing or invalid, every auth route
 * answers 503 and no session can be created or accepted.
 */

export const OWNER_EMAIL_SETTING = "DEVMIRROR_OWNER_EMAIL";
export const OWNER_GITHUB_ID_SETTING = "DEVMIRROR_OWNER_GITHUB_ID";
export const WEB_ORIGIN_SETTING = "WEB_ORIGIN";

export interface OwnerIdentity {
  /** Lowercase email; matches a verified Google identity only. */
  email?: string;
  /**
   * GitHub numeric user ID as a canonical decimal string. Never converted to a
   * JavaScript number: IDs above 2^53 would lose precision.
   */
  githubId?: string;
}

export type AuthConfig =
  { ok: true; webOrigin: string; owner: OwnerIdentity } | { ok: false; problems: string[] };

const EMAIL_MAX_LENGTH = 254;
// Lowercase only, exactly one "@", no whitespace or control characters, a
// dot-separated domain. Deliberately strict: the owner supplies this value.
const EMAIL_FORM = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/;
// A positive integer without sign, spaces or leading zeros.
const GITHUB_ID_FORM = /^[1-9][0-9]{0,19}$/;

export function isValidOwnerEmail(value: string): boolean {
  return value.length <= EMAIL_MAX_LENGTH && EMAIL_FORM.test(value);
}

export function isValidGitHubId(value: string): boolean {
  return GITHUB_ID_FORM.test(value);
}

/**
 * The web origin, exactly as the browser sends it in the Origin header:
 * https, or http on localhost only (browsers treat it as a secure context, so
 * Secure cookies work there). No path, query, fragment or credentials.
 */
export function parseWebOrigin(value: string): string | undefined {
  let url: URL;

  try {
    url = new URL(value);
  } catch {
    return undefined;
  }

  const secure = url.protocol === "https:";
  const localHttp = url.protocol === "http:" && url.hostname === "localhost";

  if (
    (!secure && !localHttp) ||
    url.username !== "" ||
    url.password !== "" ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== "" ||
    url.origin !== value
  ) {
    return undefined;
  }

  return url.origin;
}

export type OwnerConfig = { ok: true; owner: OwnerIdentity } | { ok: false; problems: string[] };

/**
 * Reads the owner settings alone (the allowlist CLI needs only these).
 * Problems name only the setting and the rule, never the value.
 */
export function loadOwnerConfig(environment: NodeJS.ProcessEnv = process.env): OwnerConfig {
  const problems: string[] = [];
  const rawEmail = environment[OWNER_EMAIL_SETTING]?.trim() ?? "";
  const rawGithubId = environment[OWNER_GITHUB_ID_SETTING]?.trim() ?? "";

  if (rawEmail === "" && rawGithubId === "") {
    problems.push(`Set ${OWNER_EMAIL_SETTING} or ${OWNER_GITHUB_ID_SETTING} (or both).`);
  }

  if (rawEmail !== "" && !isValidOwnerEmail(rawEmail)) {
    problems.push(`${OWNER_EMAIL_SETTING} must be an email address in lowercase.`);
  }

  if (rawGithubId !== "" && !isValidGitHubId(rawGithubId)) {
    problems.push(`${OWNER_GITHUB_ID_SETTING} must be a positive whole number (digits only).`);
  }

  if (problems.length > 0) {
    return { ok: false, problems };
  }

  const owner: OwnerIdentity = {};

  if (rawEmail !== "") {
    owner.email = rawEmail;
  }

  if (rawGithubId !== "") {
    owner.githubId = rawGithubId;
  }

  return { ok: true, owner };
}

/**
 * Reads the auth settings: the web origin and the owner. Problems name only
 * the setting and the rule, never the value.
 */
export function loadAuthConfig(environment: NodeJS.ProcessEnv = process.env): AuthConfig {
  const rawOrigin = environment[WEB_ORIGIN_SETTING]?.trim() ?? "";
  const webOrigin = parseWebOrigin(rawOrigin);
  const owner = loadOwnerConfig(environment);
  const problems = [
    ...(webOrigin === undefined
      ? [`${WEB_ORIGIN_SETTING} must be an exact origin (https, or http on localhost).`]
      : []),
    ...(owner.ok ? [] : owner.problems),
  ];

  if (webOrigin === undefined || !owner.ok) {
    return { ok: false, problems };
  }

  return { ok: true, webOrigin, owner: owner.owner };
}

/** The API's one startup line about authentication; never contains values. */
export function describeAuthConfig(config: AuthConfig): string {
  if (!config.ok) {
    return `DevMirror API: authentication not configured; auth routes answer 503. ${config.problems.join(" ")}`;
  }

  const fields = [
    config.owner.email !== undefined ? "owner email set" : undefined,
    config.owner.githubId !== undefined ? "owner GitHub ID set" : undefined,
  ].filter((field) => field !== undefined);

  return `DevMirror API: authentication configured, owner-only gate active (${fields.join(", ")}).`;
}
