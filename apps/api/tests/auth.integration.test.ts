// Real PostgreSQL checks of the auth tables and session SQL (Phase 1c, ADR
// 0002). Gated like the other PostgreSQL integration tests; CI runs it inside
// the db-roles container in smoke step 23, after the migrations. Every row it
// writes uses obviously fake identifiers and is removed afterwards.
//
// With DEVMIRROR_AUTH_LIVE_URL set (step 23: http://api:4000), it also
// drives the running API with a session created through the service, so the
// cookie value never leaves this process (never printed, never in argv).
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { type OwnerIdentity } from "../src/auth/config.js";
import {
  SESSION_ABSOLUTE_LIFETIME_MS,
  SESSION_IDLE_TIMEOUT_MS,
  createSessionService,
} from "../src/auth/session-service.js";
import { createPostgresSessionStore } from "../src/auth/session-store.js";
import {
  FAKE_OWNER,
  FAKE_OWNER_EMAIL,
  FAKE_OWNER_GITHUB_ID,
  FAKE_WEB_ORIGIN,
} from "./auth-test-helpers.js";
import { createAdminPool, createRolePool } from "./db-privileges-helpers.js";

const shouldRun = process.env.DEVMIRROR_RUN_POSTGRES_INTEGRATION === "1";
const liveUrl = process.env.DEVMIRROR_AUTH_LIVE_URL?.trim() ?? "";

// The exact column set of every auth table. A new column (for example a
// provider token) fails this test until it is reviewed and listed here.
const EXPECTED_COLUMNS: Record<string, string[]> = {
  access_allowlist: ["added_by", "created_at", "id", "identifier", "identifier_type"],
  auth_identities: [
    "created_at",
    "email",
    "email_verified",
    "id",
    "provider",
    "provider_user_id",
    "user_id",
  ],
  oauth_transactions: [
    "code_verifier",
    "created_at",
    "expires_at",
    "id_hash",
    "intent",
    "nonce",
    "provider",
    "state_hash",
  ],
  sessions: ["created_at", "csrf_token", "expires_at", "id_hash", "last_seen_at", "user_id"],
  users: ["created_at", "deleted_at", "display_name", "email", "id", "updated_at"],
};

