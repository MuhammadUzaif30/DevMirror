import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import type { GraphService } from "../src/analysis/graph.js";
import type { AnalysisService } from "../src/analysis/service.js";
import { loadAuthConfig } from "../src/auth/config.js";
import { createSessionService } from "../src/auth/session-service.js";
import type { SourceRequest, SourceResult } from "../src/source/protocol.js";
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
const FILE = { path: "src/<b>.ts", commitSha: "c".repeat(40), repository: "octo/hello" };
const run = { id: ID, status: "COMPLETED", summary: { relations: {} } as object };

/** Every route, with a request the service would accept. */
const ROUTES = [
  ["post", "/api/v1/repositories", { name: "octo/hello" }],
  ["delete", `/api/v1/repositories/${ID}`, {}],
  ["get", "/api/v1/analysis", undefined],
  ["get", `/api/v1/analysis/${ID}`, undefined],
  ["get", `/api/v1/analysis/${ID}/files`, undefined],
  ["post", `/api/v1/analysis/${ID}/cancel`, {}],
  ["get", `/api/v1/analysis/${ID}/symbols?file=${FILE_ID}`, undefined],
  ["post", `/api/v1/analysis/${ID}/again`, {}],
  ["get", `/api/v1/analysis/${ID}/graph`, undefined],
  ["get", `/api/v1/analysis/${ID}/relations?file=${FILE_ID}`, undefined],
  ["get", `/api/v1/analysis/${ID}/neighbors?file=${FILE_ID}`, undefined],
  ["get", `/api/v1/analysis/${ID}/routes`, undefined],
  ["get", `/api/v1/analysis/${ID}/source?file=${FILE_ID}`, undefined],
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
    again: vi.fn(async () => ({ kind: "created", id: ID })),
    file: vi.fn(async () => FILE as typeof FILE | undefined),
  };
  const found = { commitSha: "c", truncated: false };
  const graph = {
    graph: vi.fn(async () => found as typeof found | undefined),
    relations: vi.fn(async () => found as typeof found | undefined),
    neighbors: vi.fn(async () => found as typeof found | undefined),
    routes: vi.fn(async () => found as typeof found | undefined),
  };
  const methods = { ...service, ...graph };
  const source = vi.fn<(request: SourceRequest, signal: AbortSignal) => Promise<SourceResult>>(
    async () => ({ kind: "ok", bytes: Buffer.from("ü <script>\n"), matches: true }),
  );
  const app = createApp({
    probePostgres: async () => undefined,
    probeRedis,
    auth: configured ? { config: FAKE_AUTH_CONFIG, sessions } : { config: loadAuthConfig({}) },
    analysis: {
      service: service as unknown as AnalysisService,
      graph: graph as unknown as GraphService,
      source,
    },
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
  const untouched = () =>
    [...Object.values(methods), source].every((method) => method.mock.calls.length === 0);

  return { send, service, graph, source, methods, untouched };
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
    const calls = Object.values(t.methods).flatMap((mock) => mock.mock.calls as unknown[][]);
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
    t.service.again.mockResolvedValue({ kind: "missing" } as never);

    for (const [method, path, body] of ROUTES.filter(([, path]) => path.includes(ID))) {
      for (const id of [ID, "x", ID.toUpperCase(), ID + "0", "%27--"]) {
        const response = await t.send([method, path.replace(ID, id), body]);
        expect([response.status, response.body]).toEqual([404, { error: { code: "NOT_FOUND" } }]);
      }
    }
    expect(t.service.files).not.toHaveBeenCalled();
    expect(t.service.symbols).not.toHaveBeenCalled();
    expect(t.service.file).not.toHaveBeenCalled();
    expect(t.source).not.toHaveBeenCalled();
    expect(Object.values(t.graph).every((method) => method.mock.calls.length === 0)).toBe(true);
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
    expect(t.service.files).toHaveBeenCalledWith(OWNER_USER_ID, ID, 50, undefined);
  });

  it("answers about one file, and only for its ID", async () => {
    const t = await setup();
    const get = (path: string) => t.send(["get", `/api/v1/analysis/${ID}/${path}`, undefined]);

    for (const what of ["files", "routes"] as const) {
      for (const file of ["x", "", `${FILE_ID}&file=${FILE_ID}`, "%00"]) {
        const refused = await get(`${what}?file=${file}`);
        expect([refused.status, refused.body], file).toEqual([
          404,
          { error: { code: "NOT_FOUND" } },
        ]);
      }
      expect((await get(`${what}?file=${FILE_ID}`)).status).toBe(200);
    }
    expect(t.service.files.mock.calls).toEqual([[OWNER_USER_ID, ID, 1, FILE_ID]]);
    expect(t.graph.routes.mock.calls).toEqual([[OWNER_USER_ID, ID, 1, FILE_ID]]);

    // A file of another run or user is not found; it is never an empty page.
    t.service.files.mockResolvedValue([]);
    expect((await get(`files?file=${FILE_ID}`)).status).toBe(404);
    expect((await get("files")).status).toBe(200);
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

describe("POST /api/v1/analysis/:id/again", () => {
  const AGAIN = ["post", `/api/v1/analysis/${ID}/again`, {}] as const;

  it.each([
    [{ kind: "created", id: FILE_ID }, 202, { id: FILE_ID }],
    [{ kind: "existing", id: FILE_ID }, 200, { id: FILE_ID }],
    [{ kind: "busy" }, 409, { error: { code: "ANALYSIS_ACTIVE" } }],
    [{ kind: "complete" }, 409, { error: { code: "ANALYSIS_COMPLETE" } }],
    [{ kind: "missing" }, 404, { error: { code: "NOT_FOUND" } }],
    [
      { kind: "quota", retryAt: new Date(0) },
      429,
      { error: { code: "DAILY_LIMIT_REACHED", retryAt: "1970-01-01T00:00:00.000Z" } },
    ],
  ])("%o", async (result, status, body) => {
    const t = await setup();
    t.service.again.mockResolvedValue(result as never);
    const response = await t.send(AGAIN);
    expect([response.status, response.body]).toEqual([status, body]);
    expect(t.service.again).toHaveBeenCalledWith(OWNER_USER_ID, ID);
  });

  it("starts nothing without Redis, and nothing for an impossible ID", async () => {
    const down = await setup({ probeRedis: () => Promise.reject(new Error("down")) });
    const response = await down.send(AGAIN);
    expect([response.status, response.body.error.code]).toEqual([503, "QUEUE_UNAVAILABLE"]);
    expect(down.service.again).not.toHaveBeenCalled();
    const t = await setup();
    expect((await t.send(["post", "/api/v1/analysis/x/again", {}])).status).toBe(404);
    expect(t.service.again).not.toHaveBeenCalled();
  });
});

describe("the graph's routes", () => {
  const base = `/api/v1/analysis/${ID}`;
  const get = (path: string) => ["get", `${base}/${path}`, undefined] as const;

  it.each([
    ["graph", "graph", ["folder", ""]],
    ["graph?level=file&within=src%2Fa%20b", "graph", ["file", "src/a b"]],
    [
      `relations?file=${FILE_ID}`,
      "relations",
      [{ of: "file", id: FILE_ID, direction: "out", types: [], page: 1 }],
    ],
    [
      `relations?symbol=${FILE_ID}&direction=in&type=CALLS,IMPORTS&page=2000`,
      "relations",
      [{ of: "symbol", id: FILE_ID, direction: "in", types: ["CALLS", "IMPORTS"], page: 2000 }],
    ],
    [`neighbors?file=${FILE_ID}`, "neighbors", [FILE_ID, 1]],
    [`neighbors?file=${FILE_ID}&depth=5`, "neighbors", [FILE_ID, 5]],
    ["routes?page=3", "routes", [3, undefined]],
  ] as const)("%s", async (path, method, values) => {
    const t = await setup();
    const response = await t.send(get(path));
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ commitSha: "c" });
    expect(t.graph[method]).toHaveBeenCalledWith(OWNER_USER_ID, ID, ...values);

    // Nothing there, for example a file of another run.
    t.graph[method].mockResolvedValue(undefined);
    expect((await t.send(get(path))).status).toBe(404);
  });

  it.each([
    ["graph?level=symbol", "INVALID_GRAPH_QUERY"],
    ["graph?level=file&level=file", "INVALID_GRAPH_QUERY"],
    ["graph?within=%2Fetc", "INVALID_GRAPH_QUERY"],
    ["graph?within=src%2F", "INVALID_GRAPH_QUERY"],
    ["graph?within=a%00b", "INVALID_GRAPH_QUERY"],
    ["graph?within=src&within=src", "INVALID_GRAPH_QUERY"],
    [`graph?within=${"a".repeat(1_025)}`, "INVALID_GRAPH_QUERY"],
    ["relations", "INVALID_RELATIONS_QUERY"],
    [`relations?file=${FILE_ID}&symbol=${FILE_ID}`, "INVALID_RELATIONS_QUERY"],
    ["relations?file=1", "INVALID_RELATIONS_QUERY"],
    [`relations?file=${FILE_ID}&direction=both`, "INVALID_RELATIONS_QUERY"],
    [`relations?file=${FILE_ID}&type=USES`, "INVALID_RELATIONS_QUERY"],
    [`relations?file=${FILE_ID}&type=`, "INVALID_RELATIONS_QUERY"],
    [`relations?file=${FILE_ID}&page=2001`, "INVALID_PAGE"],
    ["neighbors", "INVALID_NEIGHBORS_QUERY"],
    [`neighbors?file=${FILE_ID}&depth=0`, "INVALID_NEIGHBORS_QUERY"],
    [`neighbors?file=${FILE_ID}&depth=6`, "INVALID_NEIGHBORS_QUERY"],
    [`neighbors?file=${FILE_ID}&depth=1e1`, "INVALID_NEIGHBORS_QUERY"],
    ["routes?page=0", "INVALID_PAGE"],
    ["routes?page=2001", "INVALID_PAGE"],
  ])("%s: %s", async (path, code) => {
    const t = await setup();
    const response = await t.send(get(path));
    expect([response.status, response.body]).toEqual([400, { error: { code } }]);
    expect(t.untouched()).toBe(true);
  });

  it.each(["graph", `relations?file=${FILE_ID}`, `neighbors?file=${FILE_ID}`, "routes"])(
    "%s: only for a visible, finished run with relationships",
    async (path) => {
      const t = await setup();
      const answers = async (value: unknown) => {
        t.service.get.mockResolvedValueOnce(value as never);
        const response = await t.send(get(path));
        return [response.status, response.body.error.code];
      };
      expect(await answers(undefined)).toEqual([404, "NOT_FOUND"]);
      expect(await answers({ ...run, status: "RUNNING" })).toEqual([409, "ANALYSIS_NOT_COMPLETED"]);
      expect(await answers({ ...run, summary: {} })).toEqual([409, "RELATIONS_NOT_SUPPORTED"]);
      expect(Object.values(t.graph).every((method) => method.mock.calls.length === 0)).toBe(true);
    },
  );
});

