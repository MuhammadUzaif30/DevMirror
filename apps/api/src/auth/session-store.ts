import type { Pool } from "pg";
import type { OwnerIdentity } from "./config.js";

/**
 * Server-side session records (ADR 0002). Session IDs are stored as SHA-256
 * hashes; the CSRF value is a per-session random value stored in plaintext in
 * the sessions row (useless without the session cookie).
 *
 * Every lookup re-checks, in the same query, that the user is not deleted and
 * still qualifies under the owner-only gate.
 */

export interface StoredSession {
  userId: string;
  displayName: string;
  csrfToken: string;
  createdAt: Date;
  lastSeenAt: Date;
  expiresAt: Date;
  /** The user is not deleted and has an effective allowlist entry now. */
  qualifies: boolean;
}

export interface NewSession {
  idHash: Buffer;
  userId: string;
  csrfToken: string;
  now: Date;
  expiresAt: Date;
}

export interface SessionStore {
  /**
   * In one statement: deletes the presented session (if any), then inserts
   * the new one only if the user qualifies. Returns whether it was created.
   */
  createSession(
    session: NewSession,
    presentedIdHash: Buffer | undefined,
    owner: OwnerIdentity,
  ): Promise<boolean>;
  findSession(idHash: Buffer, owner: OwnerIdentity): Promise<StoredSession | undefined>;
  /** Moves last_seen_at forward (never backwards). */
  touchSession(idHash: Buffer, now: Date): Promise<void>;
  deleteSession(idHash: Buffer): Promise<void>;
  deleteUserSessions(userId: string): Promise<number>;
}

/**
 * SQL that is true when the user ($userColumn) has an effective allowlist
 * entry: a row that matches one of the user's identities AND the configured
 * owner. A Google identity qualifies only by verified email; a GitHub
 * identity only by numeric ID, compared as text (never as a number). Rows
 * that do not match the owner settings are ignored, so a row inserted
 * directly in SQL for anyone else grants nothing. A NULL owner parameter
 * never matches.
 */
export function effectiveAllowlistSql(
  userColumn: string,
  ownerEmailParam: string,
  ownerGithubIdParam: string,
): string {
  return `EXISTS (
    SELECT 1
    FROM auth_identities i
    JOIN access_allowlist a
      ON (
        i.provider = 'google'
        AND i.email_verified
        AND a.identifier_type = 'email'
        AND a.identifier = i.email
        AND i.email = ${ownerEmailParam}::text
      ) OR (
        i.provider = 'github'
        AND a.identifier_type = 'github_id'
        AND a.identifier = i.provider_user_id
        AND i.provider_user_id = ${ownerGithubIdParam}::text
      )
    WHERE i.user_id = ${userColumn}
  )`;
}

interface SessionRow {
  user_id: string;
  display_name: string;
  csrf_token: string;
  created_at: Date;
  last_seen_at: Date;
  expires_at: Date;
  qualifies: boolean;
}

export function createPostgresSessionStore(pool: Pool): SessionStore {
  return {
    async createSession(session, presentedIdHash, owner) {
      const result = await pool.query(
        `WITH removed AS (
           DELETE FROM sessions WHERE id_hash = $6::bytea
         )
         INSERT INTO sessions (id_hash, user_id, csrf_token, created_at, last_seen_at, expires_at)
         SELECT $1, u.id, $3, $4, $4, $5
         FROM users u
         WHERE u.id = $2::uuid
           AND u.deleted_at IS NULL
           AND ${effectiveAllowlistSql("u.id", "$7", "$8")}
         RETURNING 1`,
        [
          session.idHash,
          session.userId,
          session.csrfToken,
          session.now,
          session.expiresAt,
          presentedIdHash ?? null,
          owner.email ?? null,
          owner.githubId ?? null,
        ],
      );

      return result.rowCount === 1;
    },

    async findSession(idHash, owner) {
      const result = await pool.query<SessionRow>(
        `SELECT s.user_id, u.display_name, s.csrf_token, s.created_at, s.last_seen_at,
                s.expires_at,
                (u.deleted_at IS NULL AND ${effectiveAllowlistSql("u.id", "$2", "$3")}) AS qualifies
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.id_hash = $1`,
        [idHash, owner.email ?? null, owner.githubId ?? null],
      );
      const row = result.rows[0];

      return row === undefined
        ? undefined
        : {
            userId: row.user_id,
            displayName: row.display_name,
            csrfToken: row.csrf_token,
            createdAt: row.created_at,
            lastSeenAt: row.last_seen_at,
            expiresAt: row.expires_at,
            qualifies: row.qualifies,
          };
    },

    async touchSession(idHash, now) {
      await pool.query(
        "UPDATE sessions SET last_seen_at = $2 WHERE id_hash = $1 AND last_seen_at < $2",
        [idHash, now],
      );
    },

    async deleteSession(idHash) {
      await pool.query("DELETE FROM sessions WHERE id_hash = $1", [idHash]);
    },

    async deleteUserSessions(userId) {
      const result = await pool.query("DELETE FROM sessions WHERE user_id = $1::uuid", [userId]);

      return result.rowCount ?? 0;
    },
  };
}