describe.skipIf(!shouldRun)("auth tables and sessions on PostgreSQL", () => {
  // The code under test runs as devmirror_api, exactly as the API does. The
  // superuser pool only writes allowlist rows and removes test rows.
  let pool: Pool;
  let admin: Pool;
  const createdUsers: string[] = [];
  const createdAllowlist: Array<[string, string]> = [];

  beforeAll(() => {
    pool = createRolePool("api");
    admin = createAdminPool();
  });

  afterEach(async () => {
    // Users cascade to identities and sessions.
    await admin.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [createdUsers.splice(0)]);
    for (const [type, identifier] of createdAllowlist.splice(0)) {
      await admin.query(
        "DELETE FROM access_allowlist WHERE identifier_type = $1 AND identifier = $2 AND added_by = 'auth-integration-test'",
        [type, identifier],
      );
    }
  });

  afterAll(async () => {
    await Promise.all([pool.end(), admin.end()]);
  });

  async function addUser(options: {
    provider: "google" | "github";
    providerUserId: string;
    email?: string;
    emailVerified?: boolean;
    allowlist?: { type: "email" | "github_id"; identifier: string };
    deleted?: boolean;
  }): Promise<string> {
    const userId = randomUUID();
    createdUsers.push(userId);
    await pool.query(
      "INSERT INTO users (id, display_name, deleted_at) VALUES ($1, 'Fake Test User', $2)",
      [userId, options.deleted === true ? new Date() : null],
    );
    await pool.query(
      `INSERT INTO auth_identities (user_id, provider, provider_user_id, email, email_verified)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        userId,
        options.provider,
        options.providerUserId,
        options.email ?? null,
        options.emailVerified ?? false,
      ],
    );

    if (options.allowlist !== undefined) {
      const inserted = await admin.query(
        `INSERT INTO access_allowlist (identifier_type, identifier, added_by)
         VALUES ($1, $2, 'auth-integration-test') ON CONFLICT DO NOTHING`,
        [options.allowlist.type, options.allowlist.identifier],
      );
      if (inserted.rowCount === 1) {
        createdAllowlist.push([options.allowlist.type, options.allowlist.identifier]);
      }
    }

    return userId;
  }

  function service(owner: OwnerIdentity = FAKE_OWNER, now = () => new Date()) {
    return createSessionService({ store: createPostgresSessionStore(pool), owner, clock: now });
  }

  async function sessionCount(userId: string): Promise<number> {
    const result = await pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM sessions WHERE user_id = $1",
      [userId],
    );
    return Number(result.rows[0]?.count);
  }

  const ownerGoogle = () =>
    addUser({
      provider: "google",
      providerUserId: `google-sub-${randomUUID()}`,
      email: FAKE_OWNER_EMAIL,
      emailVerified: true,
      allowlist: { type: "email", identifier: FAKE_OWNER_EMAIL },
    });

  it("each auth table has exactly the reviewed columns (no token column)", async () => {
    const result = await pool.query<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = ANY($1::text[])
       ORDER BY table_name, column_name`,
      [Object.keys(EXPECTED_COLUMNS)],
    );
    const actual: Record<string, string[]> = {};
    for (const row of result.rows) {
      (actual[row.table_name] ??= []).push(row.column_name);
    }

    expect(actual).toEqual(EXPECTED_COLUMNS);
  });

  it("the constraints refuse malformed identifiers", async () => {
    const userId = await ownerGoogle();

    await expect(
      pool.query(
        "INSERT INTO auth_identities (user_id, provider, provider_user_id) VALUES ($1, 'github', '0123')",
        [userId],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      admin.query(
        "INSERT INTO access_allowlist (identifier_type, identifier, added_by) VALUES ('email', 'Upper@Example.test', 'auth-integration-test')",
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      pool.query(
        "INSERT INTO sessions (id_hash, user_id, csrf_token, created_at, last_seen_at, expires_at) VALUES ('\\x00', $1, $2, now(), now(), now() + interval '1 hour')",
        [userId, "c".repeat(43)],
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("creates a session for the qualifying owner and stores only hashes", async () => {
    const userId = await ownerGoogle();
    const created = await service().createSession(userId);

    expect(created).toBeDefined();
    const value = created?.cookieValue ?? "";
    const id = Buffer.from(value, "base64url");
    const dump = await pool.query<{ row: string }>(
      `SELECT row_to_json(t)::text AS row FROM sessions t
       UNION ALL SELECT row_to_json(t)::text FROM users t
       UNION ALL SELECT row_to_json(t)::text FROM auth_identities t
       UNION ALL SELECT row_to_json(t)::text FROM access_allowlist t
       UNION ALL SELECT row_to_json(t)::text FROM oauth_transactions t`,
    );
    const text = dump.rows.map((row) => row.row).join("\n");

    expect(text).toContain(created?.csrfToken ?? "missing");
    for (const form of [
      value,
      id.toString("hex"),
      id.toString("base64"),
      id.toString("base64url"),
    ]) {
      expect(text).not.toContain(form);
    }
  });

  it.each([
    ["a user with no identity", "none"],
    ["a Google identity with an unverified email", "unverified"],
    ["a GitHub identity whose ID differs from the owner's", "other-github"],
    ["a soft-deleted user", "deleted"],
    ["a non-owner row inserted directly in SQL", "sql-row"],
  ])("createSession refuses %s and creates nothing", async (_label, kind) => {
    let userId: string;

    switch (kind) {
      case "none":
        userId = randomUUID();
        createdUsers.push(userId);
        await pool.query("INSERT INTO users (id, display_name) VALUES ($1, 'Fake')", [userId]);
        break;
      case "unverified":
        userId = await addUser({
          provider: "google",
          providerUserId: `google-sub-${randomUUID()}`,
          email: FAKE_OWNER_EMAIL,
          emailVerified: false,
          allowlist: { type: "email", identifier: FAKE_OWNER_EMAIL },
        });
        break;
      case "other-github":
        userId = await addUser({
          provider: "github",
          providerUserId: "87654321",
          allowlist: { type: "github_id", identifier: "87654321" },
        });
        break;
      case "deleted":
        userId = await addUser({
          provider: "github",
          providerUserId: FAKE_OWNER_GITHUB_ID,
          allowlist: { type: "github_id", identifier: FAKE_OWNER_GITHUB_ID },
          deleted: true,
        });
        break;
      default:
        userId = await addUser({
          provider: "google",
          providerUserId: `google-sub-${randomUUID()}`,
          email: "intruder@example.test",
          emailVerified: true,
          allowlist: { type: "email", identifier: "intruder@example.test" },
        });
    }

    expect(await service().createSession(userId)).toBeUndefined();
    expect(await sessionCount(userId)).toBe(0);
  });

  it("a session row for a non-owner inserted directly in SQL is ignored and deleted", async () => {
    const userId = await addUser({
      provider: "google",
      providerUserId: `google-sub-${randomUUID()}`,
      email: "intruder@example.test",
      emailVerified: true,
      allowlist: { type: "email", identifier: "intruder@example.test" },
    });
    const id = Buffer.alloc(32, 7);
    const { createHash } = await import("node:crypto");
    await pool.query(
      `INSERT INTO sessions (id_hash, user_id, csrf_token, created_at, last_seen_at, expires_at)
       VALUES ($1, $2, $3, now(), now(), now() + interval '1 hour')`,
      [createHash("sha256").update(id).digest(), userId, "c".repeat(43)],
    );

    expect(await service().resolveSession(id.toString("base64url"))).toBeUndefined();
    expect(await sessionCount(userId)).toBe(0);
  });

  it("owner email only: Google qualifies, GitHub does not", async () => {
    const google = await ownerGoogle();
    const github = await addUser({
      provider: "github",
      providerUserId: FAKE_OWNER_GITHUB_ID,
      email: FAKE_OWNER_EMAIL,
      emailVerified: true,
      allowlist: { type: "github_id", identifier: FAKE_OWNER_GITHUB_ID },
    });
    const emailOnly = service({ email: FAKE_OWNER_EMAIL });

    expect(await emailOnly.createSession(google)).toBeDefined();
    expect(await emailOnly.createSession(github)).toBeUndefined();
  });

  it("owner GitHub ID only: GitHub qualifies, Google does not; IDs compare as text", async () => {
    const google = await ownerGoogle();
    const github = await addUser({
      provider: "github",
      providerUserId: FAKE_OWNER_GITHUB_ID,
      allowlist: { type: "github_id", identifier: FAKE_OWNER_GITHUB_ID },
    });
    const nearMiss = await addUser({
      provider: "github",
      providerUserId: "9007199254740992",
      allowlist: { type: "github_id", identifier: "9007199254740992" },
    });

    expect(await service({ githubId: FAKE_OWNER_GITHUB_ID }).createSession(github)).toBeDefined();
    expect(await service({ githubId: FAKE_OWNER_GITHUB_ID }).createSession(google)).toBeUndefined();
    expect(await service({ githubId: "9007199254740993" }).createSession(nearMiss)).toBeUndefined();
  });

  it("fixation: a session presented at login is deleted", async () => {
    const userId = await ownerGoogle();
    const sessions = service();
    const before = await sessions.createSession(userId);
    const after = await sessions.createSession(userId, before?.cookieValue);

    expect(await sessions.resolveSession(before?.cookieValue ?? "")).toBeUndefined();
    expect(await sessions.resolveSession(after?.cookieValue ?? "")).toBeDefined();
    expect(await sessionCount(userId)).toBe(1);
  });

  it("idle and absolute expiry with a fake clock; expired rows are deleted", async () => {
    const userId = await ownerGoogle();
    let now = Date.now();
    const sessions = service(FAKE_OWNER, () => new Date(now));
    const idle = (await sessions.createSession(userId))?.cookieValue ?? "";

    now += SESSION_IDLE_TIMEOUT_MS;
    expect(await sessions.resolveSession(idle)).toBeUndefined();

    const absolute = (await sessions.createSession(userId))?.cookieValue ?? "";
    for (let hour = 1; hour < 24; hour += 1) {
      now += 60 * 60 * 1000;
      expect(await sessions.resolveSession(absolute)).toBeDefined();
    }
    now += SESSION_ABSOLUTE_LIFETIME_MS - 23 * 60 * 60 * 1000;
    expect(await sessions.resolveSession(absolute)).toBeUndefined();
    expect(await sessionCount(userId)).toBe(0);
  });

  it("allowlist removal and soft delete end a live session", async () => {
    const userId = await ownerGoogle();
    const sessions = service();
    const first = (await sessions.createSession(userId))?.cookieValue ?? "";

    await admin.query(
      "DELETE FROM access_allowlist WHERE identifier_type = 'email' AND identifier = $1",
      [FAKE_OWNER_EMAIL],
    );
    expect(await sessions.resolveSession(first)).toBeUndefined();

    await admin.query(
      "INSERT INTO access_allowlist (identifier_type, identifier, added_by) VALUES ('email', $1, 'auth-integration-test') ON CONFLICT DO NOTHING",
      [FAKE_OWNER_EMAIL],
    );
    createdAllowlist.push(["email", FAKE_OWNER_EMAIL]);
    const second = (await sessions.createSession(userId))?.cookieValue ?? "";
    await pool.query("UPDATE users SET deleted_at = now() WHERE id = $1", [userId]);
    expect(await sessions.resolveSession(second)).toBeUndefined();
    expect(await sessionCount(userId)).toBe(0);
  });

  it("revoke-all deletes every session of the user only", async () => {
    const userId = await ownerGoogle();
    const other = await addUser({
      provider: "github",
      providerUserId: FAKE_OWNER_GITHUB_ID,
      allowlist: { type: "github_id", identifier: FAKE_OWNER_GITHUB_ID },
    });
    const sessions = service();
    const first = (await sessions.createSession(userId))?.cookieValue ?? "";
    await sessions.createSession(userId);
    const kept = (await sessions.createSession(other))?.cookieValue ?? "";
    const active = await sessions.resolveSession(first);

    expect(active && (await sessions.revokeAll(active))).toBe(2);
    expect(await sessionCount(userId)).toBe(0);
    expect(await sessions.resolveSession(kept)).toBeDefined();
  });

  describe.skipIf(liveUrl === "")("against the running API", () => {
    const CLEAR = "__Host-dm_session=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Strict";

    async function me(cookie: string) {
      return fetch(`${liveUrl}/api/v1/auth/me`, { headers: { Cookie: cookie } });
    }

    function post(path: string, cookie: string, csrf: string, origin = FAKE_WEB_ORIGIN) {
      return fetch(`${liveUrl}${path}`, {
        method: "POST",
        headers: {
          Cookie: cookie,
          Origin: origin,
          "Sec-Fetch-Site": "same-origin",
          "X-CSRF-Token": csrf,
          "Content-Type": "application/json",
        },
        body: "{}",
      });
    }

    it("me, CSRF refusal, logout with the clearing cookie, then 401", async () => {
      const userId = await ownerGoogle();
      const created = await service().createSession(userId);
      const cookie = `__Host-dm_session=${created?.cookieValue ?? ""}`;
      const csrf = created?.csrfToken ?? "";

      const meResponse = await me(cookie);
      expect(meResponse.status).toBe(200);
      expect(await meResponse.json()).toEqual({
        user: { id: userId, displayName: "Fake Test User" },
        csrfToken: csrf,
      });

      expect((await post("/api/v1/auth/logout", cookie, "x".repeat(43))).status).toBe(403);
      expect(
        (await post("/api/v1/auth/logout", cookie, csrf, "https://attacker.example.test")).status,
      ).toBe(403);
      expect((await me(cookie)).status).toBe(200);

      const logout = await post("/api/v1/auth/logout", cookie, csrf);
      expect(logout.status).toBe(204);
      expect(logout.headers.getSetCookie()).toEqual([CLEAR]);
      expect(await sessionCount(userId)).toBe(0);

      const after = await me(cookie);
      expect(after.status).toBe(401);
      expect(after.headers.getSetCookie()).toEqual([CLEAR]);
    });

    it("revoke-all ends the other session and clears this browser's cookie", async () => {
      const userId = await ownerGoogle();
      const sessions = service();
      const first = await sessions.createSession(userId);
      const second = await sessions.createSession(userId);
      const cookie = `__Host-dm_session=${first?.cookieValue ?? ""}`;
      const otherCookie = `__Host-dm_session=${second?.cookieValue ?? ""}`;

      const revoke = await post("/api/v1/auth/sessions/revoke-all", cookie, first?.csrfToken ?? "");
      expect(revoke.status).toBe(204);
      expect(revoke.headers.getSetCookie()).toEqual([CLEAR]);
      expect((await me(otherCookie)).status).toBe(401);
      expect(await sessionCount(userId)).toBe(0);
    });
  });
});
