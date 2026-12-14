import type { Pool, PoolClient } from "pg";
import type { OwnerIdentity } from "./config.js";

/**
 * Provider identities and the owner-only gate at sign-in (ADR 0002).
 *
 * Qualification is decided BEFORE any row is written: a Google identity
 * qualifies only with a provider-verified email equal to the owner email, a
 * GitHub identity only with a numeric ID equal to the owner GitHub ID
 * (compared as decimal text), and in both cases the matching allowlist row
 * must exist. A refused sign-in writes nothing.
 */

export interface VerifiedIdentity {
  provider: "google" | "github";
  /** Google `sub`; GitHub numeric user ID as canonical decimal text. */
  providerUserId: string;
  /** Lowercase; for GitHub only the primary verified email, else undefined. */
  email: string | undefined;
  emailVerified: boolean;
  displayName: string;
}

const GITHUB_ID = /^[1-9][0-9]{0,19}$/;

/** The identity matches the configured owner (before the allowlist check). */
export function matchesOwner(identity: VerifiedIdentity, owner: OwnerIdentity): boolean {
  if (identity.provider === "google") {
    return (
      identity.emailVerified &&
      identity.email !== undefined &&
      owner.email !== undefined &&
      identity.email === owner.email
    );
  }

  return (
    GITHUB_ID.test(identity.providerUserId) &&
    owner.githubId !== undefined &&
    identity.providerUserId === owner.githubId
  );
}

/** The allowlist row an identity needs (type and identifier). */
export function allowlistKey(
  identity: VerifiedIdentity,
): ["email" | "github_id", string] | undefined {
  if (identity.provider === "google") {
    return identity.email === undefined ? undefined : ["email", identity.email];
  }

  return ["github_id", identity.providerUserId];
}

export interface IdentityStore {
  allowlistHas(type: "email" | "github_id", identifier: string): Promise<boolean>;
  /**
   * In one transaction: finds the user of this identity, or links it to the
   * one user who already has an identity with the same provider-verified email
   * (only when this identity's email is verified too), or creates a user.
   * Returns the user ID.
   */
  upsertIdentity(identity: VerifiedIdentity): Promise<string>;
}

async function inTransaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export function createPostgresIdentityStore(pool: Pool): IdentityStore {
  async function upsertOnce(identity: VerifiedIdentity): Promise<string | undefined> {
    return inTransaction(pool, async (client) => {
      const existing = await client.query<{ user_id: string }>(
        `SELECT user_id FROM auth_identities
         WHERE provider = $1 AND provider_user_id = $2
         FOR UPDATE`,
        [identity.provider, identity.providerUserId],
      );
      const existingUser = existing.rows[0]?.user_id;

      if (existingUser !== undefined) {
        await client.query(
          `UPDATE auth_identities SET email = $3, email_verified = $4
           WHERE provider = $1 AND provider_user_id = $2`,
          [
            identity.provider,
            identity.providerUserId,
            identity.email ?? null,
            identity.emailVerified,
          ],
        );
        return existingUser;
      }

      let userId: string | undefined;

      // Auto-link only when BOTH sides are provider-verified and exactly one
      // (not deleted) user matches.
      if (identity.emailVerified && identity.email !== undefined) {
        const candidates = await client.query<{ user_id: string }>(
          `SELECT DISTINCT i.user_id
           FROM auth_identities i
           JOIN users u ON u.id = i.user_id
           WHERE i.email = $1 AND i.email_verified AND u.deleted_at IS NULL`,
          [identity.email],
        );

        if (candidates.rows.length === 1) {
          userId = candidates.rows[0]?.user_id;
        }
      }

      if (userId === undefined) {
        const created = await client.query<{ id: string }>(
          "INSERT INTO users (email, display_name) VALUES ($1, $2) RETURNING id",
          [identity.emailVerified ? (identity.email ?? null) : null, identity.displayName],
        );
        userId = created.rows[0]?.id;
      }

      const inserted = await client.query(
        `INSERT INTO auth_identities (user_id, provider, provider_user_id, email, email_verified)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (provider, provider_user_id) DO NOTHING`,
        [
          userId,
          identity.provider,
          identity.providerUserId,
          identity.email ?? null,
          identity.emailVerified,
        ],
      );

      if (inserted.rowCount !== 1) {
        // A concurrent sign-in created it first: roll back and retry once.
        throw new ConcurrentIdentityInsert();
      }

      return userId;
    }).catch((error: unknown) => {
      if (error instanceof ConcurrentIdentityInsert) {
        return undefined;
      }

      throw error;
    });
  }

  return {
    async allowlistHas(type, identifier) {
      const result = await pool.query(
        "SELECT 1 FROM access_allowlist WHERE identifier_type = $1 AND identifier = $2",
        [type, identifier],
      );

      return result.rowCount === 1;
    },

    async upsertIdentity(identity) {
      const userId = (await upsertOnce(identity)) ?? (await upsertOnce(identity));

      if (userId === undefined) {
        throw new Error("Could not record the sign-in identity.");
      }

      return userId;
    },
  };
}

class ConcurrentIdentityInsert extends Error {
  constructor() {
    super("The identity was created concurrently.");
    this.name = "ConcurrentIdentityInsert";
  }
}

/**
 * The owner gate at sign-in: matches the owner AND the allowlist row exists.
 * Checked before anything is written.
 */
export async function qualifiesForSignIn(
  identity: VerifiedIdentity,
  owner: OwnerIdentity,
  store: Pick<IdentityStore, "allowlistHas">,
): Promise<boolean> {
  const key = allowlistKey(identity);

  return matchesOwner(identity, owner) && key !== undefined && (await store.allowlistHas(...key));
}
