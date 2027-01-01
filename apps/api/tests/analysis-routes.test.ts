import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import type { GraphService } from "../src/analysis/graph.js";
import type { AnalysisService } from "../src/analysis/service.js";
import type { ExplanationService } from "../src/explanations/read.js";
import type { FlowService } from "../src/flows/service.js";
import {
  MAX_NOTE_LENGTH,
  MAX_PERSONAL_ITEMS,
  type PersonalService,
} from "../src/flows/personal.js";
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
const run = {
  id: ID,
  status: "COMPLETED",
  repositoryId: ID as string | null,
  summary: { relations: {}, flows: {} } as object,
};
const FLOW = "f0123456789ab";
const ABOUT = { kind: "about", text: "People book <b>rooms</b>.", writtenBy: "ai" };
const REPORTS = `/api/v1/analysis/${ID}/explanations/reports`;
const item = {
  path: "src/a.ts",
  role: "page",
  position: { x: -1.5, y: 2 },
  size: null,
  color: "blue",
  hidden: false,
  note: "Ünï <b>\n\ttext",
};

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
  ["get", `/api/v1/analysis/${ID}/overview`, undefined],
  ["get", `/api/v1/analysis/${ID}/flows/${FLOW}`, undefined],
  ["get", `/api/v1/analysis/${ID}/explanations`, undefined],
  ["post", `/api/v1/analysis/${ID}/explanations/cancel`, {}],
  ["post", REPORTS, { texts: [ABOUT] }],
  ["put", `${REPORTS}/${FILE_ID}`, { note: "It is a shop." }],
  ["delete", `${REPORTS}/${FILE_ID}`, {}],
  ["get", `/api/v1/analysis/${ID}/loose-ends`, undefined],
  ["get", `/api/v1/analysis/${ID}/start-here`, undefined],
  ["get", `/api/v1/analysis/${ID}/change-check?file=${FILE_ID}`, undefined],
  ["get", `/api/v1/repositories/${ID}/personalization?analysis=${ID}`, undefined],
  ["put", `/api/v1/repositories/${ID}/personalization?analysis=${ID}`, { version: 0, items: [] }],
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
  const flows = {
    overview: vi.fn(async () => found as typeof found | undefined),
    flow: vi.fn(async () => found as typeof found | undefined),
    looseEnds: vi.fn(async () => found as typeof found | undefined),
    startHere: vi.fn(async () => found as typeof found | undefined),
    change: vi.fn(async () => found as typeof found | null | undefined),
    roles: vi.fn(async () => new Set(["page\0src/a.ts"]) as Set<string> | undefined),
  };
  const personal = {
    load: vi.fn(
      async () =>
        ({ version: 3, items: [item, { ...item, path: "gone.ts" }] }) as
          { version: number; items: unknown[] } | undefined,
    ),
    save: vi.fn(async () => 4 as number | undefined),
  };
  const explanations = {
    read: vi.fn(
      async (_user: string, _id: string, knows?: (version: string) => boolean) =>
        (knows?.("v1") ? { version: "v1" } : { version: "v1", answer: { state: "ready" } }) as
          { version: string; answer?: { state: string } } | undefined,
    ),
    cancel: vi.fn(async () => true),
  };
  const report = { id: FILE_ID, texts: [ABOUT], note: null };
  const reports = {
    add: vi.fn(async () => report as typeof report | "unknown_text" | "full" | undefined),
    note: vi.fn(async () => true),
    remove: vi.fn(async () => true),
  };
  const methods = {
    ...service,
    ...graph,
    ...flows,
    ...personal,
    readTexts: explanations.read,
    cancelTexts: explanations.cancel,
    addReport: reports.add,
    noteReport: reports.note,
    removeReport: reports.remove,
  };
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
      flows: flows as unknown as FlowService,
      personal: personal as unknown as PersonalService,
      explanations: { ...explanations, reports } as unknown as ExplanationService,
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
    let pending = request(app)[method as "get" | "post" | "put" | "delete"](path);
    for (const [name, value] of Object.entries({ ...good, ...overrides })) {
      if (value !== undefined) pending = pending.set(name, value);
    }
    return body === undefined
      ? pending
      : pending.send(typeof body === "string" ? body : JSON.stringify(body));
  };
  const untouched = () =>
    [...Object.values(methods), source].every((method) => method.mock.calls.length === 0);

  return {
    send,
    service,
    graph,
    flows,
    personal,
    explanations,
    reports,
    source,
    methods,
    untouched,
  };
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
    t.explanations.read.mockResolvedValue(undefined);
    t.explanations.cancel.mockResolvedValue(false);
    t.reports.add.mockResolvedValue(undefined);
    t.reports.note.mockResolvedValue(false);
    t.reports.remove.mockResolvedValue(false);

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
    for (const methods of [t.graph, t.flows, t.personal]) {
      expect(Object.values(methods).every((method) => method.mock.calls.length === 0)).toBe(true);
    }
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

