import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { loadAuthConfig } from "../src/auth/config.js";
import { createSessionService } from "../src/auth/session-service.js";
import {
  FAKE_AUTH_CONFIG,
  FAKE_OWNER,
  FAKE_WEB_ORIGIN,
  OWNER_USER_ID,
  addOwnerUser,
  createFakeClock,
  createMemoryDatabase,
  createMemorySessionStore,
  setCookieHeaders,
} from "./auth-test-helpers.js";

const CLEAR_COOKIE = "__Host-dm_session=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Strict";
const probes = { probePostgres: async () => undefined, probeRedis: async () => undefined };

async function setup() {
  const database = createMemoryDatabase();
  const clock = createFakeClock();
  addOwnerUser(database);
  const sessions = createSessionService({
    store: createMemorySessionStore(database),
    owner: FAKE_OWNER,
    clock: clock.now,
  });
  const app = createApp({ ...probes, auth: { config: FAKE_AUTH_CONFIG, sessions } });
  const created = await sessions.createSession(OWNER_USER_ID);

  if (created === undefined) {
    throw new Error("test setup: the fake owner did not qualify");
  }

  return {
    app,
    database,
    clock,
    sessions,
    cookie: `__Host-dm_session=${created.cookieValue}`,
    csrf: created.csrfToken,
  };
}

/** A correct state-changing request: same origin, CSRF header, JSON body. */
function post(
  app: ReturnType<typeof createApp>,
  path: string,
  cookie: string,
  csrf: string,
  overrides: Record<string, string | undefined> = {},
) {
  const headers: Record<string, string | undefined> = {
    Cookie: cookie,
    Origin: FAKE_WEB_ORIGIN,
    "Sec-Fetch-Site": "same-origin",
    "X-CSRF-Token": csrf,
    "Content-Type": "application/json",
    ...overrides,
  };
  let pending = request(app).post(path);

  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined) {
      pending = pending.set(name, value);
    }
  }

  return pending.send(headers["Content-Type"] === "application/json" ? "{}" : "x");
}

describe("fail closed: the owner-only gate", () => {
  it.each([
    ["no auth dependency", undefined],
    ["an invalid configuration", { config: loadAuthConfig({}) }],
  ])("answers 503 AUTH_NOT_CONFIGURED on every auth route with %s", async (_label, auth) => {
    const app = createApp({ ...probes, ...(auth === undefined ? {} : { auth }) });

    for (const pending of [
      request(app).get("/api/v1/auth/me"),
      request(app).post("/api/v1/auth/logout").set("Origin", FAKE_WEB_ORIGIN),
      request(app).post("/api/v1/auth/sessions/revoke-all"),
    ]) {
      const response = await pending;
      expect(response.status).toBe(503);
      expect(response.body).toEqual({ error: { code: "AUTH_NOT_CONFIGURED" } });
      expect(setCookieHeaders(response.headers)).toEqual([]);
    }

    expect((await request(app).get("/api/v1/health")).status).toBe(200);
    expect((await request(app).get("/api/v1/ready")).status).toBe(200);
  });
});

describe("GET /api/v1/auth/me", () => {
  it("returns the user and the CSRF value for a live session, not cached", async () => {
    const { app, cookie, csrf } = await setup();
    const response = await request(app).get("/api/v1/auth/me").set("Cookie", cookie);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      user: { id: OWNER_USER_ID, displayName: "Fake Owner" },
      csrfToken: csrf,
    });
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(setCookieHeaders(response.headers)).toEqual([]);
  });

  it("401 without a cookie, and sets no cookie", async () => {
    const { app } = await setup();
    const response = await request(app).get("/api/v1/auth/me");

    expect(response.status).toBe(401);
    expect(response.body).toEqual({ error: { code: "UNAUTHENTICATED" } });
    expect(setCookieHeaders(response.headers)).toEqual([]);
  });

  it.each([
    ["an unknown session", "A".repeat(43)],
    ["bad encoding", "!".repeat(43)],
    ["the wrong length", "AAAA"],
    ["padding", "A".repeat(42) + "="],
  ])("401 plus the clearing cookie for %s", async (_label, value) => {
    const { app } = await setup();
    const response = await request(app)
      .get("/api/v1/auth/me")
      .set("Cookie", `__Host-dm_session=${value}`);

    expect(response.status).toBe(401);
    expect(response.body).toEqual({ error: { code: "UNAUTHENTICATED" } });
    expect(setCookieHeaders(response.headers)).toEqual([CLEAR_COOKIE]);
  });

  it("401 plus the clearing cookie for an expired session", async () => {
    const { app, clock, cookie } = await setup();
    clock.advance(24 * 60 * 60 * 1000);
    const response = await request(app).get("/api/v1/auth/me").set("Cookie", cookie);

    expect(response.status).toBe(401);
    expect(setCookieHeaders(response.headers)).toEqual([CLEAR_COOKIE]);
  });

  it.each([
    ["the session cookie twice", (cookie: string) => `${cookie}; ${cookie}`],
    ["a malformed pair", (cookie: string) => `${cookie}; broken`],
    ["a header over the cap", (cookie: string) => `${cookie}; pad=${"a".repeat(4096)}`],
  ])("400 INVALID_COOKIE for %s, and sets no cookie", async (_label, build) => {
    const { app, cookie } = await setup();
    const response = await request(app).get("/api/v1/auth/me").set("Cookie", build(cookie));

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: { code: "INVALID_COOKIE" } });
    expect(setCookieHeaders(response.headers)).toEqual([]);
  });

  it("allowlist removal makes the next request 401", async () => {
    const { app, cookie, database } = await setup();
    database.allowlist = [];

    expect((await request(app).get("/api/v1/auth/me").set("Cookie", cookie)).status).toBe(401);
  });

  it("a soft-deleted user's session is refused", async () => {
    const { app, cookie, database } = await setup();
    const user = database.users[0];
    if (user !== undefined) {
      user.deletedAt = new Date();
    }

    expect((await request(app).get("/api/v1/auth/me").set("Cookie", cookie)).status).toBe(401);
  });
});

