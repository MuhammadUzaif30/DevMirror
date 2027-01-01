import type {
  AnalysisFilesResponse,
  AnalysisGraphResponse,
  AnalysisNeighborsResponse,
  AnalysisRelationsResponse,
  AnalysisRoutesResponse,
  AnalysisRunsResponse,
  AnalysisSourceResponse,
  AnalysisSymbolsResponse,
  ExplanationsResponse,
  RelationType,
} from "@devmirror/shared";
import type { Request, Response, Router } from "express";
import { type GuardDependencies, activeSession, createGuardedRouter } from "../auth/guards.js";
import type { ExplanationService } from "../explanations/read.js";
import { addReportRoutes, reportBodies } from "../explanations/report-routes.js";
import type { PersonalService } from "../flows/personal.js";
import { addFlowRoutes, addPersonalRoutes, largeBodies } from "../flows/routes.js";
import type { FlowService } from "../flows/service.js";
import { repositoryPath } from "../github/repository-name.js";
import { SCAN_LIMITS } from "../scanner/limits.js";
import { RELATION_TYPES } from "../scanner/relations.js";
import type { requestSource } from "../source/client.js";
import type { SourceErrorCode } from "../source/protocol.js";
import { type GraphService, MAX_DEPTH, RELATIONS_PER_PAGE, ROUTES_PER_PAGE } from "./graph.js";
import {
  type AgainResult,
  type AnalysisService,
  FILES_PER_PAGE,
  type SubmitResult,
  SYMBOLS_PER_PAGE,
} from "./service.js";

export interface AnalysisDependencies {
  service: AnalysisService;
  graph: GraphService;
  flows: FlowService;
  personal: PersonalService;
  explanations: ExplanationService;
  /** The readiness probe: without Redis no worker could pick the run up. */
  probeRedis: () => Promise<void>;
  /** Asks the worker, the only one that can read from GitHub, for a file. */
  source: typeof requestSource;
}

const SOURCE_ERROR_STATUS: Readonly<Record<SourceErrorCode, number>> = {
  NOT_FOUND: 404,
  SOURCE_UNAVAILABLE: 410,
  SOURCE_NOT_TEXT: 422,
  SOURCE_TOO_LARGE: 422,
  SOURCE_LIMIT_REACHED: 429,
  SOURCE_BUSY: 503,
  GITHUB_NOT_CONFIGURED: 503,
  GITHUB_AUTH_FAILED: 503,
  GITHUB_RATE_LIMITED: 503,
  GITHUB_UNAVAILABLE: 503,
  SOURCE_OFFLINE: 503,
};

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const LAST_FILES_PAGE = SCAN_LIMITS.maxFiles / FILES_PER_PAGE;
const LAST_SYMBOLS_PAGE = SCAN_LIMITS.maxSymbolsPerFile / SYMBOLS_PER_PAGE;
const LAST_RELATIONS_PAGE = SCAN_LIMITS.maxRelations / RELATIONS_PER_PAGE;
const LAST_ROUTES_PAGE = SCAN_LIMITS.maxRelations / ROUTES_PER_PAGE;
/** The longest path that a file can have (ADR 0004). */
const MAX_PATH_BYTES = 1_024;

function sendError(response: Response, status: number, code: string, details: object = {}): void {
  response.status(status).json({ error: { code, ...details } });
}

const notFound = (response: Response) => sendError(response, 404, "NOT_FOUND");

/** "owner/name" by GitHub's rules, from a body of exactly { name }; else undefined. */
export function parseSubmission(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return undefined;
  }

  const { name, ...rest } = body as Record<string, unknown>;

  if (typeof name !== "string" || name.length > 140 || Object.keys(rest).length > 0) {
    return undefined;
  }

  const parts = name.split("/");

  if (parts.length !== 2) {
    return undefined;
  }

  try {
    repositoryPath(parts[0] as string, parts[1] as string);
    return name;
  } catch {
    return undefined;
  }
}

/** The ID in the path, if it could be one at all. */
function idOf(request: Request): string | undefined {
  const id = request.params.id;

  return typeof id === "string" && UUID.test(id) ? id : undefined;
}

const isOptionalId = (value: unknown): value is string | undefined =>
  value === undefined || (typeof value === "string" && UUID.test(value));