describe("flows", () => {
  const base = `/api/v1/analysis/${ID}`;
  const OF_FLOWS = ROUTES.filter(([, path]) =>
    /overview|flows|loose|start-here|change-check|personalization/.test(path),
  );

  it("409 for a result from before flows, and for an unfinished one", async () => {
    const t = await setup();
    expect(OF_FLOWS).toHaveLength(7);
    for (const [change, code] of [
      [{ summary: { relations: {} } }, "FLOWS_NOT_SUPPORTED"],
      [{ status: "RUNNING" }, "ANALYSIS_NOT_COMPLETED"],
    ] as const) {
      t.service.get.mockResolvedValue({ ...run, ...change });
      for (const route of OF_FLOWS) {
        const response = await t.send(route);
        expect([response.status, response.body.error.code], route[1]).toEqual([409, code]);
      }
    }
    expect(Object.values({ ...t.flows, ...t.personal }).flatMap(({ mock }) => mock.calls)).toEqual(
      [],
    );
  });

  it("404 for a flow that does not exist, without asking for one that cannot", async () => {
    const t = await setup();
    for (const key of ["x", "r0123456789ab", FLOW + "0", FLOW.toUpperCase(), "%00"]) {
      expect((await t.send(["get", `${base}/flows/${key}`, undefined])).status, key).toBe(404);
    }
    expect(t.flows.flow).not.toHaveBeenCalled();
    t.flows.flow.mockResolvedValue(undefined);
    expect((await t.send(["get", `${base}/flows/${FLOW}`, undefined])).status).toBe(404);
    expect(t.flows.flow).toHaveBeenCalledWith(OWNER_USER_ID, ID, FLOW);
  });

  it("change check: a file, and one name in it", async () => {
    const t = await setup();
    const get = (query: string) => t.send(["get", `${base}/change-check${query}`, undefined]);
    for (const query of [
      "",
      "?file=x",
      `?file=${FILE_ID}&file=${FILE_ID}`,
      `?file=${FILE_ID}&symbol=`,
      `?file=${FILE_ID}&symbol=a&symbol=b`,
      `?file=${FILE_ID}&symbol=%00`,
      `?file=${FILE_ID}&symbol=${"a".repeat(513)}`,
    ]) {
      const response = await get(query);
      expect([response.status, response.body.error?.code], query).toEqual([
        400,
        "INVALID_CHANGE_QUERY",
      ]);
    }
    expect(t.flows.change).not.toHaveBeenCalled();
    expect((await get(`?file=${FILE_ID}&symbol=A.b`)).status).toBe(200);
    expect(t.flows.change).toHaveBeenCalledWith(OWNER_USER_ID, ID, FILE_ID, "A.b");
    for (const nothing of [null, undefined]) {
      t.flows.change.mockResolvedValue(nothing);
      expect((await get(`?file=${FILE_ID}`)).status).toBe(404);
    }
  });
});

