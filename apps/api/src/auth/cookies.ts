/**
 * Hand-rolled, strict Cookie header parsing and the session cookie's
 * Set-Cookie values (ADR 0002). No cookie library.
 *
 * Two kinds of failure, kept apart on purpose:
 * - the header itself is unusable (over the length cap, a malformed pair, or
 *   the session cookie twice): the request is refused with 400
 *   INVALID_COOKIE;
 * - the header is well formed but the session value is not a valid session ID
 *   (bad encoding, wrong length): treated like an unknown session, 401 plus a
 *   clearing cookie, so a browser never stays stuck with a bad cookie.
 *
 * Nothing here logs, and no error text contains a cookie value.
 */

export const SESSION_COOKIE_NAME = "__Host-dm_session";
/**
 * The sign-in transaction cookie (PR2): the 32-byte ID of an
 * oauth_transactions row, set by the start route and cleared by the callback.
 */
export const OAUTH_COOKIE_NAME = "__Host-dm_oauth";
/** The transaction cookie lives as long as the transaction (10 minutes). */
export const OAUTH_COOKIE_MAX_AGE_SECONDS = 600;
/** Requests whose Cookie header is longer than this (in bytes) are refused. */
export const COOKIE_HEADER_MAX_BYTES = 4096;
/** A session ID is 32 random bytes. */
export const SESSION_ID_BYTES = 32;
/** Unpadded base64url of 32 bytes is exactly 43 characters. */
const SESSION_VALUE_FORM = /^[A-Za-z0-9_-]{43}$/;
// RFC 6265 token characters for cookie names.
const COOKIE_NAME_FORM = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
// Control characters are never accepted in any cookie value. Other
// applications on the same host share the browser's cookie jar, so values of
// other cookies are otherwise left alone.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;

export type CookieHeaderResult =
  | { kind: "ok"; sessionValue: string | undefined; oauthValue?: string | undefined }
  | { kind: "invalid-header" };

/**
 * Parses a Cookie request header. Pairs are separated by exactly "; " (what
 * browsers send; Node joins repeated Cookie headers the same way). Each pair
 * needs a token name, "=" and a value without control characters or ";".
 */
export function parseCookieHeader(header: string | undefined): CookieHeaderResult {
  if (header === undefined || header === "") {
    return { kind: "ok", sessionValue: undefined };
  }

  if (Buffer.byteLength(header, "latin1") > COOKIE_HEADER_MAX_BYTES) {
    return { kind: "invalid-header" };
  }

  let sessionValue: string | undefined;
  let sessionCookieCount = 0;
  let oauthValue: string | undefined;
  let oauthCookieCount = 0;

  for (const pair of header.split("; ")) {
    const separator = pair.indexOf("=");

    if (separator <= 0) {
      return { kind: "invalid-header" };
    }

    const name = pair.slice(0, separator);
    const value = pair.slice(separator + 1);

    if (!COOKIE_NAME_FORM.test(name) || CONTROL_CHARACTER.test(value) || value.includes(";")) {
      return { kind: "invalid-header" };
    }

    if (name === SESSION_COOKIE_NAME) {
      sessionCookieCount += 1;
      sessionValue = value;
    }

    if (name === OAUTH_COOKIE_NAME) {
      oauthCookieCount += 1;
      oauthValue = value;
    }
  }

  if (sessionCookieCount > 1 || oauthCookieCount > 1) {
    return { kind: "invalid-header" };
  }

  return { kind: "ok", sessionValue, oauthValue };
}

/**
 * Decodes a session cookie value into the 32-byte session ID, or undefined.
 * Only canonical unpadded base64url is accepted: re-encoding the decoded bytes
 * must give back exactly the input.
 */
export function decodeSessionId(value: string): Buffer | undefined {
  if (!SESSION_VALUE_FORM.test(value)) {
    return undefined;
  }

  const decoded = Buffer.from(value, "base64url");

  if (decoded.length !== SESSION_ID_BYTES || decoded.toString("base64url") !== value) {
    return undefined;
  }

  return decoded;
}

export function encodeSessionId(sessionId: Buffer): string {
  if (sessionId.length !== SESSION_ID_BYTES) {
    throw new Error("A session ID must be exactly 32 bytes.");
  }

  return sessionId.toString("base64url");
}

// Shared by the cookie and its clearing cookie: a __Host- cookie must be
// Secure, have Path=/ and no Domain, and the clearing cookie must match.
const COOKIE_ATTRIBUTES = "Path=/; HttpOnly; Secure; SameSite=Strict";

/** The Set-Cookie value for a new session; Max-Age is the absolute lifetime. */
export function sessionSetCookie(value: string, maxAgeSeconds: number): string {
  if (decodeSessionId(value) === undefined) {
    throw new Error("Refusing to set a session cookie that is not a valid session ID.");
  }

  if (!Number.isInteger(maxAgeSeconds) || maxAgeSeconds <= 0) {
    throw new Error("The session cookie Max-Age must be a positive whole number of seconds.");
  }

  return `${SESSION_COOKIE_NAME}=${value}; Max-Age=${maxAgeSeconds}; ${COOKIE_ATTRIBUTES}`;
}

/** The Set-Cookie value that removes the session cookie from the browser. */
export function sessionClearCookie(): string {
  return `${SESSION_COOKIE_NAME}=; Max-Age=0; ${COOKIE_ATTRIBUTES}`;
}

// The transaction cookie must reach the callback, a cross-site top-level
// navigation from the provider, so it is SameSite=Lax (ADR 0002). Otherwise
// it has the session cookie's attributes; the clearing cookie matches.
const OAUTH_COOKIE_ATTRIBUTES = "Path=/; HttpOnly; Secure; SameSite=Lax";

/** The Set-Cookie value of a started sign-in (the transaction ID). */
export function oauthSetCookie(value: string): string {
  if (decodeSessionId(value) === undefined) {
    throw new Error("Refusing to set a sign-in cookie that is not a valid transaction ID.");
  }

  return `${OAUTH_COOKIE_NAME}=${value}; Max-Age=${OAUTH_COOKIE_MAX_AGE_SECONDS}; ${OAUTH_COOKIE_ATTRIBUTES}`;
}

/** The Set-Cookie value that removes the sign-in cookie. */
export function oauthClearCookie(): string {
  return `${OAUTH_COOKIE_NAME}=; Max-Age=0; ${OAUTH_COOKIE_ATTRIBUTES}`;
}
