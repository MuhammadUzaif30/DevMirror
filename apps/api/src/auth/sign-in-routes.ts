import { createHash, randomBytes as nodeRandomBytes, timingSafeEqual } from "node:crypto";
import express, { type Response, type Router } from "express";
import type { OwnerIdentity } from "./config.js";
import {
  decodeSessionId,
  encodeSessionId,
  oauthClearCookie,
  oauthSetCookie,
  sessionSetCookie,
} from "./cookies.js";
import type { GitHubProvider } from "./github.js";
import type { GoogleProvider } from "./google.js";
import { ProviderError } from "./http.js";
import { type IdentityStore, type VerifiedIdentity, qualifiesForSignIn } from "./identity.js";
import { type AuthLocals, sendAuthError } from "./middleware.js";
import {
  OAUTH_TRANSACTION_CAP,
  type OAuthTransactionStore,
  type Provider,
} from "./oauth-transactions.js";
import type { SessionService } from "./session-service.js";

/**
 * Sign-in start and callback routes (ADR 0002), GET only:
 *   /api/v1/auth/{google,github}           -> 302 to the provider
 *   /api/v1/auth/{google,github}/callback  -> 302 to WEB_ORIGIN + "/" on success,
 *                                             else WEB_ORIGIN + "/sign-in?error=<code>"
 * Redirect URIs are built from WEB_ORIGIN, never from the Host header. The
 * only error codes are the three below; there is no caller-chosen redirect.
 * Logs name the provider and a fixed reason only.
 */

export type SignInErrorCode = "not_allowed" | "sign_in_failed" | "provider_unavailable";

export interface SignInDependencies {
  owner: OwnerIdentity;
  webOrigin: string;
  sessions: SessionService;
  transactions: OAuthTransactionStore;
  identities: IdentityStore;
  google?: GoogleProvider | undefined;
  github?: GitHubProvider | undefined;
  clock?: () => Date;
  randomBytes?: (size: number) => Buffer;
  log?: (line: string) => void;
  transactionCap?: number;
}

const STATE_FORM = /^[A-Za-z0-9_-]{43}$/;
const CODE_FORM = /^[\x21-\x7e]{1,1024}$/;

function sha256(value: Buffer | string): Buffer {
  return createHash("sha256").update(value).digest();
}

export function callbackUri(webOrigin: string, provider: Provider): string {
  return `${webOrigin}/api/v1/auth/${provider}/callback`;
}

/** A failed callback step with a fixed internal reason (logged) and the public code. */
class SignInFailure extends Error {
  constructor(
    readonly code: SignInErrorCode,
    readonly reason: string,
  ) {
    super(`Sign-in ${code}: ${reason}.`);
    this.name = "SignInFailure";
  }
}

function singleQueryValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function createSignInRouter({
  owner,
  webOrigin,
  sessions,
  transactions,
  identities,
  google,
  github,
  clock = () => new Date(),
  randomBytes = nodeRandomBytes,
  log = (line) => console.info(line),
  transactionCap = OAUTH_TRANSACTION_CAP,
}: SignInDependencies): Router {
  const router = express.Router();
  const configured = { google: google !== undefined, github: github !== undefined };

  function redirect(response: Response, location: string, cookies: string[]): void {
    response.setHeader("Set-Cookie", cookies);
    response.status(302).setHeader("Location", location).end();
  }

  function fail(response: Response, provider: Provider, failure: SignInFailure): void {
    log(
      `DevMirror API: ${provider} sign-in ${failure.code === "not_allowed" ? "refused" : "failed"} (${failure.reason}).`,
    );
    redirect(response, `${webOrigin}/sign-in?error=${failure.code}`, [oauthClearCookie()]);
  }

  function random43(): string {
    const bytes = randomBytes(32);

    if (bytes.length !== 32) {
      throw new Error("The random source returned the wrong number of bytes.");
    }

    return encodeSessionId(bytes);
  }

  for (const provider of ["google", "github"] as const) {
    router.get(`/${provider}`, async (_request, response) => {
      if (!configured[provider]) {
        sendAuthError(response, 503, "PROVIDER_NOT_CONFIGURED");
        return;
      }

      const transactionId = random43();
      const state = random43();
      const codeVerifier = random43();
      const codeChallenge = sha256(codeVerifier).toString("base64url");
      const nonce = provider === "google" ? random43() : undefined;
      const created = await transactions.create(
        {
          idHash: sha256(Buffer.from(transactionId, "base64url")),
          stateHash: sha256(state),
          codeVerifier,
          nonce,
          provider,
          now: clock(),
        },
        transactionCap,
      );

      if (!created) {
        fail(
          response,
          provider,
          new SignInFailure("provider_unavailable", "too_many_pending_sign_ins"),
        );
        return;
      }

      const redirectUri = callbackUri(webOrigin, provider);
      const location =
        provider === "google"
          ? google!.authorizeUrl({ redirectUri, state, nonce: nonce ?? "", codeChallenge })
          : github!.authorizeUrl({ redirectUri, state, codeChallenge });

      redirect(response, location, [oauthSetCookie(transactionId)]);
    });

    router.get(`/${provider}/callback`, async (request, response) => {
      if (!configured[provider]) {
        response.setHeader("Set-Cookie", oauthClearCookie());
        sendAuthError(response, 503, "PROVIDER_NOT_CONFIGURED");
        return;
      }

      const locals = response.locals as AuthLocals;

      try {
        const identity = await completeSignIn(provider, request.query, locals);

        // The owner gate is decided before any row is written.
        if (!(await qualifiesForSignIn(identity, owner, identities))) {
          throw new SignInFailure("not_allowed", "not_owner_or_not_allowlisted");
        }

        const userId = await identities.upsertIdentity(identity);
        // Rotation: a new session ID; any session the request presented is deleted.
        const created = await sessions.createSession(userId, locals.sessionCookieValue);

        if (created === undefined) {
          throw new SignInFailure("not_allowed", "session_refused");
        }

        log(`DevMirror API: ${provider} sign-in succeeded.`);
        redirect(response, `${webOrigin}/`, [
          oauthClearCookie(),
          sessionSetCookie(created.cookieValue, created.maxAgeSeconds),
        ]);
      } catch (error) {
        if (error instanceof SignInFailure) {
          fail(response, provider, error);
        } else if (error instanceof ProviderError) {
          fail(
            response,
            provider,
            new SignInFailure(
              error.kind === "unavailable" ? "provider_unavailable" : "sign_in_failed",
              error.reason,
            ),
          );
        } else {
          fail(
            response,
            provider,
            new SignInFailure(
              "sign_in_failed",
              `internal_${error instanceof Error ? error.name : "error"}`,
            ),
          );
        }
      }
    });
  }

  /** Consumes the transaction, checks it and the query, asks the provider. */
  async function completeSignIn(
    provider: Provider,
    query: Record<string, unknown>,
    locals: AuthLocals,
  ): Promise<VerifiedIdentity> {
    const transactionId =
      locals.oauthCookieValue === undefined ? undefined : decodeSessionId(locals.oauthCookieValue);

    if (transactionId === undefined) {
      throw new SignInFailure("sign_in_failed", "missing_transaction_cookie");
    }

    // Single use: the row is deleted whatever happens next.
    const transaction = await transactions.consume(sha256(transactionId));

    if (transaction === undefined) {
      throw new SignInFailure("sign_in_failed", "unknown_or_used_transaction");
    }

    if (transaction.provider !== provider || transaction.intent !== "sign-in") {
      throw new SignInFailure("sign_in_failed", "transaction_provider_mismatch");
    }

    if (clock().getTime() >= transaction.expiresAt.getTime()) {
      throw new SignInFailure("sign_in_failed", "transaction_expired");
    }

    if (query.error !== undefined) {
      throw new SignInFailure("sign_in_failed", "provider_returned_error");
    }

    const state = singleQueryValue(query.state);
    const code = singleQueryValue(query.code);

    if (state === undefined || !STATE_FORM.test(state)) {
      throw new SignInFailure("sign_in_failed", "state_missing");
    }

    // The state must be the one bound (by the cookie) to this transaction.
    if (!timingSafeEqual(sha256(state), transaction.stateHash)) {
      throw new SignInFailure("sign_in_failed", "state_mismatch");
    }

    if (code === undefined || !CODE_FORM.test(code)) {
      throw new SignInFailure("sign_in_failed", "code_missing");
    }

    const redirectUri = callbackUri(webOrigin, provider);

    if (provider === "google") {
      if (transaction.nonce === undefined) {
        throw new SignInFailure("sign_in_failed", "nonce_missing");
      }

      return google!.signIn(code, transaction.codeVerifier, redirectUri, transaction.nonce);
    }

    return github!.signIn(code, transaction.codeVerifier, redirectUri);
  }

  return router;
}