describe("the texts by an AI", () => {
  const PATH = `/api/v1/analysis/${ID}/explanations`;

  it("sends them once, and then only says that nothing changed", async () => {
    const t = await setup();
    const first = await t.send(["get", PATH, undefined]);
    expect([first.status, first.body, first.headers.etag]).toEqual([
      200,
      { state: "ready" },
      '"v1"',
    ]);

    for (const known of ['"v1"', 'W/"v1"', '"v0", "v1"']) {
      const again = await t.send(["get", PATH, undefined], { "If-None-Match": known });
      expect([again.status, again.text, again.headers.etag], known).toEqual([304, "", '"v1"']);
      expect(again.headers["cache-control"]).toBe("no-store");
    }

    for (const other of ['"v0"', "v1", ""]) {
      const again = await t.send(["get", PATH, undefined], { "If-None-Match": other });
      expect([again.status, again.body], other).toEqual([200, { state: "ready" }]);
    }
  });

  it("409 for an unfinished analysis, 404 for one without a result", async () => {
    const t = await setup();
    t.explanations.read.mockResolvedValue(undefined);
    expect((await t.send(["get", PATH, undefined])).status).toBe(404);
    t.service.get.mockResolvedValue({ ...run, status: "RUNNING" });
    expect((await t.send(["get", PATH, undefined])).status).toBe(409);
  });

  it("stops them, and says when there is nothing to stop", async () => {
    const t = await setup();
    const stopped = await t.send(["post", `${PATH}/cancel`, {}]);
    expect([stopped.status, stopped.body]).toEqual([202, { id: ID }]);
    expect(t.explanations.cancel).toHaveBeenCalledWith(OWNER_USER_ID, ID);
    t.explanations.cancel.mockResolvedValue(false);
    const late = await t.send(["post", `${PATH}/cancel`, {}]);
    expect([late.status, late.body]).toEqual([409, { error: { code: "EXPLANATIONS_FINISHED" } }]);
    // The analysis itself is not touched.
    expect(t.service.cancel).not.toHaveBeenCalled();
  });
});

describe("this is wrong", () => {
  const purpose = {
    kind: "purpose",
    role: "page",
    path: "src/A.jsx",
    name: null,
    text: "Shows\n\tall rooms.",
    writtenBy: "ai",
  };

  it("hides, keeps a note and takes it back, for the user of the session", async () => {
    const t = await setup();
    const added = await t.send(["post", REPORTS, { texts: [ABOUT, purpose] }]);
    expect([added.status, added.body]).toEqual([201, { id: FILE_ID, texts: [ABOUT], note: null }]);
    expect(t.reports.add).toHaveBeenCalledWith(OWNER_USER_ID, ID, [ABOUT, purpose]);

    for (const [note, kept] of [
      [" Not a <script>alert(1)</script> \n\tshop ", "Not a <script>alert(1)</script> \n\tshop"],
      ["x".repeat(500), "x".repeat(500)],
      [" \n ", null],
      [null, null],
    ]) {
      const noted = await t.send(["put", `${REPORTS}/${FILE_ID}`, { note }]);
      expect([noted.status, noted.body]).toEqual([200, { id: FILE_ID }]);
      expect(t.reports.note).toHaveBeenLastCalledWith(OWNER_USER_ID, ID, FILE_ID, kept);
    }

    const undone = await t.send(["delete", `${REPORTS}/${FILE_ID}`, {}]);
    expect([undone.status, undone.body]).toEqual([200, { id: FILE_ID }]);
    expect(t.reports.remove).toHaveBeenCalledWith(OWNER_USER_ID, ID, FILE_ID);
  });

  it.each([
    ["nothing", {}],
    ["a list", []],
    ["no texts", { texts: [] }],
    ["something else with it", { texts: [ABOUT], user: OWNER_USER_ID }],
    ["too many", { texts: Array(51).fill(ABOUT) }],
    ["no object", { texts: ["about"] }],
    ["null", { texts: [null] }],
    ["an unknown kind", { texts: [{ ...ABOUT, kind: "note" }] }],
    ["a kind of every object", { texts: [{ ...ABOUT, kind: "toString" }] }],
    ["a text of a person", { texts: [{ ...ABOUT, writtenBy: "person" }] }],
    ["a field too many", { texts: [{ ...ABOUT, path: "a" }] }],
    ["a field too few", { texts: [{ kind: "purpose", text: "a", writtenBy: "ai" }] }],
    ["a number as a text", { texts: [{ ...ABOUT, text: 1 }] }],
    ["a control character", { texts: [{ ...ABOUT, text: "a\u001b[2J" }] }],
    ["half a character", { texts: [{ ...ABOUT, text: "\ud800" }] }],
    ["a long text", { texts: [{ ...ABOUT, text: "a".repeat(2_001) }] }],
  ])("400 for %s", async (_what, body) => {
    const t = await setup();
    const { status, body: answer } = await t.send(["post", REPORTS, body]);
    expect([status, answer]).toEqual([400, { error: { code: "INVALID_REPORT" } }]);
    expect(t.untouched()).toBe(true);
  });

  it.each([
    ["nothing", {}],
    ["a number", { note: 1 }],
    ["an object", { note: { $ne: null } }],
    ["something else with it", { note: "a", texts: [] }],
    ["a control character", { note: "a\u001b]0;x\u0007" }],
    ["a zero", { note: "a\u0000" }],
    ["half a character", { note: "\udc00" }],
    ["too much", { note: "a".repeat(501) }],
  ])("400 for a note with %s", async (_what, body) => {
    const t = await setup();
    const { status, body: answer } = await t.send(["put", `${REPORTS}/${FILE_ID}`, body]);
    expect([status, answer]).toEqual([400, { error: { code: "INVALID_REPORT" } }]);
    expect(t.untouched()).toBe(true);
  });

  it("says why a text cannot be hidden, and reads no body without an end", async () => {
    const t = await setup();
    for (const [result, code] of [
      ["unknown_text", "TEXT_UNKNOWN"],
      ["full", "REPORTS_FULL"],
    ] as const) {
      t.reports.add.mockResolvedValue(result);
      const { status, body } = await t.send(["post", REPORTS, { texts: [ABOUT] }]);
      expect([status, body]).toEqual([409, { error: { code } }]);
    }
    t.reports.add.mockClear();
    const { status, body } = await t.send(["post", REPORTS, { texts: ["a".repeat(33_000)] }]);
    expect([status, body.error.code]).toEqual([400, "INVALID_JSON"]);
    expect(t.reports.add).not.toHaveBeenCalled();
  });

  it("404 for the ID of a report that cannot be one", async () => {
    const t = await setup();
    for (const id of ["x", FILE_ID.toUpperCase(), `${FILE_ID}0`, "%27--"]) {
      for (const [method, body] of [
        ["put", { note: null }],
        ["delete", {}],
      ] as const) {
        expect((await t.send([method, `${REPORTS}/${id}`, body])).status).toBe(404);
      }
    }
    expect(t.untouched()).toBe(true);
  });
});

