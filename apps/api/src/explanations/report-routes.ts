import type { TextReport } from "@devmirror/shared";
import express, { type Request, type Response, type Router } from "express";
import { activeSession } from "../auth/guards.js";
import { REPORT_BODY_LIMIT, type ReportStore, parseReport, parseReportNote } from "./reports.js";

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const PATH = "/:id/explanations/reports";

const isId = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

const sendError = (response: Response, status: number, code: string): void => {
  response.status(status).json({ error: { code } });
};

/** /api/v1/analysis/:id/explanations/reports, behind the guards of that router. */
export function addReportRoutes(router: Router, reports: ReportStore): void {
  router.post(PATH, async (request, response) => {
    const { id } = request.params;
    const texts = parseReport(request.body);

    if (!texts) {
      sendError(response, 400, "INVALID_REPORT");
      return;
    }

    const saved = isId(id)
      ? await reports.add(activeSession(response).userId, id, texts)
      : undefined;

    if (saved === undefined) {
      sendError(response, 404, "NOT_FOUND");
    } else if (saved === "unknown_text") {
      // Another text has taken its place, or it never was one.
      sendError(response, 409, "TEXT_UNKNOWN");
    } else if (saved === "full") {
      sendError(response, 409, "REPORTS_FULL");
    } else {
      const payload: TextReport = saved;
      response.status(201).json(payload);
    }
  });

  const answer = async (
    request: Request,
    response: Response,
    change: (userId: string, analysisId: string, reportId: string) => Promise<boolean>,
  ) => {
    const { id, reportId } = request.params;

    if (
      isId(id) &&
      isId(reportId) &&
      (await change(activeSession(response).userId, id, reportId))
    ) {
      response.status(200).json({ id: reportId });
    } else {
      sendError(response, 404, "NOT_FOUND");
    }
  };

  router.put(`${PATH}/:reportId`, async (request, response) => {
    const wanted = parseReportNote(request.body);

    if (!wanted) {
      sendError(response, 400, "INVALID_REPORT");
      return;
    }

    await answer(request, response, (userId, analysisId, reportId) =>
      reports.note(userId, analysisId, reportId, wanted.note),
    );
  });

  router.delete(`${PATH}/:reportId`, (request, response) =>
    answer(request, response, reports.remove),
  );
}

/** Their bodies are larger than a name. Read after every guard has passed. */
export const reportBodies = (router: Router): void => {
  const body = express.json({ limit: REPORT_BODY_LIMIT, strict: true });
  router.post(PATH, body);
  router.put(`${PATH}/:reportId`, body);
};
