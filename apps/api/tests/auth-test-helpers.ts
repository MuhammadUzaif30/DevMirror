// Test-only helpers for the auth tests. Nothing here ships: an in-memory
// SessionStore that mirrors the SQL rules of session-store.ts (the gated
// integration test checks the real SQL), fixed fake owner values, and a fake
// clock. The owner values are obviously fake and are never anyone's real
// identifiers.
import type { AuthConfig, OwnerIdentity } from "../src/auth/config.js";
import type { NewSession, SessionStore, StoredSession } from "../src/auth/session-store.js";

export const FAKE_OWNER_EMAIL = "owner@example.test";
export const FAKE_OWNER_GITHUB_ID = "12345678";
export const FAKE_WEB_ORIGIN = "http://localhost:5173";
export const FAKE_OWNER: OwnerIdentity = {
  email: FAKE_OWNER_EMAIL,
  githubId: FAKE_OWNER_GITHUB_ID,
};
export const FAKE_AUTH_CONFIG: AuthConfig = {
  ok: true,
  webOrigin: FAKE_WEB_ORIGIN,
  owner: FAKE_OWNER,
};

export const OWNER_USER_ID = "00000000-0000-4000-8000-000000000001";
export const OTHER_USER_ID = "00000000-0000-4000-8000-000000000002";

export interface MemoryUser {
  id: string;
  displayName: string;
  deletedAt?: Date;
}

export interface MemoryIdentity {
  userId: string;
  provider: "google" | "github";
  providerUserId: string;
  email?: string;
  emailVerified: boolean;
}

export interface MemoryAllowlistRow {
  type: "email" | "github_id";
  identifier: string;
}

interface MemorySessionRow {
  userId: string;
  csrfToken: string;
  createdAt: Date;
  lastSeenAt: Date;
  expiresAt: Date;
}

export interface MemoryAuthDatabase {
  users: MemoryUser[];
  identities: MemoryIdentity[];
  allowlist: MemoryAllowlistRow[];
  /** Keyed by the hex of the session ID's SHA-256. */
  sessions: Map<string, MemorySessionRow>;
}

export function createMemoryDatabase(): MemoryAuthDatabase {
  return { users: [], identities: [], allowlist: [], sessions: new Map() };
}

/** The same rule as effectiveAllowlistSql in session-store.ts. */
export function memoryQualifies(
  database: MemoryAuthDatabase,
  userId: string,
  owner: OwnerIdentity,
): boolean {
  const user = database.users.find((candidate) => candidate.id === userId);

  if (user === undefined || user.deletedAt !== undefined) {
    return false;
  }

  return database.identities.some(
    (identity) =>
      identity.userId === userId &&
      database.allowlist.some(
        (row) =>
          (identity.provider === "google" &&
            identity.emailVerified &&
            row.type === "email" &&
            row.identifier === identity.email &&
            owner.email !== undefined &&
            identity.email === owner.email) ||
          (identity.provider === "github" &&
            row.type === "github_id" &&
            row.identifier === identity.providerUserId &&
            owner.githubId !== undefined &&
            identity.providerUserId === owner.githubId),
      ),
  );
}

export function createMemorySessionStore(database: MemoryAuthDatabase): SessionStore {
  return {
    async createSession(session: NewSession, presentedIdHash, owner) {
      if (presentedIdHash !== undefined) {
        database.sessions.delete(presentedIdHash.toString("hex"));
      }

      if (!memoryQualifies(database, session.userId, owner)) {
        return false;
      }

      database.sessions.set(session.idHash.toString("hex"), {
        userId: session.userId,
        csrfToken: session.csrfToken,
        createdAt: session.now,
        lastSeenAt: session.now,
        expiresAt: session.expiresAt,
      });

      return true;
    },

    async findSession(idHash, owner): Promise<StoredSession | undefined> {
      const row = database.sessions.get(idHash.toString("hex"));

      if (row === undefined) {
        return undefined;
      }

      const user = database.users.find((candidate) => candidate.id === row.userId);

      if (user === undefined) {
        return undefined;
      }

      return {
        userId: row.userId,
        displayName: user.displayName,
        csrfToken: row.csrfToken,
        createdAt: row.createdAt,
        lastSeenAt: row.lastSeenAt,
        expiresAt: row.expiresAt,
        qualifies: memoryQualifies(database, row.userId, owner),
      };
    },

    async touchSession(idHash, now) {
      const row = database.sessions.get(idHash.toString("hex"));

      if (row !== undefined && row.lastSeenAt < now) {
        row.lastSeenAt = now;
      }
    },

    async deleteSession(idHash) {
      database.sessions.delete(idHash.toString("hex"));
    },

    async deleteUserSessions(userId) {
      let removed = 0;

      for (const [key, row] of database.sessions) {
        if (row.userId === userId) {
          database.sessions.delete(key);
          removed += 1;
        }
      }

      return removed;
    },
  };
}

/** A user who qualifies under FAKE_OWNER through a verified Google identity. */
export function addOwnerUser(database: MemoryAuthDatabase): void {
  database.users.push({ id: OWNER_USER_ID, displayName: "Fake Owner" });
  database.identities.push({
    userId: OWNER_USER_ID,
    provider: "google",
    providerUserId: "google-sub-fake-1",
    email: FAKE_OWNER_EMAIL,
    emailVerified: true,
  });
  database.allowlist.push({ type: "email", identifier: FAKE_OWNER_EMAIL });
}

/** A controllable clock. */
export function createFakeClock(start = new Date("2026-12-14T12:00:00.000Z")) {
  let now = start.getTime();

  return {
    now: () => new Date(now),
    advance: (milliseconds: number) => {
      now += milliseconds;
    },
  };
}

/** The value of one named cookie from a Set-Cookie header list. */
export function setCookieHeaders(headers: Record<string, unknown>): string[] {
  const value = headers["set-cookie"];

  if (value === undefined) {
    return [];
  }

  return Array.isArray(value) ? (value as string[]) : [String(value)];
}
