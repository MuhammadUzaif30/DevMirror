import { createHash, randomBytes as nodeRandomBytes } from "node:crypto";
import type { OwnerIdentity } from "./config.js";
import { SESSION_ID_BYTES, decodeSessionId, encodeSessionId } from "./cookies.js";
import type { SessionStore } from "./session-store.js";

/** A session ends after this long without a request. */
export const SESSION_IDLE_TIMEOUT_MS = 2 * 60 * 60 * 1000;
/** A session ends this long after sign-in, however active it is. */
export const SESSION_ABSOLUTE_LIFETIME_MS = 24 * 60 * 60 * 1000;
/** The cookie's Max-Age: the absolute lifetime, in seconds. */
export const SESSION_COOKIE_MAX_AGE_SECONDS = SESSION_ABSOLUTE_LIFETIME_MS / 1000;
/** last_seen_at is written at most this often. */
export const SESSION_TOUCH_INTERVAL_MS = 5 * 60 * 1000;
const CSRF_TOKEN_BYTES = 32;
const UUID_FORM = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface CreatedSession {
  /** The cookie value (base64url of the 32-byte session ID). */
  cookieValue: string;
  csrfToken: string;
  maxAgeSeconds: number;
}

export interface ActiveSession {
  idHash: Buffer;
  userId: string;
  displayName: string;
  csrfToken: string;
}

export interface SessionService {
  /**
   * Signs the user in with a brand-new session ID. Any session the request
   * presented is deleted first (session fixation). Refuses, and creates
   * nothing, unless the user exists, is not deleted and has an effective
   * allowlist entry under the owner-only gate.
   */
  createSession(userId: string, presentedCookieValue?: string): Promise<CreatedSession | undefined>;
  /** The live session for a cookie value, or undefined (expired ones are deleted). */
  resolveSession(cookieValue: string): Promise<ActiveSession | undefined>;
  logout(session: ActiveSession): Promise<void>;
  revokeAll(session: ActiveSession): Promise<number>;
}

export interface SessionServiceOptions {
  store: SessionStore;
  owner: OwnerIdentity;
  clock?: () => Date;
  randomBytes?: (size: number) => Buffer;
}

export function hashSessionId(sessionId: Buffer): Buffer {
  return createHash("sha256").update(sessionId).digest();
}

function hashCookieValue(cookieValue: string | undefined): Buffer | undefined {
  if (cookieValue === undefined) {
    return undefined;
  }

  const sessionId = decodeSessionId(cookieValue);

  return sessionId === undefined ? undefined : hashSessionId(sessionId);
}

export function createSessionService({
  store,
  owner,
  clock = () => new Date(),
  randomBytes = nodeRandomBytes,
}: SessionServiceOptions): SessionService {
  if (owner.email === undefined && owner.githubId === undefined) {
    throw new Error("The session service needs at least one owner identifier.");
  }

  return {
    async createSession(userId, presentedCookieValue) {
      if (!UUID_FORM.test(userId)) {
        return undefined;
      }

      const sessionId = randomBytes(SESSION_ID_BYTES);

      if (sessionId.length !== SESSION_ID_BYTES) {
        throw new Error("The random source returned the wrong number of bytes.");
      }

      const csrfToken = randomBytes(CSRF_TOKEN_BYTES).toString("base64url");
      const now = clock();
      const created = await store.createSession(
        {
          idHash: hashSessionId(sessionId),
          userId,
          csrfToken,
          now,
          expiresAt: new Date(now.getTime() + SESSION_ABSOLUTE_LIFETIME_MS),
        },
        hashCookieValue(presentedCookieValue),
        owner,
      );

      return created
        ? {
            cookieValue: encodeSessionId(sessionId),
            csrfToken,
            maxAgeSeconds: SESSION_COOKIE_MAX_AGE_SECONDS,
          }
        : undefined;
    },

    async resolveSession(cookieValue) {
      const idHash = hashCookieValue(cookieValue);

      if (idHash === undefined) {
        return undefined;
      }

      const stored = await store.findSession(idHash, owner);

      if (stored === undefined) {
        return undefined;
      }

      const now = clock().getTime();
      const expired =
        now >= stored.expiresAt.getTime() ||
        now >= stored.createdAt.getTime() + SESSION_ABSOLUTE_LIFETIME_MS ||
        now >= stored.lastSeenAt.getTime() + SESSION_IDLE_TIMEOUT_MS;

      if (expired || !stored.qualifies) {
        await store.deleteSession(idHash);
        return undefined;
      }

      if (now - stored.lastSeenAt.getTime() >= SESSION_TOUCH_INTERVAL_MS) {
        await store.touchSession(idHash, new Date(now));
      }

      return {
        idHash,
        userId: stored.userId,
        displayName: stored.displayName,
        csrfToken: stored.csrfToken,
      };
    },

    async logout(session) {
      await store.deleteSession(session.idHash);
    },

    async revokeAll(session) {
      return store.deleteUserSessions(session.userId);
    },
  };
}