describe("CSRF on state-changing requests", () => {
  it.each([
    ["a missing CSRF token", { "X-CSRF-Token": undefined }],
    ["a wrong CSRF token", { "X-CSRF-Token": "B".repeat(43) }],
    ["a CSRF token of another length", { "X-CSRF-Token": "short" }],
    ["a missing Origin", { Origin: undefined }],
    ["a foreign Origin", { Origin: "https://attacker.example.test" }],
    ["the API's own origin instead of the web origin", { Origin: "http://localhost:4000" }],
    ["the null Origin", { Origin: "null" }],
    ["Sec-Fetch-Site cross-site", { "Sec-Fetch-Site": "cross-site" }],
    ["Sec-Fetch-Site same-site", { "Sec-Fetch-Site": "same-site" }],
    ["Sec-Fetch-Site none", { "Sec-Fetch-Site": "none" }],
  ])("403 CSRF_REJECTED for %s, and the session survives", async (_label, overrides) => {
    const { app, cookie, csrf, database } = await setup();

    for (const path of ["/api/v1/auth/logout", "/api/v1/auth/sessions/revoke-all"]) {
      const response = await post(app, path, cookie, csrf, overrides);

      expect(response.status).toBe(403);
      expect(response.body).toEqual({ error: { code: "CSRF_REJECTED" } });
      expect(setCookieHeaders(response.headers)).toEqual([]);
    }

    expect(database.sessions.size).toBe(1);
  });

  it("accepts a request without Sec-Fetch-Site (older browsers)", async () => {
    const { app, cookie, csrf } = await setup();

    expect(
      (await post(app, "/api/v1/auth/logout", cookie, csrf, { "Sec-Fetch-Site": undefined }))
        .status,
    ).toBe(204);
  });

  it("415 for a body that is not JSON", async () => {
    const { app, cookie, csrf, database } = await setup();
    const response = await post(app, "/api/v1/auth/logout", cookie, csrf, {
      "Content-Type": "text/plain",
    });

    expect(response.status).toBe(415);
    expect(response.body).toEqual({ error: { code: "UNSUPPORTED_MEDIA_TYPE" } });
    expect(database.sessions.size).toBe(1);
  });

  it("400 INVALID_JSON for malformed JSON", async () => {
    const { app, cookie, csrf } = await setup();
    const response = await request(app)
      .post("/api/v1/auth/logout")
      .set("Cookie", cookie)
      .set("Origin", FAKE_WEB_ORIGIN)
      .set("X-CSRF-Token", csrf)
      .set("Content-Type", "application/json")
      .send("{not json");

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: { code: "INVALID_JSON" } });
  });

  it("checks the CSRF token only after the session (401 without one)", async () => {
    const { app } = await setup();
    const response = await post(app, "/api/v1/auth/logout", "", "x");

    expect(response.status).toBe(401);
  });
});

describe("logout and revoke-all", () => {
  it("logout deletes the session, clears the cookie, and the old cookie is 401", async () => {
    const { app, cookie, csrf, database } = await setup();
    const response = await post(app, "/api/v1/auth/logout", cookie, csrf);

    expect(response.status).toBe(204);
    expect(setCookieHeaders(response.headers)).toEqual([CLEAR_COOKIE]);
    expect(database.sessions.size).toBe(0);
    expect((await request(app).get("/api/v1/auth/me").set("Cookie", cookie)).status).toBe(401);
  });

  it("revoke-all ends every session of the user and clears this browser's cookie", async () => {
    const { app, cookie, csrf, database, sessions } = await setup();
    const other = await sessions.createSession(OWNER_USER_ID);
    const otherCookie = `__Host-dm_session=${other?.cookieValue ?? ""}`;

    expect(database.sessions.size).toBe(2);
    const response = await post(app, "/api/v1/auth/sessions/revoke-all", cookie, csrf);

    expect(response.status).toBe(204);
    expect(setCookieHeaders(response.headers)).toEqual([CLEAR_COOKIE]);
    expect(database.sessions.size).toBe(0);
    expect((await request(app).get("/api/v1/auth/me").set("Cookie", cookie)).status).toBe(401);
    expect((await request(app).get("/api/v1/auth/me").set("Cookie", otherCookie)).status).toBe(401);
  });

  it("logout ends only this session", async () => {
    const { app, cookie, csrf, sessions } = await setup();
    const other = await sessions.createSession(OWNER_USER_ID);
    const otherCookie = `__Host-dm_session=${other?.cookieValue ?? ""}`;

    expect((await post(app, "/api/v1/auth/logout", cookie, csrf)).status).toBe(204);
    expect((await request(app).get("/api/v1/auth/me").set("Cookie", otherCookie)).status).toBe(200);
  });
});