describe("personalization", () => {
  const path = `/api/v1/repositories/${ID}/personalization?analysis=${ID}`;

  it("says which items the analysis does not have", async () => {
    const t = await setup();
    const { status, body } = await t.send(["get", path, undefined]);
    expect([status, body]).toEqual([
      200,
      {
        repositoryId: ID,
        version: 3,
        items: [
          { ...item, missing: false },
          { ...item, path: "gone.ts", missing: true },
        ],
      },
    ]);
  });

  it("belongs to the repository of the analysis", async () => {
    const t = await setup();
    for (const repositoryId of [FILE_ID, null]) {
      t.service.get.mockResolvedValue({ ...run, repositoryId });
      for (const [method, body] of [
        ["get", undefined],
        ["put", { version: 3, items: [] }],
      ] as const) {
        expect((await t.send([method, path, body])).status).toBe(404);
      }
    }
    expect(t.personal.load).not.toHaveBeenCalled();
    expect(t.personal.save).not.toHaveBeenCalled();
    for (const analysis of ["", "?analysis=", "?analysis=x"]) {
      const response = await t.send(["get", path.replace(/\?.*/, analysis), undefined]);
      expect([response.status, response.body.error.code]).toEqual([400, "INVALID_ANALYSIS"]);
    }
  });

  it("saves all of it, or says that somebody else did", async () => {
    const t = await setup();
    // The empty path is all services together, whatever the analysis has.
    const body = {
      version: 3,
      items: [item, { ...item, role: "service" }, { ...item, role: "service", path: "" }],
    };
    const saved = await t.send(["put", path, body]);
    expect([saved.status, saved.body.version]).toEqual([200, 4]);
    expect(saved.body.items.map(({ missing }: { missing: boolean }) => missing)).toEqual([
      false,
      true,
      false,
    ]);
    expect(t.personal.save).toHaveBeenCalledWith(OWNER_USER_ID, ID, body);
    t.personal.save.mockResolvedValue(undefined);
    const late = await t.send(["put", path, body]);
    expect([late.status, late.body]).toEqual([409, { error: { code: "PERSONALIZATION_CHANGED" } }]);
  });

  it("takes the last change of a page with the one before it", async () => {
    const t = await setup();
    const body = { version: 3, items: [item], previous: [{ ...item, note: "before" }] };
    expect((await t.send(["put", path, body])).status).toBe(200);
    expect(t.personal.save).toHaveBeenCalledWith(OWNER_USER_ID, ID, body);
    t.personal.save.mockClear();
    for (const previous of [
      null,
      {},
      [item, item],
      [{ ...item, path: "a\u0000" }],
      [{ path: "a" }],
    ]) {
      const { status } = await t.send(["put", path, { version: 3, items: [], previous }]);
      expect(status, JSON.stringify(previous)).toBe(400);
    }
    expect(t.personal.save).not.toHaveBeenCalled();
  });

  const all = (count: number, note: string) =>
    Array.from({ length: count }, (_, at) => ({ ...item, path: `${at}`, note }));

  it("takes what is allowed", async () => {
    const t = await setup();
    for (const items of [
      all(MAX_PERSONAL_ITEMS, ""),
      all(1, "a".repeat(MAX_NOTE_LENGTH)),
      all(400, "a".repeat(MAX_NOTE_LENGTH)),
      [{ ...item, position: null, size: { width: 1, height: 10_000 }, color: null, note: "" }],
    ]) {
      expect((await t.send(["put", path, { version: 0, items }])).status).toBe(200);
    }
  });

  it.each<[string, unknown]>([
    ["no object", []],
    ["no version", { items: [] }],
    ["a version that is no number", { version: "1", items: [] }],
    ["a version that is not whole", { version: 1.5, items: [] }],
    ["a version below 0", { version: -1, items: [] }],
    ["a version that no database can count", { version: 2 ** 31 - 1, items: [] }],
    ["more fields", { version: 0, items: [], userId: ID }],
    ["no list", { version: 0, items: {} }],
    ["too many items", { version: 0, items: all(MAX_PERSONAL_ITEMS + 1, "") }],
    ["the same item twice", { version: 0, items: [item, item] }],
    ...Object.entries({
      "an unknown field": { ...item, html: "<b>" },
      "a missing field": { ...item, note: undefined },
      "no path": { ...item, path: null },
      "a long path": { ...item, path: "a".repeat(1_025) },
      "a path with a line break": { ...item, path: "a\nb" },
      "half a character in the path": { ...item, path: "a\ud800" },
      "an unknown role": { ...item, role: "admin" },
      "an unknown color": { ...item, color: "red;background:url(x)" },
      "a position of one number": { ...item, position: { x: 1 } },
      "a position far away": { ...item, position: { x: 1_000_001, y: 0 } },
      "a position that is text": { ...item, position: { x: "1", y: 0 } },
      "a size of nothing": { ...item, size: { width: 0, height: 1 } },
      "a size too large": { ...item, size: { width: 10_001, height: 1 } },
      "hidden as text": { ...item, hidden: "yes" },
      "a long note": { ...item, note: "a".repeat(MAX_NOTE_LENGTH + 1) },
      "a note with hidden characters": { ...item, note: "a\u0000" },
      "a note that is no text": { ...item, note: 5 },
    }).map(([name, one]): [string, unknown] => [name, { version: 0, items: [one] }]),
  ])("400 for %s", async (_name, body) => {
    const t = await setup();
    const response = await t.send(["put", path, body]);
    expect([response.status, response.body.error.code]).toEqual([400, "INVALID_PERSONALIZATION"]);
    expect(t.untouched()).toBe(true);
  });

  it("400 above one megabyte, and numbers that are none", async () => {
    const t = await setup();
    const large = await t.send(["put", path, { version: 0, items: all(600, "a".repeat(2_000)) }]);
    expect([large.status, large.body.error.code]).toEqual([400, "INVALID_JSON"]);
    const text = JSON.stringify({ version: 0, items: [item] }).replace("-1.5", "1e999");
    const infinite = await t.send(["put", path, text]);
    expect([infinite.status, infinite.body.error.code]).toEqual([400, "INVALID_PERSONALIZATION"]);
    expect(t.untouched()).toBe(true);
  });

  it("no other route takes a large body, and none before the guards", async () => {
    const t = await setup();
    const body = { version: 0, items: all(10, "a".repeat(200)) };
    for (const [method, other] of [
      ["post", "/api/v1/repositories"],
      ["post", `/api/v1/repositories/${ID}/personalization`],
      ["delete", `/api/v1/repositories/${ID}`],
      ["post", `/api/v1/analysis/${ID}/again`],
    ] as const) {
      const response = await t.send([method, other, body]);
      expect([response.status, response.body.error.code]).toEqual([400, "INVALID_JSON"]);
    }
    const stranger = await t.send(["put", path, "{" + "a".repeat(5_000)], { Cookie: undefined });
    expect([stranger.status, stranger.body.error.code]).toEqual([401, "UNAUTHENTICATED"]);
    expect(t.untouched()).toBe(true);
  });
});
