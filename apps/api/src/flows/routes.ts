import type { PersonalizationResponse } from "@devmirror/shared";
import express, { type Request, type Response, type Router } from "express";
import {
  PERSONAL_BODY_LIMIT,
  type Personalization,
  type PersonalService,
  parsePersonalization,
} from "./personal.js";
import type { FlowService } from "./service.js";

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const FLOW_KEY = /^f[0-9a-f]{12}$/;
const MAX_SYMBOL_LENGTH = 512;

const isId = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

const sendError = (response: Response, status: number, code: string): void => {
  response.status(status).json({ error: { code } });
};

/** The finished run with flows that is asked about, for its user; otherwise it answers itself. */
type FinishedRun<Asked> = (
  asked: Asked,
  response: Response,
) => Promise<{ userId: string; runId: string; repositoryId: string | null } | undefined>;

/** The part of /api/v1/analysis/:id that is about flows. Behind the guards of that router. */
export function addFlowRoutes(
  router: Router,
  flows: FlowService,
  finishedRun: FinishedRun<Request>,
): void {
  const answer = (
    path: string,
    find: (userId: string, runId: string, request: Request) => Promise<object | undefined>,
  ) =>
    router.get(path, async (request, response) => {
      const run = await finishedRun(request, response);
      const found = run && (await find(run.userId, run.runId, request));

      if (found) {
        response.status(200).json(found);
      } else if (run) {
        sendError(response, 404, "NOT_FOUND");
      }
    });

  answer("/:id/overview", flows.overview);
  answer("/:id/loose-ends", flows.looseEnds);
  answer("/:id/start-here", flows.startHere);
  answer("/:id/flows/:flowId", async (userId, runId, { params }) => {
    const { flowId } = params;
    return typeof flowId === "string" && FLOW_KEY.test(flowId)
      ? flows.flow(userId, runId, flowId)
      : undefined;
  });

  router.get("/:id/change-check", async (request, response) => {
    const { file, symbol } = request.query;

    if (
      !isId(file) ||
      !(
        symbol === undefined ||
        (typeof symbol === "string" &&
          symbol !== "" &&
          symbol.length <= MAX_SYMBOL_LENGTH &&
          !symbol.includes("\0"))
      )
    ) {
      sendError(response, 400, "INVALID_CHANGE_QUERY");
      return;
    }

    const run = await finishedRun(request, response);
    const found = run && (await flows.change(run.userId, run.runId, file, symbol ?? null));

    if (found) {
      response.status(200).json(found);
    } else if (run) {
      sendError(response, 404, "NOT_FOUND");
    }
  });
}

/** /api/v1/repositories/:id/personalization, behind the guards of that router. */
export function addPersonalRoutes(
  router: Router,
  flows: FlowService,
  personal: PersonalService,
  finishedRun: FinishedRun<string>,
): void {
  const path = "/:id/personalization";

  /** The repository and the analysis that are asked about; otherwise answers. */
  async function asked(request: Request, response: Response) {
    const { id } = request.params;
    const { analysis } = request.query;

    if (!isId(analysis)) {
      sendError(response, 400, "INVALID_ANALYSIS");
      return undefined;
    }

    const run = await finishedRun(analysis, response);

    if (!run) {
      return undefined;
    }

    const { userId, runId, repositoryId } = run;
    // An analysis of another repository of the same user is no answer either.
    const isSame = repositoryId !== null && repositoryId === id;
    const saved = isSame ? await personal.load(userId, repositoryId) : undefined;
    const roles = saved && (await flows.roles(userId, runId));

    if (!isSame || !saved || !roles) {
      sendError(response, 404, "NOT_FOUND");
      return undefined;
    }

    return { userId, repositoryId, saved, roles };
  }

  const present = (
    repositoryId: string,
    { version, items }: Personalization,
    roles: ReadonlySet<string>,
  ): PersonalizationResponse => ({
    repositoryId,
    version,
    items: items.map((item) => ({
      ...item,
      missing: item.path !== "" && !roles.has(`${item.role}\0${item.path}`),
    })),
  });

  router.get(path, async (request, response) => {
    const found = await asked(request, response);

    if (found) {
      response.status(200).json(present(found.repositoryId, found.saved, found.roles));
    }
  });

  router.put(path, async (request, response) => {
    const wanted = parsePersonalization(request.body);

    if (!wanted) {
      sendError(response, 400, "INVALID_PERSONALIZATION");
      return;
    }

    const found = await asked(request, response);

    if (!found) {
      return;
    }

    const version = await personal.save(found.userId, found.repositoryId, wanted);

    if (version === undefined) {
      sendError(response, 409, "PERSONALIZATION_CHANGED");
      return;
    }

    const saved = { version, items: wanted.items };
    response.status(200).json(present(found.repositoryId, saved, found.roles));
  });
}

/** The only body that is larger than a name. Read after every guard has passed. */
export const largeBodies = (router: Router): void => {
  router.put("/:id/personalization", express.json({ limit: PERSONAL_BODY_LIMIT, strict: true }));
};
