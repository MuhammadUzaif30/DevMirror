import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import type { AnalysisService } from "../src/analysis/service.js";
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
} from "./auth-test-helpers.js";

const ID = "00000000-0000-4000-8000-0000000000aa";
const FILE_ID = "00000000-0000-4000-8000-0000000000bb";
const symbols = { parseStatus: "parsed", total: 1, symbols: [{ name: "a" }] };
const run = { id: ID, status: "COMPLETED" };

/** Every route, with a request the service would accept. */
const ROUTES = [
  ["post", "/api/v1/repositories", { name: "octo/hello" }],
  ["delete", `/api/v1/repositories/${ID}`, {}],
  ["get", "/api/v1/analysis", undefined],
  ["get", `/api/v1/analysis/${ID}`, undefined],
  ["get", `/api/v1/analysis/${ID}/files`, undefined],
  ["post", `/api/v1/analysis/${ID}/cancel`, {}],
  ["get", `/api/v1/analysis/${ID}/symbols?file=${FILE_ID}`, undefined],
] as const;

async function setup({ probeRedis = async () => undefined, configured = true } = {}) {
  const database = createMemoryDatabase();
  addOwnerUser(database);
  const sessions = createSessionService({
    store: createMemorySessionStore(database),
    owner: FAKE_OWNER,
    clock: createFakeClock().now,
  });
  const service = {
    submit: vi.fn(async () => ({ kind: "created", id: ID })),
    list: vi.fn(async () => [run]),
    get: vi.fn(async () => run),
    files: vi.fn(async () => [{ path: "a.ts" }]),
    symbols: vi.fn(async () => symbols as typeof symbols | undefined),
    cancel: vi.fn(async () => "requested"),
    deleteRepository: vi.fn(async () => "deleting"),
  };
  const app = createApp({
    probePostgres: async () => undefined,
    probeRedis,
    auth: configured ? { config: FAKE_AUTH_CONFIG, sessions } : { config: loadAuthConfig({}) },
    analysis: { service: service as unknown as AnalysisService },
  });
  const session = (await sessions.createSession(OWNER_USER_ID))!;
  const good: Record<string, string> = {
    Cookie: `__Host-dm_session=${session.cookieValue}`,
    Origin: FAKE_WEB_ORIGIN,
    "X-CSRF-Token": session.csrfToken,
    "Content-Type": "application/json",
  };
  const send = (
    [method, path, body]: readonly [string, string, unknown],
    overrides: Record<string, string | undefined> = {},
  ) => {
    let pending = request(app)[method as "get" | "post" | "delete"](path);
    for (const [name, value] of Object.entries({ ...good, ...overrides })) {
      if (value !== undefined) pending = pending.set(name, value);
    }
    return body === undefined
      ? pending
      : pending.send(typeof body === "string" ? body : JSON.stringify(body));
  };
  const untouched = () => Object.values(service).every((method) => method.mock.calls.length === 0);

  return { send, service, untouched };
}

