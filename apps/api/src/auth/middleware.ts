import { timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { parseCookieHeader, sessionClearCookie } from "./cookies.js";
import type { ActiveSession, SessionService } from "./session-service.js";

/**
 * The auth guards (ADR 0002), applied in this order by the auth router:
 * owner gate (503) -> Cookie header (400) -> same-origin check on non-GET
 * (403) -> session (401) -> CSRF token on non-GET (403) -> JSON body (415).
 *
 * Responses carry a stable error code only; nothing here logs, and no
 * response echoes a cookie, header or session value.
 */

export type AuthErrorCode =
  | "AUTH_NOT_CONFIGURED"
  | "PROVIDER_NOT_CONFIGURED"
  | "INVALID_COOKIE"
  | "CSRF_REJECTED"
  | "UNAUTHENTICATED"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "INVALID_JSON"
  | "INTERNAL_ERROR";

export const CSRF_HEADER = "x-csrf-token";

export interface AuthLocals {
  /** The session cookie's value, if the request had one. */
  sessionCookieValue?: string | undefined;
  /** The sign-in transaction cookie's value, if the request had one. */
  oauthCookieValue?: string | undefined;
  session?: ActiveSession | undefined;
}

export function sendAuthError(response: Response, status: number, code: AuthErrorCode): void {
  response.status(status).json({ error: { code } });
}

function authLocals(response: Response): AuthLocals {
  return response.locals as AuthLocals;
}

/** Safe methods are the only ones exempt from the CSRF checks. */
function isSafeMethod(method: string): boolean {
  return method === "GET" || method === "HEAD";
}

/** 400 INVALID_COOKIE for an unusable Cookie header. */
export const parseSessionCookie: RequestHandler = (request, response, next) => {
  const parsed = parseCookieHeader(request.headers.cookie);

  if (parsed.kind === "invalid-header") {
    sendAuthError(response, 400, "INVALID_COOKIE");
    return;
  }

  authLocals(response).sessionCookieValue = parsed.sessionValue;
  authLocals(response).oauthCookieValue = parsed.oauthValue;
  next();
};

/**
 * State-changing requests must come from the web origin: the Origin header
 * must equal WEB_ORIGIN exactly (a missing Origin is refused) and, when the
 * browser sends Sec-Fetch-Site, it must be same-origin.
 */
export function requireSameOrigin(webOrigin: string): RequestHandler {
  return (request, response, next) => {
    if (isSafeMethod(request.method)) {
      next();
      return;
    }

    const origin = request.headers.origin;
    const fetchSite = request.headers["sec-fetch-site"];

    if (origin !== webOrigin || (fetchSite !== undefined && fetchSite !== "same-origin")) {
      sendAuthError(response, 403, "CSRF_REJECTED");
      return;
    }

    next();
  };
}

/**
 * 401 UNAUTHENTICATED without a live session. When the request presented a
 * session cookie that is not (or no longer) valid, the response also clears
 * it, so a browser never stays stuck with a bad cookie.
 */
export function requireSession(sessions: SessionService): RequestHandler {
  return async (_request: Request, response: Response, next: NextFunction) => {
    const locals = authLocals(response);
    const cookieValue = locals.sessionCookieValue;
    const session =
      cookieValue === undefined ? undefined : await sessions.resolveSession(cookieValue);

    if (session === undefined) {
      if (cookieValue !== undefined) {
        response.setHeader("Set-Cookie", sessionClearCookie());
      }

      sendAuthError(response, 401, "UNAUTHENTICATED");
      return;
    }

    locals.session = session;
    next();
  };
}

/** Compares two strings in constant time for equal lengths. */
export function csrfTokensMatch(expected: string, received: string): boolean {
  const expectedBytes = Buffer.from(expected, "utf8");
  const receivedBytes = Buffer.from(received, "utf8");

  return (
    expectedBytes.length === receivedBytes.length && timingSafeEqual(expectedBytes, receivedBytes)
  );
}

/** Non-GET requests must send the session's CSRF value in X-CSRF-Token. */
export const requireCsrfToken: RequestHandler = (request, response, next) => {
  if (isSafeMethod(request.method)) {
    next();
    return;
  }

  const session = authLocals(response).session;
  const received = request.headers[CSRF_HEADER];

  if (
    session === undefined ||
    typeof received !== "string" ||
    !csrfTokensMatch(session.csrfToken, received)
  ) {
    sendAuthError(response, 403, "CSRF_REJECTED");
    return;
  }

  next();
};

/** Non-GET requests must declare a JSON body (application/json). */
export const requireJsonBody: RequestHandler = (request, response, next) => {
  if (isSafeMethod(request.method)) {
    next();
    return;
  }

  const mediaType = (request.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase();

  if (mediaType !== "application/json") {
    sendAuthError(response, 415, "UNSUPPORTED_MEDIA_TYPE");
    return;
  }

  next();
};