/** The page asked for, 1 by default; undefined if it cannot exist. */
function pageOf(request: Request, last: number): number | undefined {
  const { page = "1" } = request.query;

  return typeof page === "string" && /^[1-9][0-9]{0,3}$/.test(page) && Number(page) <= last
    ? Number(page)
    : undefined;
}

/** A folder of the repository; "" is all of it. Undefined if there cannot be one. */
function folderOf(value: unknown): string | undefined {
  const isFolder =
    typeof value === "string" &&
    Buffer.byteLength(value) <= MAX_PATH_BYTES &&
    !value.includes("\0") &&
    !value.startsWith("/") &&
    !value.endsWith("/");
  return isFolder ? value : undefined;
}

/** "IMPORTS,CALLS"; nothing means all types. Undefined if one is unknown. */
function typesOf(value: unknown): RelationType[] | undefined {
  if (value === undefined) {
    return [];
  }

  const types = typeof value === "string" ? value.split(",") : [""];
  return types.length <= RELATION_TYPES.length &&
    types.every((type) => RELATION_TYPES.includes(type as RelationType))
    ? (types as RelationType[])
    : undefined;
}

/** Answers a request that starts an analysis; without Redis nobody would run it. */
async function startRun(
  response: Response,
  probeRedis: () => Promise<void>,
  start: () => Promise<SubmitResult | AgainResult>,
): Promise<void> {
  try {
    await probeRedis();
  } catch {
    sendError(response, 503, "QUEUE_UNAVAILABLE");
    return;
  }

  const result = await start();

  switch (result.kind) {
    case "created":
      response.status(202).json({ id: result.id });
      return;
    case "existing":
      response.status(200).json({ id: result.id });
      return;
    case "busy":
      sendError(response, 409, "ANALYSIS_ACTIVE");
      return;
    case "deleting":
      sendError(response, 409, "REPOSITORY_DELETING");
      return;
    case "complete":
      sendError(response, 409, "ANALYSIS_COMPLETE");
      return;
    case "missing":
      notFound(response);
      return;
    case "quota":
      sendError(response, 429, "DAILY_LIMIT_REACHED", { retryAt: result.retryAt.toISOString() });
  }
}

/** /api/v1/repositories */
export function createRepositoriesRouter(
  auth: GuardDependencies | undefined,
  { service, flows, personal, probeRedis }: AnalysisDependencies,
): Router {
  const addRoutes = (router: Router) => {
    router.post("/", async (request, response) => {
      const name = parseSubmission(request.body);

      if (name === undefined) {
        sendError(response, 400, "INVALID_REPOSITORY_NAME");
        return;
      }

      await startRun(response, probeRedis, () =>
        service.submit(activeSession(response).userId, name),
      );
    });

    router.delete("/:id", async (request, response) => {
      const id = idOf(request);
      const result = id && (await service.deleteRepository(activeSession(response).userId, id));

      if (result === "deleting") {
        // Gone for every request from now on; the worker deletes it.
        response.status(202).json({ id });
      } else if (result === "active") {
        sendError(response, 409, "ANALYSIS_ACTIVE");
      } else {
        notFound(response);
      }
    });

    addPersonalRoutes(router, flows, personal, (id, response) =>
      finishedRun(service, id, response, { withFlows: true }),
    );
  };

  return createGuardedRouter(auth, "repositories", addRoutes, undefined, largeBodies);
}

interface Needs {
  withRelations?: boolean;
  withFlows?: boolean;
}

/** The finished run of that ID, for its user; otherwise answers and gives undefined. */
async function finishedRun(
  service: AnalysisService,
  id: string | undefined,
  response: Response,
  { withRelations = false, withFlows = false }: Needs = {},
): Promise<{ userId: string; runId: string; repositoryId: string | null } | undefined> {
  const { userId } = activeSession(response);
  const run = id && (await service.get(userId, id));

  if (!run) {
    notFound(response);
  } else if (run.status !== "COMPLETED") {
    sendError(response, 409, "ANALYSIS_NOT_COMPLETED");
  } else if (withRelations && run.summary?.relations === undefined) {
    // From before relationships were supported: an empty answer would be wrong.
    sendError(response, 409, "RELATIONS_NOT_SUPPORTED");
  } else if (withFlows && run.summary?.flows === undefined) {
    sendError(response, 409, "FLOWS_NOT_SUPPORTED");
  } else {
    return { userId, runId: run.id, repositoryId: run.repositoryId };
  }

  return undefined;
}

