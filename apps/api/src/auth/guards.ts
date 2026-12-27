import express, { type ErrorRequestHandler, type Response, type Router } from "express";
import type { AuthConfig } from "./config.js";
import {
  type AuthLocals,
  parseSessionCookie,
  requireCsrfToken,
  requireJsonBody,
  requireSameOrigin,
  requireSession,
  sendAuthError,
} from "./middleware.js";
import type { ActiveSession, SessionService } from "./session-service.js";

export interface GuardDependencies {
  config: AuthConfig;
  /** Present only when config.ok; without it every guarded route answers 503. */
  sessions?: SessionService | undefined;
}

/** JSON bodies are tiny: {} or a repository name. Exceptions name their route (addBodyParsers). */
const JSON_BODY_LIMIT = "1kb";

/** The session requireSession attached; the routes run only after it. */
export function activeSession(response: Response): ActiveSession {
  const session = (response.locals as AuthLocals).session;

  if (session === undefined) {
    throw new Error("A guarded route was reached without a session.");
  }

  return session;
}

/**
 * The one guard chain (ADR 0002) in front of every route that needs a user,
 * in this order: owner gate (503) -> Cookie header (400) -> same origin on
 * non-GET (403) -> session (401) -> CSRF token on non-GET (403) -> JSON body
 * (415, 400). `addRoutes` runs only with a valid configuration and adds the
 * routes behind all of them; unknown paths then answer 404. `addPublicRoutes`
 * is for sign-in alone: routes that cannot have a session yet.
 */
export function createGuardedRouter(
  auth: GuardDependencies | undefined,
  label: string,
  addRoutes: (router: Router, sessions: SessionService) => void,
  addPublicRoutes?: (
    router: Router,
    config: Extract<AuthConfig, { ok: true }>,
    sessions: SessionService,
  ) => void,
  /** Reads larger bodies of single routes, once every guard has passed. */
  addBodyParsers?: (router: Router) => void,
): Router {
  const router = express.Router();

  router.use((_request, response, next) => {
    response.setHeader("Cache-Control", "no-store");
    next();
  });

  if (auth === undefined || !auth.config.ok || auth.sessions === undefined) {
    router.use((_request, response) => {
      sendAuthError(response, 503, "AUTH_NOT_CONFIGURED");
    });

    return router;
  }

  router.use(parseSessionCookie);
  addPublicRoutes?.(router, auth.config, auth.sessions);
  router.use(requireSameOrigin(auth.config.webOrigin));
  router.use(requireSession(auth.sessions));
  router.use(requireCsrfToken);
  router.use(requireJsonBody);
  addBodyParsers?.(router);
  // Leaves a body alone that was read already.
  router.use(express.json({ limit: JSON_BODY_LIMIT, strict: true }));

  addRoutes(router, auth.sessions);

  router.use((_request, response) => {
    response.status(404).json({ error: { code: "NOT_FOUND" } });
  });

  // Body-parser errors (malformed JSON, too large) and store failures. The
  // log line names the error class only, never its message or the request.
  // Express recognises an error handler by its four parameters.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const handleError: ErrorRequestHandler = (error: unknown, _request, response, _next) => {
    const status =
      typeof error === "object" && error !== null && "status" in error
        ? Number((error as { status: unknown }).status)
        : 500;

    if (status >= 400 && status < 500) {
      sendAuthError(response, 400, "INVALID_JSON");
      return;
    }

    console.error(
      `DevMirror API: ${label} request failed (${error instanceof Error ? error.name : "unknown error"}).`,
    );
    sendAuthError(response, 500, "INTERNAL_ERROR");
  };

  router.use(handleError);

  return router;
}
