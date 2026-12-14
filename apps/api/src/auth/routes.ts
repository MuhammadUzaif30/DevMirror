import express, { type ErrorRequestHandler, type Response, type Router } from "express";
import type { AuthConfig } from "./config.js";
import { sessionClearCookie } from "./cookies.js";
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
import { type SignInDependencies, createSignInRouter } from "./sign-in-routes.js";

export interface AuthDependencies {
  config: AuthConfig;
  /** Present only when config.ok; without it every auth route answers 503. */
  sessions?: SessionService | undefined;
  /**
   * Provider sign-in (PR2). Without it the start and callback routes do not
   * exist (404 after the session check), as in PR1.
   */
  signIn?: Omit<SignInDependencies, "owner" | "webOrigin" | "sessions"> | undefined;
}

/** The session requireSession attached; the routes run only after it. */
function activeSession(response: Response): ActiveSession {
  const session = (response.locals as AuthLocals).session;

  if (session === undefined) {
    throw new Error("Auth route reached without a session.");
  }

  return session;
}

/** JSON bodies of auth requests are tiny ({} today). */
const JSON_BODY_LIMIT = "1kb";

/**
 * The /api/v1/auth routes. Fail closed: without a valid configuration (the
 * owner-only gate) every route answers 503 AUTH_NOT_CONFIGURED and no session
 * is created or accepted.
 */
export function createAuthRouter(auth: AuthDependencies | undefined): Router {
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

  const sessions = auth.sessions;

  router.use(parseSessionCookie);

  // Sign-in start and callback: GET navigations without a session, so they
  // come before the session and CSRF checks (the state, PKCE and the
  // transaction cookie protect them instead).
  if (auth.signIn !== undefined) {
    router.use(
      createSignInRouter({
        ...auth.signIn,
        owner: auth.config.owner,
        webOrigin: auth.config.webOrigin,
        sessions,
      }),
    );
  }

  router.use(requireSameOrigin(auth.config.webOrigin));
  router.use(requireSession(sessions));
  router.use(requireCsrfToken);
  router.use(requireJsonBody);
  router.use(express.json({ limit: JSON_BODY_LIMIT, strict: true }));

  router.get("/me", (_request, response) => {
    const session = activeSession(response);

    response.status(200).json({
      user: { id: session.userId, displayName: session.displayName },
      csrfToken: session.csrfToken,
    });
  });

  router.post("/logout", async (_request, response) => {
    await sessions.logout(activeSession(response));
    response.setHeader("Set-Cookie", sessionClearCookie());
    response.status(204).end();
  });

  router.post("/sessions/revoke-all", async (_request, response) => {
    await sessions.revokeAll(activeSession(response));
    response.setHeader("Set-Cookie", sessionClearCookie());
    response.status(204).end();
  });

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
      `DevMirror API: auth request failed (${error instanceof Error ? error.name : "unknown error"}).`,
    );
    sendAuthError(response, 500, "INTERNAL_ERROR");
  };

  router.use(handleError);

  return router;
}
