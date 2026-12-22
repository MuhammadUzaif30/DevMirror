// Real PostgreSQL checks of the sign-in SQL (Phase 1c PR2, ADR 0002): the
// oauth_transactions store (cap, single use, sweep on start), the identity
// upsert and auto-link rules, and the periodic sweep. Gated like the other
// PostgreSQL integration tests; CI runs it inside the db-roles container in
// smoke step 23. Every row it writes uses obviously fake identifiers and is removed.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createPostgresIdentityStore, type VerifiedIdentity } from "../src/auth/identity.js";
import {
  OAUTH_TRANSACTION_TTL_MS,
  createPostgresOAuthTransactionStore,
  sweepExpiredAuthRows,
} from "../src/auth/oauth-transactions.js";
import { SESSION_IDLE_TIMEOUT_MS } from "../src/auth/session-service.js";
import { createAdminPool, createRolePool } from "./db-privileges-helpers.js";

const shouldRun = process.env.DEVMIRROR_RUN_POSTGRES_INTEGRATION === "1";

function sha256(value: Buffer | string): Buffer {
  return createHash("sha256").update(value).digest();
}

describe.skipIf(!shouldRun)("sign-in SQL on PostgreSQL", () => {
  // The code under test runs as devmirror_api; the superuser pool only writes
  // allowlist rows and removes test rows.
  let pool: Pool;
  let admin: Pool;
  const transactionIds: Buffer[] = [];
  const providerUserIds: string[] = [];
  const userIds: string[] = [];

  beforeAll(() => {
    pool = createRolePool("api");
    admin = createAdminPool();
  });

  afterEach(async () => {
    await pool.query("DELETE FROM oauth_transactions WHERE id_hash = ANY($1::bytea[])", [
      transactionIds.splice(0),
    ]);
    const owners = await pool.query<{ user_id: string }>(
      "SELECT user_id FROM auth_identities WHERE provider_user_id = ANY($1::text[])",
      [providerUserIds.splice(0)],
    );
    await admin.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [
      [...owners.rows.map((row) => row.user_id), ...userIds.splice(0)],
    ]);
  });

  afterAll(async () => {
    await Promise.all([pool.end(), admin.end()]);
  });

  function newTransaction(now: Date, provider: "google" | "github" = "google") {
    const idHash = sha256(randomBytes(32));
    transactionIds.push(idHash);

    return {
      idHash,
      stateHash: sha256(randomBytes(32).toString("base64url")),
      codeVerifier: randomBytes(32).toString("base64url"),
      nonce: provider === "google" ? randomBytes(32).toString("base64url") : undefined,
      provider,
      now,
    };
  }

  it("creates, then consumes a transaction exactly once (DELETE ... RETURNING)", async () => {
    const store = createPostgresOAuthTransactionStore(pool);
    const now = new Date();
    const transaction = newTransaction(now);

    expect(await store.create(transaction, 1_000_000)).toBe(true);
    const consumed = await store.consume(transaction.idHash);

    expect(consumed).toEqual({
      stateHash: transaction.stateHash,
      codeVerifier: transaction.codeVerifier,
      nonce: transaction.nonce,
      provider: "google",
      intent: "sign-in",
      expiresAt: new Date(now.getTime() + OAUTH_TRANSACTION_TTL_MS),
    });
    expect(await store.consume(transaction.idHash)).toBeUndefined();
  });

  it("two concurrent consumes: exactly one gets the row", async () => {
    const store = createPostgresOAuthTransactionStore(pool);
    const transaction = newTransaction(new Date(), "github");
    await store.create(transaction, 1_000_000);

    const results = await Promise.all([
      store.consume(transaction.idHash),
      store.consume(transaction.idHash),
    ]);

    expect(results.filter((result) => result !== undefined)).toHaveLength(1);
  });

  it("refuses above the cap of unexpired rows, and sweeps expired rows on create", async () => {
    const store = createPostgresOAuthTransactionStore(pool);
    const now = new Date();
    const live = Number(
      (await pool.query("SELECT count(*) FROM oauth_transactions WHERE expires_at > $1", [now]))
        .rows[0].count,
    );
    const cap = live + 2;

    expect(await store.create(newTransaction(now), cap)).toBe(true);
    expect(await store.create(newTransaction(now), cap)).toBe(true);
    expect(await store.create(newTransaction(now), cap)).toBe(false);

    // 10 minutes later the two have expired: the next create removes them first.
    const later = new Date(now.getTime() + OAUTH_TRANSACTION_TTL_MS);
    const next = newTransaction(later);
    expect(await store.create(next, cap)).toBe(true);
    const remaining = await pool.query(
      "SELECT count(*) FROM oauth_transactions WHERE id_hash = ANY($1::bytea[])",
      [transactionIds],
    );
    expect(Number(remaining.rows[0].count)).toBe(1);
  });

  it("stores no state or verifier in the clear beyond the verifier itself, and the stored state is a hash", async () => {
    const store = createPostgresOAuthTransactionStore(pool);
    const transaction = newTransaction(new Date());
    await store.create(transaction, 1_000_000);
    const row = await pool.query(
      "SELECT state_hash, octet_length(id_hash) AS id_length FROM oauth_transactions WHERE id_hash = $1",
      [transaction.idHash],
    );

    expect(row.rows[0].state_hash.equals(transaction.stateHash)).toBe(true);
    expect(row.rows[0].id_length).toBe(32);
  });

  describe("identity upsert", () => {
    function identity(overrides: Partial<VerifiedIdentity> = {}): VerifiedIdentity {
      const value: VerifiedIdentity = {
        provider: "google",
        providerUserId: `it-sub-${randomUUID()}`,
        email: `it-${randomUUID()}@example.test`,
        emailVerified: true,
        displayName: "Integration Test",
        ...overrides,
      };
      providerUserIds.push(value.providerUserId);
      return value;
    }

    it("creates one user and identity, and finds them again", async () => {
      const store = createPostgresIdentityStore(pool);
      const google = identity();
      const first = await store.upsertIdentity(google);
      const second = await store.upsertIdentity(google);

      expect(second).toBe(first);
      const rows = await pool.query("SELECT email, display_name FROM users WHERE id = $1", [first]);
      expect(rows.rows).toEqual([{ email: google.email, display_name: "Integration Test" }]);
    });

    it("auto-links a verified identity to the one user with the same verified email", async () => {
      const store = createPostgresIdentityStore(pool);
      const google = identity();
      const github = identity({
        provider: "github",
        providerUserId: String(900_000_000 + Math.floor(Math.random() * 1e8)),
        email: google.email,
      });

      expect(await store.upsertIdentity(github)).toBe(await store.upsertIdentity(google));
    });

    it("does not link when either side is unverified", async () => {
      const store = createPostgresIdentityStore(pool);
      const email = `it-${randomUUID()}@example.test`;
      const unverified = identity({ email, emailVerified: false });
      const verifiedGitHub = identity({
        provider: "github",
        providerUserId: String(800_000_000 + Math.floor(Math.random() * 1e8)),
        email,
      });

      expect(await store.upsertIdentity(verifiedGitHub)).not.toBe(
        await store.upsertIdentity(unverified),
      );

      const verifiedGoogle = identity({ email: `it-${randomUUID()}@example.test` });
      const noEmailGitHub = identity({
        provider: "github",
        providerUserId: String(700_000_000 + Math.floor(Math.random() * 1e8)),
        email: verifiedGoogle.email,
        emailVerified: false,
      });

      expect(await store.upsertIdentity(noEmailGitHub)).not.toBe(
        await store.upsertIdentity(verifiedGoogle),
      );
    });

    it("does not link to a soft-deleted user", async () => {
      const store = createPostgresIdentityStore(pool);
      const google = identity();
      const deletedUser = await store.upsertIdentity(google);
      await pool.query("UPDATE users SET deleted_at = now() WHERE id = $1", [deletedUser]);
      const github = identity({
        provider: "github",
        providerUserId: String(600_000_000 + Math.floor(Math.random() * 1e8)),
        email: google.email,
      });

      expect(await store.upsertIdentity(github)).not.toBe(deletedUser);
    });

    it("concurrent first sign-ins of one identity end with one identity row", async () => {
      const store = createPostgresIdentityStore(pool);
      const google = identity();
      const [a, b] = await Promise.all([
        store.upsertIdentity(google),
        store.upsertIdentity(google),
      ]);
      const rows = await pool.query(
        "SELECT user_id FROM auth_identities WHERE provider_user_id = $1",
        [google.providerUserId],
      );

      expect(rows.rows).toEqual([{ user_id: a }]);
      expect(b).toBe(a);
      // A user created by the losing transaction was rolled back, not left behind.
      const orphans = await pool.query(
        "SELECT count(*) FROM users u WHERE u.display_name = 'Integration Test' AND NOT EXISTS (SELECT 1 FROM auth_identities i WHERE i.user_id = u.id)",
      );
      expect(Number(orphans.rows[0].count)).toBe(0);
    });

    it("checks the allowlist by exact type and identifier", async () => {
      const store = createPostgresIdentityStore(pool);
      const value = `it-${randomUUID()}@example.test`;

      expect(await store.allowlistHas("email", value)).toBe(false);
      await admin.query(
        "INSERT INTO access_allowlist (identifier_type, identifier, added_by) VALUES ('email', $1, 'auth-integration-test')",
        [value],
      );
      expect(await store.allowlistHas("email", value)).toBe(true);
      expect(await store.allowlistHas("github_id", value)).toBe(false);
      await admin.query("DELETE FROM access_allowlist WHERE identifier = $1", [value]);
    });
  });

  it("the sweep deletes expired and idle sessions and expired transactions, and keeps live ones", async () => {
    const now = new Date();
    const userId = randomUUID();
    userIds.push(userId);
    await pool.query("INSERT INTO users (id, display_name) VALUES ($1, 'Sweep Test')", [userId]);
    const session = async (createdAt: Date, lastSeenAt: Date, expiresAt: Date) => {
      const idHash = sha256(randomBytes(32));
      await pool.query(
        "INSERT INTO sessions (id_hash, user_id, csrf_token, created_at, last_seen_at, expires_at) VALUES ($1, $2, $3, $4, $5, $6)",
        [idHash, userId, randomBytes(32).toString("base64url"), createdAt, lastSeenAt, expiresAt],
      );
      return idHash;
    };
    const hour = 60 * 60 * 1000;
    const live = await session(
      new Date(now.getTime() - hour),
      new Date(now.getTime() - 60_000),
      new Date(now.getTime() + hour),
    );
    await session(
      new Date(now.getTime() - 25 * hour),
      new Date(now.getTime() - 60_000),
      new Date(now.getTime() - hour),
    );
    await session(
      new Date(now.getTime() - 3 * hour),
      new Date(now.getTime() - SESSION_IDLE_TIMEOUT_MS - 1000),
      new Date(now.getTime() + hour),
    );

    const store = createPostgresOAuthTransactionStore(pool);
    const expired = newTransaction(new Date(now.getTime() - OAUTH_TRANSACTION_TTL_MS - 1000));
    const fresh = newTransaction(now);
    await store.create(expired, 1_000_000);
    await store.create(fresh, 1_000_000);

    const removed = await sweepExpiredAuthRows(pool, now);

    expect(removed.sessions).toBeGreaterThanOrEqual(2);
    const sessions = await pool.query("SELECT id_hash FROM sessions WHERE user_id = $1", [userId]);
    expect(sessions.rows.map((row) => (row.id_hash as Buffer).toString("hex"))).toEqual([
      live.toString("hex"),
    ]);
    const transactions = await pool.query(
      "SELECT id_hash FROM oauth_transactions WHERE id_hash = ANY($1::bytea[])",
      [[expired.idHash, fresh.idHash]],
    );
    expect(transactions.rows.map((row) => (row.id_hash as Buffer).toString("hex"))).toEqual([
      fresh.idHash.toString("hex"),
    ]);
  });
});
