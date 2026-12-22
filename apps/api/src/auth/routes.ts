import type { Router } from "express";
import { sessionClearCookie } from "./cookies.js";
import { type GuardDependencies, activeSession, createGuardedRouter } from "./guards.js";
import { type SignInDependencies, createSignInRouter } from "./sign-in-routes.js";

export interface AuthDependencies extends GuardDependencies {
  /**
   * Provider sign-in (PR2). Without it the start and callback routes do not
   * exist (404 after the session check), as in PR1.
   */
  signIn?: Omit<SignInDependencies, "owner" | "webOrigin" | "sessions"> | undefined;
}

/**
 * The /api/v1/auth routes. Fail closed: without a valid configuration (the
 * owner-only gate) every route answers 503 AUTH_NOT_CONFIGURED and no session
 * is created or accepted.
 */
export function createAuthRouter(auth: AuthDependencies | undefined): Router {
  return createGuardedRouter(
    auth,
    "auth",
    (router, sessions) => {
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
    },
    (router, config, sessions) => {
      // Sign-in start and callback: GET navigations without a session, so they
      // come before the session and CSRF checks (the state, PKCE and the
      // transaction cookie protect them instead).
      if (auth?.signIn !== undefined) {
        router.use(
          createSignInRouter({
            ...auth.signIn,
            owner: config.owner,
            webOrigin: config.webOrigin,
            sessions,
          }),
        );
      }
    },
  );
}