/** /api/v1/analysis */
export function createAnalysisRouter(
  auth: GuardDependencies | undefined,
  { service, graph, flows, explanations, probeRedis, source }: AnalysisDependencies,
): Router {
  const addRoutes = (router: Router) => {
    router.get("/", async (_request, response) => {
      const payload: AnalysisRunsResponse = {
        runs: await service.list(activeSession(response).userId),
      };
      response.status(200).json(payload);
    });

    router.get("/:id", async (request, response) => {
      const id = idOf(request);
      const run = id && (await service.get(activeSession(response).userId, id));

      if (run) {
        response.status(200).json(run);
      } else {
        notFound(response);
      }
    });

    router.get("/:id/files", async (request, response) => {
      const page = pageOf(request, LAST_FILES_PAGE);
      const { file } = request.query;

      // With a file ID: this one, or 404.
      if (!isOptionalId(file)) {
        notFound(response);
        return;
      }

      if (page === undefined) {
        sendError(response, 400, "INVALID_PAGE");
        return;
      }

      const run = await finishedRun(service, idOf(request), response);

      const files = run && (await service.files(run.userId, run.runId, page, file));

      if (files && file !== undefined && files.length === 0) {
        notFound(response);
      } else if (files) {
        const payload: AnalysisFilesResponse = { page, pageSize: FILES_PER_PAGE, files };
        response.status(200).json(payload);
      }
    });

    router.get("/:id/symbols", async (request, response) => {
      const { file } = request.query;
      const page = pageOf(request, LAST_SYMBOLS_PAGE);

      if (page === undefined) {
        sendError(response, 400, "INVALID_PAGE");
        return;
      }

      if (typeof file !== "string" || !UUID.test(file)) {
        sendError(response, 400, "INVALID_FILE");
        return;
      }

      const run = await finishedRun(service, idOf(request), response);

      if (!run) {
        return;
      }

      const found = await service.symbols(run.userId, run.runId, file, page);

      if (found) {
        const payload: AnalysisSymbolsResponse = { page, pageSize: SYMBOLS_PER_PAGE, ...found };
        response.status(200).json(payload);
      } else {
        notFound(response);
      }
    });

    router.get("/:id/source", async (request, response) => {
      const { file: fileId } = request.query;

      if (typeof fileId !== "string" || !UUID.test(fileId)) {
        sendError(response, 400, "INVALID_FILE");
        return;
      }

      const run = await finishedRun(service, idOf(request), response);

      if (!run) {
        return;
      }

      const file = await service.file(run.userId, run.runId, fileId);

      if (!file) {
        notFound(response);
        return;
      }

      if (response.destroyed) {
        return;
      }

      const gone = new AbortController();
      response.once("close", () => gone.abort());
      const answer = await source({ userId: run.userId, runId: run.runId, fileId }, gone.signal);

      if (answer.kind === "ok") {
        const payload: AnalysisSourceResponse = {
          ...file,
          text: answer.bytes.toString("utf8"),
          matches: answer.matches,
        };
        response.status(200).set("X-Content-Type-Options", "nosniff").json(payload);
        return;
      }

      const { code, retryAfterMs } = answer;
      sendError(
        response,
        SOURCE_ERROR_STATUS[code],
        code,
        retryAfterMs === undefined
          ? {}
          : { retryAt: new Date(Date.now() + retryAfterMs).toISOString() },
      );
    });

    router.get("/:id/graph", async (request, response) => {
      const { level = "folder" } = request.query;
      const within = folderOf(request.query.within ?? "");

      if ((level !== "folder" && level !== "file") || within === undefined) {
        sendError(response, 400, "INVALID_GRAPH_QUERY");
        return;
      }

      const run = await finishedRun(service, idOf(request), response, { withRelations: true });
      const found = run && (await graph.graph(run.userId, run.runId, level, within));

      if (found) {
        const payload: AnalysisGraphResponse = { level, within, ...found };
        response.status(200).json(payload);
      } else if (run) {
        notFound(response);
      }
    });

    router.get("/:id/relations", async (request, response) => {
      const { file, symbol, direction = "out" } = request.query;
      const page = pageOf(request, LAST_RELATIONS_PAGE);
      const types = typesOf(request.query.type);
      const id = file ?? symbol;

      if (page === undefined) {
        sendError(response, 400, "INVALID_PAGE");
        return;
      }

      if (
        (file === undefined) === (symbol === undefined) ||
        typeof id !== "string" ||
        !UUID.test(id) ||
        (direction !== "in" && direction !== "out") ||
        types === undefined
      ) {
        sendError(response, 400, "INVALID_RELATIONS_QUERY");
        return;
      }

      const run = await finishedRun(service, idOf(request), response, { withRelations: true });
      const of = file === undefined ? "symbol" : "file";
      const found =
        run && (await graph.relations(run.userId, run.runId, { of, id, direction, types, page }));

      if (found) {
        const payload: AnalysisRelationsResponse = { page, pageSize: RELATIONS_PER_PAGE, ...found };
        response.status(200).json(payload);
      } else if (run) {
        notFound(response);
      }
    });

    router.get("/:id/neighbors", async (request, response) => {
      const { file, depth = "1" } = request.query;

      if (
        typeof file !== "string" ||
        !UUID.test(file) ||
        typeof depth !== "string" ||
        !/^[1-9]$/.test(depth) ||
        Number(depth) > MAX_DEPTH
      ) {
        sendError(response, 400, "INVALID_NEIGHBORS_QUERY");
        return;
      }

      const run = await finishedRun(service, idOf(request), response, { withRelations: true });
      const found = run && (await graph.neighbors(run.userId, run.runId, file, Number(depth)));

      if (found) {
        const payload: AnalysisNeighborsResponse = { depth: Number(depth), ...found };
        response.status(200).json(payload);
      } else if (run) {
        notFound(response);
      }
    });

    router.get("/:id/routes", async (request, response) => {
      const page = pageOf(request, LAST_ROUTES_PAGE);
      const { file } = request.query;

      if (!isOptionalId(file)) {
        notFound(response);
        return;
      }

      if (page === undefined) {
        sendError(response, 400, "INVALID_PAGE");
        return;
      }

      const run = await finishedRun(service, idOf(request), response, { withRelations: true });
      const found = run && (await graph.routes(run.userId, run.runId, page, file));

      if (found) {
        const payload: AnalysisRoutesResponse = { page, pageSize: ROUTES_PER_PAGE, ...found };
        response.status(200).json(payload);
      } else if (run) {
        notFound(response);
      }
    });

    addFlowRoutes(router, flows, (request, response) =>
      finishedRun(service, idOf(request), response, { withFlows: true }),
    );

    router.post("/:id/again", async (request, response) => {
      const id = idOf(request);

      if (id === undefined) {
        notFound(response);
        return;
      }

      await startRun(response, probeRedis, () => service.again(activeSession(response).userId, id));
    });

    router.get("/:id/explanations", async (request, response) => {
      const { userId } = activeSession(response);
      const id = idOf(request);
      // The browser sends back the ETag that it got (RFC 9110). A proxy may have made it weak.
      const known = (request.headers["if-none-match"] ?? "")
        .split(",")
        .map((tag) => tag.trim().replace(/^W\//, ""));
      const found =
        id && (await explanations.read(userId, id, (version) => known.includes(`"${version}"`)));

      if (!found) {
        // Not finished, or not there at all.
        if (await finishedRun(service, id, response)) {
          notFound(response);
        }

        return;
      }

      response.setHeader("ETag", `"${found.version}"`);

      if (found.answer) {
        const payload: ExplanationsResponse = found.answer;
        response.status(200).json(payload);
      } else {
        response.status(304).end();
      }
    });

    router.post("/:id/explanations/cancel", async (request, response) => {
      const { userId } = activeSession(response);
      const id = idOf(request);

      if (id && (await explanations.cancel(userId, id))) {
        response.status(202).json({ id });
      } else if (await finishedRun(service, id, response)) {
        // Nothing is being written, or waits for it.
        sendError(response, 409, "EXPLANATIONS_FINISHED");
      }
    });

    addReportRoutes(router, explanations.reports);

    router.post("/:id/cancel", async (request, response) => {
      const id = idOf(request);
      const result = id && (await service.cancel(activeSession(response).userId, id));

      if (result === "requested") {
        response.status(202).json({ id });
      } else if (result === "finished") {
        sendError(response, 409, "ANALYSIS_FINISHED");
      } else {
        notFound(response);
      }
    });
  };

  return createGuardedRouter(auth, "analysis", addRoutes, undefined, reportBodies);
}