describe("GET /api/v1/analysis/:id/source", () => {
  const get = (t: Awaited<ReturnType<typeof setup>>, query = `?file=${FILE_ID}`) =>
    t.send(["get", `/api/v1/analysis/${ID}/source${query}`, undefined]);

  it("the text as data, never as a page, and stored by nobody", async () => {
    const t = await setup();
    const response = await get(t);
    expect([response.status, response.body]).toEqual([
      200,
      { ...FILE, text: "ü <script>\n", matches: true },
    ]);
    expect(response.headers["content-type"]).toMatch(/^application\/json/);
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(t.service.file).toHaveBeenCalledWith(OWNER_USER_ID, ID, FILE_ID);
    // The worker gets IDs only: the session's user, the run, the file.
    expect(t.source).toHaveBeenCalledWith(
      { userId: OWNER_USER_ID, runId: ID, fileId: FILE_ID },
      expect.any(AbortSignal),
    );
  });

  it("400 for anything that is not one file ID, 409 for an unfinished run", async () => {
    const t = await setup();
    for (const query of ["", "?file=", "?file=a.ts", `?file=${FILE_ID}&file=${FILE_ID}`]) {
      const response = await get(t, query);
      expect([response.status, response.body.error?.code], query).toEqual([400, "INVALID_FILE"]);
    }
    t.service.get.mockResolvedValue({ ...run, status: "RUNNING" });
    const response = await get(t);
    expect([response.status, response.body.error.code]).toEqual([409, "ANALYSIS_NOT_COMPLETED"]);
    expect(t.source).not.toHaveBeenCalled();
  });

  it("404 for a file of something else, without asking the worker", async () => {
    const t = await setup();
    t.service.file.mockResolvedValue(undefined);
    const response = await get(t);
    expect([response.status, response.body]).toEqual([404, { error: { code: "NOT_FOUND" } }]);
    expect(t.source).not.toHaveBeenCalled();
  });

  it.each([
    ["NOT_FOUND", 404],
    ["SOURCE_UNAVAILABLE", 410],
    ["SOURCE_NOT_TEXT", 422],
    ["SOURCE_TOO_LARGE", 422],
    ["SOURCE_LIMIT_REACHED", 429],
    ["SOURCE_BUSY", 503],
    ["GITHUB_RATE_LIMITED", 503],
    ["SOURCE_OFFLINE", 503],
  ] as const)(
    "the worker's %s is a %i, with a time to come back if there is one",
    async (code, status) => {
      const t = await setup();
      t.source.mockResolvedValue({ kind: "error", code });
      const response = await get(t);
      expect([response.status, response.body]).toEqual([status, { error: { code } }]);
      t.source.mockResolvedValue({ kind: "error", code, retryAfterMs: 60_000 });
      const { retryAt } = (await get(t)).body.error;
      expect(Date.parse(retryAt) - Date.now()).toBeGreaterThan(50_000);
    },
  );
});
