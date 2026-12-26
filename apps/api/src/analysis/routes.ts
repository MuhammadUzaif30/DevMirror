import type {
  AnalysisFilesResponse,
  AnalysisRunsResponse,
  AnalysisSymbolsResponse,
} from "@devmirror/shared";
import type { Request, Response, Router } from "express";
import { type GuardDependencies, activeSession, createGuardedRouter } from "../auth/guards.js";
import { repositoryPath } from "../github/repository-name.js";
import { SCAN_LIMITS } from "../scanner/limits.js";
import { type AnalysisService, FILES_PER_PAGE, SYMBOLS_PER_PAGE } from "./service.js";

export interface AnalysisDependencies {
  service: AnalysisService;
  /** The readiness probe: without Redis no worker could pick the run up. */
  probeRedis: () => Promise<void>;
}

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const LAST_FILES_PAGE = SCAN_LIMITS.maxFiles / FILES_PER_PAGE;
const LAST_SYMBOLS_PAGE = SCAN_LIMITS.maxSymbolsPerFile / SYMBOLS_PER_PAGE;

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

/** The page asked for, 1 by default; undefined if it cannot exist. */
function pageOf(request: Request, last: number): number | undefined {
  const { page = "1" } = request.query;

  return typeof page === "string" && /^[1-9][0-9]?$/.test(page) && Number(page) <= last
    ? Number(page)
    : undefined;
}

/** /api/v1/repositories */
export function createRepositoriesRouter(
  auth: GuardDependencies | undefined,
  { service, probeRedis }: AnalysisDependencies,
): Router {
  return createGuardedRouter(auth, "repositories", (router) => {
    router.post("/", async (request, response) => {
      const name = parseSubmission(request.body);

      if (name === undefined) {
        sendError(response, 400, "INVALID_REPOSITORY_NAME");
        return;
      }

      try {
        await probeRedis();
      } catch {
        sendError(response, 503, "QUEUE_UNAVAILABLE");
        return;
      }

      const result = await service.submit(activeSession(response).userId, name);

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
        case "quota":
          sendError(response, 429, "DAILY_LIMIT_REACHED", {
            retryAt: result.retryAt.toISOString(),
          });
      }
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
  });
}

/** /api/v1/analysis */
export function createAnalysisRouter(
  auth: GuardDependencies | undefined,
  { service }: AnalysisDependencies,
): Router {
  return createGuardedRouter(auth, "analysis", (router) => {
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
      const id = idOf(request);
      const page = pageOf(request, LAST_FILES_PAGE);

      if (page === undefined) {
        sendError(response, 400, "INVALID_PAGE");
        return;
      }

      const { userId } = activeSession(response);
      const run = id && (await service.get(userId, id));

      if (!run) {
        notFound(response);
      } else if (run.status !== "COMPLETED") {
        sendError(response, 409, "ANALYSIS_NOT_COMPLETED");
      } else {
        const payload: AnalysisFilesResponse = {
          page,
          pageSize: FILES_PER_PAGE,
          files: await service.files(userId, run.id, page),
        };
        response.status(200).json(payload);
      }
    });

    router.get("/:id/symbols", async (request, response) => {
      const id = idOf(request);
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

      const { userId } = activeSession(response);
      const run = id && (await service.get(userId, id));

      if (run && run.status !== "COMPLETED") {
        sendError(response, 409, "ANALYSIS_NOT_COMPLETED");
        return;
      }

      const found = run && (await service.symbols(userId, run.id, file, page));

      if (found) {
        const payload: AnalysisSymbolsResponse = { page, pageSize: SYMBOLS_PER_PAGE, ...found };
        response.status(200).json(payload);
      } else {
        notFound(response);
      }
    });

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
  });
}
