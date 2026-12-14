import { describe, expect, it } from "vitest";
import type { OwnerIdentity } from "../src/auth/config.js";
import {
  SESSION_ABSOLUTE_LIFETIME_MS,
  SESSION_IDLE_TIMEOUT_MS,
  SESSION_TOUCH_INTERVAL_MS,
  createSessionService,
} from "../src/auth/session-service.js";
import {
  FAKE_OWNER,
  FAKE_OWNER_EMAIL,
  FAKE_OWNER_GITHUB_ID,
  OTHER_USER_ID,
  OWNER_USER_ID,
  addOwnerUser,
  createFakeClock,
  createMemoryDatabase,
  createMemorySessionStore,
  type MemoryAuthDatabase,
} from "./auth-test-helpers.js";

function setup(owner: OwnerIdentity = FAKE_OWNER) {
  const database = createMemoryDatabase();
  const clock = createFakeClock();
  const service = createSessionService({
    store: createMemorySessionStore(database),
    owner,
    clock: clock.now,
  });

  return { database, clock, service };
}

function addUser(
  database: MemoryAuthDatabase,
  options: {
    provider: "google" | "github";
    providerUserId: string;
    email?: string;
    emailVerified?: boolean;
    allowlist: { type: "email" | "github_id"; identifier: string };
    deleted?: boolean;
  },
): void {
  database.users.push({
    id: OTHER_USER_ID,
    displayName: "Fake User",
    ...(options.deleted === true ? { deletedAt: new Date(0) } : {}),
  });
  database.identities.push({
    userId: OTHER_USER_ID,
    provider: options.provider,
    providerUserId: options.providerUserId,
    ...(options.email !== undefined ? { email: options.email } : {}),
    emailVerified: options.emailVerified ?? false,
  });
  database.allowlist.push(options.allowlist);
}

describe("createSession refuses and creates nothing unless the user qualifies", () => {
  it("creates a session for the qualifying owner", async () => {
    const { database, service } = setup();
    addOwnerUser(database);

    const created = await service.createSession(OWNER_USER_ID);

    expect(created?.cookieValue).toHaveLength(43);
    expect(created?.csrfToken).toHaveLength(43);
    expect(created?.maxAgeSeconds).toBe(86_400);
    expect(database.sessions.size).toBe(1);
  });

  it("refuses a user with no identity", async () => {
    const { database, service } = setup();
    database.users.push({ id: OTHER_USER_ID, displayName: "No Identity" });
    database.allowlist.push({ type: "email", identifier: FAKE_OWNER_EMAIL });

    expect(await service.createSession(OTHER_USER_ID)).toBeUndefined();
    expect(database.sessions.size).toBe(0);
  });

  it("refuses a Google identity whose email is not verified", async () => {
    const { database, service } = setup();
    addUser(database, {
      provider: "google",
      providerUserId: "google-sub-fake-2",
      email: FAKE_OWNER_EMAIL,
      emailVerified: false,
      allowlist: { type: "email", identifier: FAKE_OWNER_EMAIL },
    });

    expect(await service.createSession(OTHER_USER_ID)).toBeUndefined();
    expect(database.sessions.size).toBe(0);
  });

  it("refuses a GitHub identity whose ID differs from the owner ID", async () => {
    const { database, service } = setup();
    addUser(database, {
      provider: "github",
      providerUserId: "87654321",
      allowlist: { type: "github_id", identifier: "87654321" },
    });

    expect(await service.createSession(OTHER_USER_ID)).toBeUndefined();
    expect(database.sessions.size).toBe(0);
  });

  it("refuses a soft-deleted user", async () => {
    const { database, service } = setup();
    addUser(database, {
      provider: "github",
      providerUserId: FAKE_OWNER_GITHUB_ID,
      allowlist: { type: "github_id", identifier: FAKE_OWNER_GITHUB_ID },
      deleted: true,
    });

    expect(await service.createSession(OTHER_USER_ID)).toBeUndefined();
    expect(database.sessions.size).toBe(0);
  });

  it("cannot even be built when the gate is not configured", () => {
    expect(() =>
      createSessionService({ store: createMemorySessionStore(createMemoryDatabase()), owner: {} }),
    ).toThrow();
  });

  it("refuses an allowlisted owner-matching identity without its allowlist row", async () => {
    const { database, service } = setup();
    addOwnerUser(database);
    database.allowlist = [];

    expect(await service.createSession(OWNER_USER_ID)).toBeUndefined();
    expect(database.sessions.size).toBe(0);
  });

  it("refuses a user ID that is not a UUID", async () => {
    const { service } = setup();

    expect(await service.createSession("1 OR 1=1")).toBeUndefined();
  });
});