describe("every analysis route is behind the whole guard chain", () => {
  it.each(ROUTES)("%s %s", async (method, path, body) => {
    const route = [method, path, body] as const;
    const t = await setup();
    const refused = async (
      overrides: Record<string, string | undefined>,
      status: number,
      code: string,
    ) => {
      const response = await t.send(route, overrides);
      expect([response.status, response.body]).toEqual([status, { error: { code } }]);
      expect(response.headers["cache-control"]).toBe("no-store");
    };

    await refused({ Cookie: undefined }, 401, "UNAUTHENTICATED");
    await refused({ Cookie: `__Host-dm_session=${"A".repeat(43)}` }, 401, "UNAUTHENTICATED");
    await refused({ Cookie: "a=1;b=2" }, 400, "INVALID_COOKIE");

    if (method !== "get") {
      await refused({ Origin: undefined }, 403, "CSRF_REJECTED");
      await refused({ Origin: "https://attacker.example.test" }, 403, "CSRF_REJECTED");
      await refused({ "Sec-Fetch-Site": "cross-site" }, 403, "CSRF_REJECTED");
      await refused({ "X-CSRF-Token": undefined }, 403, "CSRF_REJECTED");
      await refused({ "X-CSRF-Token": "A".repeat(43) }, 403, "CSRF_REJECTED");
      await refused({ "Content-Type": "text/plain" }, 415, "UNSUPPORTED_MEDIA_TYPE");
    }

    expect(t.untouched()).toBe(true);

    const closed = await setup({ configured: false });
    const response = await closed.send(route);
    expect([response.status, response.body]).toEqual([
      503,
      { error: { code: "AUTH_NOT_CONFIGURED" } },
    ]);
    expect(closed.untouched()).toBe(true);

    // Positive control: the same request, unchanged, reaches the service as
    // the session's user.
    const accepted = await t.send(route);
    expect(accepted.status).toBeLessThan(300);
    const calls = Object.values(t.service).flatMap((mock) => mock.mock.calls as unknown[][]);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every(([userId]) => userId === OWNER_USER_ID)).toBe(true);
  });
});

describe("POST /api/v1/repositories", () => {
  it.each([
    [{ kind: "created", id: ID }, 202, { id: ID }],
    [{ kind: "existing", id: ID }, 200, { id: ID }],
    [{ kind: "busy" }, 409, { error: { code: "ANALYSIS_ACTIVE" } }],
    [{ kind: "deleting" }, 409, { error: { code: "REPOSITORY_DELETING" } }],
    [
      { kind: "quota", retryAt: new Date(0) },
      429,
      { error: { code: "DAILY_LIMIT_REACHED", retryAt: "1970-01-01T00:00:00.000Z" } },
    ],
  ])("%o", async (result, status, body) => {
    const t = await setup();
    t.service.submit.mockResolvedValue(result as never);
    const response = await t.send(ROUTES[0]);
    expect([response.status, response.body]).toEqual([status, body]);
    expect(t.service.submit).toHaveBeenCalledWith(OWNER_USER_ID, "octo/hello");
  });

  it.each([
    [{}],
    [{ name: 5 }],
    [{ name: "octo" }],
    [{ name: "octo/hello/x" }],
    [{ name: "octo/.." }],
    [{ name: "-octo/hello" }],
    [{ name: "octo/hel lo" }],
    [{ name: "https://github.com/octo/hello" }],
    [{ name: "octo/" + "a".repeat(101) }],
    [{ name: "octo/hello", status: "COMPLETED" }],
    [[]],
  ])("400 for %j", async (body) => {
    const t = await setup();
    const response = await t.send(["post", "/api/v1/repositories", body]);
    expect([response.status, response.body.error.code]).toEqual([400, "INVALID_REPOSITORY_NAME"]);
    expect(t.untouched()).toBe(true);
  });

  it("400 for broken or oversized JSON", async () => {
    const t = await setup();
    for (const body of ["{", JSON.stringify({ name: "a".repeat(2_000) })]) {
      const response = await t.send(["post", "/api/v1/repositories", body]);
      expect([response.status, response.body.error.code]).toEqual([400, "INVALID_JSON"]);
    }
    expect(t.untouched()).toBe(true);
  });

  it("503 while Redis is down, and nothing is stored", async () => {
    const t = await setup({ probeRedis: () => Promise.reject(new Error("down")) });
    const response = await t.send(ROUTES[0]);
    expect([response.status, response.body.error.code]).toEqual([503, "QUEUE_UNAVAILABLE"]);
    expect(t.untouched()).toBe(true);
  });

  it("500 without details when the database fails", async () => {
    const t = await setup();
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    t.service.submit.mockRejectedValue(new Error("password=secret octo/hello"));
    const response = await t.send(ROUTES[0]);
    expect([response.status, response.body]).toEqual([500, { error: { code: "INTERNAL_ERROR" } }]);
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/secret|octo/);
    log.mockRestore();
  });
});

describe("IDs, pages and conflicts", () => {
  it("404 for an ID that is malformed or unknown, on every route that takes one", async () => {
    const t = await setup();
    t.service.get.mockResolvedValue(undefined as never);
    t.service.cancel.mockResolvedValue("missing");
    t.service.deleteRepository.mockResolvedValue("missing");

    for (const [method, path, body] of ROUTES.filter(([, path]) => path.includes(ID))) {
      for (const id of [ID, "x", ID.toUpperCase(), ID + "0", "%27--"]) {
        const response = await t.send([method, path.replace(ID, id), body]);
        expect([response.status, response.body]).toEqual([404, { error: { code: "NOT_FOUND" } }]);
      }
    }
    expect(t.service.files).not.toHaveBeenCalled();
    expect(t.service.symbols).not.toHaveBeenCalled();
  });

  it("symbols: one file by its ID, pages 1 to 20, 404 for a file of something else", async () => {
    const t = await setup();
    const get = (query: string) =>
      t.send(["get", `/api/v1/analysis/${ID}/symbols${query}`, undefined]);

    for (const page of ["0", "21", "-1", "1e1", "1&page=2", ""]) {
      const response = await get(`?file=${FILE_ID}&page=${page}`);
      expect([response.status, response.body.error?.code], page).toEqual([400, "INVALID_PAGE"]);
    }
    for (const query of [
      "",
      "?file=",
      "?file=x",
      `?file=${FILE_ID}&file=${FILE_ID}`,
      "?file[a]=b",
    ]) {
      const response = await get(query);
      expect([response.status, response.body.error?.code], query).toEqual([400, "INVALID_FILE"]);
    }
    expect(t.service.symbols).not.toHaveBeenCalled();

    expect((await get(`?file=${FILE_ID}&page=20`)).body).toEqual({
      page: 20,
      pageSize: 100,
      ...symbols,
    });
    expect(t.service.symbols).toHaveBeenCalledWith(OWNER_USER_ID, ID, FILE_ID, 20);

    t.service.symbols.mockResolvedValue(undefined);
    const missing = await get(`?file=${FILE_ID}`);
    expect([missing.status, missing.body]).toEqual([404, { error: { code: "NOT_FOUND" } }]);
  });

  it("accepts pages 1 to 50 only", async () => {
    const t = await setup();
    const files = (query: string) =>
      t.send(["get", `/api/v1/analysis/${ID}/files${query}`, undefined]);

    for (const query of [
      "?page=0",
      "?page=51",
      "?page=-1",
      "?page=1e1",
      "?page=1&page=2",
      "?page=",
    ]) {
      expect((await files(query)).status, query).toBe(400);
    }
    expect((await files("?page=50")).body).toEqual({
      page: 50,
      pageSize: 100,
      files: [{ path: "a.ts" }],
    });
    expect(t.service.files).toHaveBeenCalledWith(OWNER_USER_ID, ID, 50);
  });

  it("409 for files of an unfinished run, a finished cancel and an active repository", async () => {
    const t = await setup();
    t.service.get.mockResolvedValue({ ...run, status: "RUNNING" });
    t.service.cancel.mockResolvedValue("finished");
    t.service.deleteRepository.mockResolvedValue("active");
    const code = async (route: (typeof ROUTES)[number]) => {
      const response = await t.send(route);
      return [response.status, response.body.error.code];
    };
    expect(await code(ROUTES[4])).toEqual([409, "ANALYSIS_NOT_COMPLETED"]);
    expect(await code(ROUTES[6])).toEqual([409, "ANALYSIS_NOT_COMPLETED"]);
    expect(await code(ROUTES[5])).toEqual([409, "ANALYSIS_FINISHED"]);
    expect(await code(ROUTES[1])).toEqual([409, "ANALYSIS_ACTIVE"]);
  });
});