describe("owner gate: which identities qualify", () => {
  it("owner email only: a matching verified Google identity qualifies", async () => {
    const { database, service } = setup({ email: FAKE_OWNER_EMAIL });
    addUser(database, {
      provider: "google",
      providerUserId: "google-sub-fake-3",
      email: FAKE_OWNER_EMAIL,
      emailVerified: true,
      allowlist: { type: "email", identifier: FAKE_OWNER_EMAIL },
    });

    expect(await service.createSession(OTHER_USER_ID)).toBeDefined();
  });

  it("owner email only: a GitHub identity does not qualify", async () => {
    const { database, service } = setup({ email: FAKE_OWNER_EMAIL });
    addUser(database, {
      provider: "github",
      providerUserId: FAKE_OWNER_GITHUB_ID,
      email: FAKE_OWNER_EMAIL,
      emailVerified: true,
      allowlist: { type: "github_id", identifier: FAKE_OWNER_GITHUB_ID },
    });
    database.allowlist.push({ type: "email", identifier: FAKE_OWNER_EMAIL });

    expect(await service.createSession(OTHER_USER_ID)).toBeUndefined();
  });

  it("owner GitHub ID only: a matching GitHub identity qualifies", async () => {
    const { database, service } = setup({ githubId: FAKE_OWNER_GITHUB_ID });
    addUser(database, {
      provider: "github",
      providerUserId: FAKE_OWNER_GITHUB_ID,
      allowlist: { type: "github_id", identifier: FAKE_OWNER_GITHUB_ID },
    });

    expect(await service.createSession(OTHER_USER_ID)).toBeDefined();
  });

  it("owner GitHub ID only: a Google identity does not qualify", async () => {
    const { database, service } = setup({ githubId: FAKE_OWNER_GITHUB_ID });
    addUser(database, {
      provider: "google",
      providerUserId: "google-sub-fake-4",
      email: FAKE_OWNER_EMAIL,
      emailVerified: true,
      allowlist: { type: "email", identifier: FAKE_OWNER_EMAIL },
    });

    expect(await service.createSession(OTHER_USER_ID)).toBeUndefined();
  });

  it("compares GitHub IDs as exact strings beyond 2^53", async () => {
    const { database, service } = setup({ githubId: "9007199254740993" });
    addUser(database, {
      provider: "github",
      providerUserId: "9007199254740992",
      allowlist: { type: "github_id", identifier: "9007199254740992" },
    });

    expect(await service.createSession(OTHER_USER_ID)).toBeUndefined();
  });
});

describe("session lifetime and fixation", () => {
  it("a session presented before login is invalid after it (fixation)", async () => {
    const { database, service } = setup();
    addOwnerUser(database);
    const before = await service.createSession(OWNER_USER_ID);
    const after = await service.createSession(OWNER_USER_ID, before?.cookieValue);

    expect(after?.cookieValue).not.toBe(before?.cookieValue);
    expect(await service.resolveSession(before?.cookieValue ?? "")).toBeUndefined();
    expect(await service.resolveSession(after?.cookieValue ?? "")).toBeDefined();
    expect(database.sessions.size).toBe(1);
  });

  it("ends after 2 hours idle, and the row is deleted", async () => {
    const { database, clock, service } = setup();
    addOwnerUser(database);
    const created = await service.createSession(OWNER_USER_ID);
    const value = created?.cookieValue ?? "";

    clock.advance(SESSION_IDLE_TIMEOUT_MS - 1);
    expect(await service.resolveSession(value)).toBeDefined();
    clock.advance(SESSION_IDLE_TIMEOUT_MS);
    expect(await service.resolveSession(value)).toBeUndefined();
    expect(database.sessions.size).toBe(0);
  });

  it("ends 24 hours after sign-in however active it is", async () => {
    const { database, clock, service } = setup();
    addOwnerUser(database);
    const value = (await service.createSession(OWNER_USER_ID))?.cookieValue ?? "";

    // A request every hour keeps it from going idle.
    for (let hour = 1; hour < 24; hour += 1) {
      clock.advance(60 * 60 * 1000);
      expect(await service.resolveSession(value)).toBeDefined();
    }

    clock.advance(SESSION_ABSOLUTE_LIFETIME_MS - 23 * 60 * 60 * 1000);
    expect(await service.resolveSession(value)).toBeUndefined();
    expect(database.sessions.size).toBe(0);
  });

  it("writes last_seen_at at most every 5 minutes", async () => {
    const { database, clock, service } = setup();
    addOwnerUser(database);
    const value = (await service.createSession(OWNER_USER_ID))?.cookieValue ?? "";
    const row = () => [...database.sessions.values()][0];
    const createdAt = row()?.lastSeenAt.getTime();

    clock.advance(SESSION_TOUCH_INTERVAL_MS - 1);
    await service.resolveSession(value);
    expect(row()?.lastSeenAt.getTime()).toBe(createdAt);

    clock.advance(1);
    await service.resolveSession(value);
    expect(row()?.lastSeenAt.getTime()).toBe((createdAt ?? 0) + SESSION_TOUCH_INTERVAL_MS);
  });

  it("allowlist removal ends the session on its next use", async () => {
    const { database, service } = setup();
    addOwnerUser(database);
    const value = (await service.createSession(OWNER_USER_ID))?.cookieValue ?? "";

    database.allowlist = [];
    expect(await service.resolveSession(value)).toBeUndefined();
    expect(database.sessions.size).toBe(0);
  });

  it("revoke-all deletes every session of the user", async () => {
    const { database, service } = setup();
    addOwnerUser(database);
    const first = (await service.createSession(OWNER_USER_ID))?.cookieValue ?? "";
    const second = (await service.createSession(OWNER_USER_ID))?.cookieValue ?? "";
    const session = await service.resolveSession(first);

    expect(database.sessions.size).toBe(2);
    expect(session && (await service.revokeAll(session))).toBe(2);
    expect(await service.resolveSession(second)).toBeUndefined();
  });

  it("stores only the SHA-256 of the session ID, never the cookie value", async () => {
    const { database, service } = setup();
    addOwnerUser(database);
    const value = (await service.createSession(OWNER_USER_ID))?.cookieValue ?? "";
    const id = Buffer.from(value, "base64url");
    const stored = JSON.stringify([...database.sessions.entries()]);

    for (const form of [value, id.toString("hex"), id.toString("base64")]) {
      expect(stored).not.toContain(form);
    }
  });
});
