import type {
  AnalysisRun,
  AnalysisSourceResponse,
  ChangeCheckResponse,
  ExplanationsResponse,
  FlowDetail,
  LooseEndsResponse,
  PersonalItem,
  PersonalizationRequest,
  PersonalizationResponse,
  ProjectOverview,
  StartHereResponse,
  TextReport,
  TextReportNoteRequest,
  TextReportRequest,
} from "@devmirror/shared";
import { apiFetch } from "../api";
import { inOrder } from "./order";
import { NO_TEXTS, type ProjectSource, type SourceCode, SourceError } from "./source";

export const REQUEST_TIMEOUT_MS = 15_000;
/** A browser sends no more than 64 KB for a page that is gone. */
const MAX_LAST_BYTES = 60_000;

async function answerOf(path: string, init: RequestInit): Promise<Response> {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  try {
    return await apiFetch(path, {
      ...init,
      signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
    });
  } catch {
    throw new SourceError({ isOffline: true });
  }
}

/** One request to the API. Whatever goes wrong is a SourceError. */
export const ask = async <T>(path: string, init: RequestInit = {}): Promise<T> =>
  bodyOf<T>(await answerOf(path, init));

async function bodyOf<T>(response: Response): Promise<T> {
  const body = (await response.json().catch(() => null)) as {
    error?: { code?: unknown; retryAt?: unknown };
  } | null;
  if (response.ok && body !== null) return body as T;
  const { code, retryAt } = body?.error ?? {};
  throw new SourceError({
    code: typeof code === "string" ? code : undefined,
    retryAt: typeof retryAt === "string" ? retryAt : undefined,
  });
}

/** How a whole territory was saved until the API accepted an empty path. The next save ends it. */
const OLD_TERRITORY = "/";

/** Exactly what the contract allows: nothing else is accepted. */
const itemOf = ({ path, role, position, size, color, hidden, note }: PersonalItem) => ({
  path,
  role,
  position,
  size,
  color,
  hidden,
  note,
});

/** A finished analysis of the user. */
export function apiSource({
  id,
  name,
  repositoryId,
}: Pick<AnalysisRun, "id" | "name" | "repositoryId">): ProjectSource {
  const analysis = `/api/v1/analysis/${id}`;
  const reports = `${analysis}/explanations/reports`;
  // Who closes the page right after a click means it, too.
  const change = <T>(method: string, path: string, body: unknown) =>
    ask<T>(path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      keepalive: true,
    });
  const personal = `/api/v1/repositories/${repositoryId}/personalization?analysis=${id}`;
  // A finished analysis never changes: what was opened once is not asked for again.
  const files = new Map<string, Promise<SourceCode>>();

  return {
    name,
    repository: name,
    load: async () => {
      const [overview, looseEnds, startHere] = await Promise.all([
        ask<ProjectOverview>(`${analysis}/overview`),
        ask<LooseEndsResponse>(`${analysis}/loose-ends`),
        ask<StartHereResponse>(`${analysis}/start-here`),
      ]);
      return {
        overview: inOrder(overview),
        flows: [],
        looseEnds: looseEnds.looseEnds,
        looseEndsNote: looseEnds.note,
        startHere,
        // The facts first: the texts come later, or never.
        ...NO_TEXTS,
      };
    },
    explanations: async (known, signal) => {
      // The browser may not store these answers, so it does not compare them by itself.
      const headers = known === undefined ? {} : { "If-None-Match": known };
      const response = await answerOf(`${analysis}/explanations`, { headers, signal });
      if (response.status === 304) return null;
      const answer = await bodyOf<ExplanationsResponse>(response);
      return { answer, version: response.headers.get("ETag") ?? undefined };
    },
    stopExplanations: async () => {
      try {
        await ask(`${analysis}/explanations/cancel`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
        return true;
      } catch (error) {
        if (error instanceof SourceError && error.code === "EXPLANATIONS_FINISHED") return false;
        throw error;
      }
    },
    reports: {
      add: (texts) => {
        const wanted: TextReportRequest = { texts: [...texts] };
        return change<TextReport>("POST", reports, wanted);
      },
      note: async (report, note) => {
        const wanted: TextReportNoteRequest = { note };
        await change("PUT", `${reports}/${report}`, wanted);
      },
      remove: async (report) => {
        await change("DELETE", `${reports}/${report}`, {});
      },
    },
    flow: (flowId, signal) =>
      ask<FlowDetail>(`${analysis}/flows/${encodeURIComponent(flowId)}`, { signal }),
    changeCheck: async (fileId, symbol) => {
      const query = new URLSearchParams({ file: fileId, ...(symbol === null ? {} : { symbol }) });
      try {
        return await ask<ChangeCheckResponse>(`${analysis}/change-check?${query.toString()}`);
      } catch (error) {
        // The analysis does not know this name.
        if (error instanceof SourceError && error.code === "NOT_FOUND") return null;
        throw error;
      }
    },
    code: ({ fileId }) => {
      const known = files.get(fileId);
      if (known) return known;
      const answer = ask<AnalysisSourceResponse>(
        `${analysis}/source?file=${encodeURIComponent(fileId)}`,
      ).then(({ matches, text }) => ({ matches, text }));
      files.set(fileId, answer);
      answer.catch(() => files.delete(fileId));
      return answer;
    },
    loadPersonal: async () => {
      const { items, version } = await ask<PersonalizationResponse>(personal);
      const own = items.map((item) => (item.path === OLD_TERRITORY ? { ...item, path: "" } : item));
      return { items: own, version };
    },
    savePersonal: async (version, items, isLast = false, previous) => {
      const wanted: PersonalizationRequest = { version, items: items.map(itemOf) };
      const both = previous && JSON.stringify({ ...wanted, previous: previous.map(itemOf) });
      // Without `previous` it may come too late, but a longer one does not even leave.
      const body =
        both !== undefined && new Blob([both]).size < MAX_LAST_BYTES
          ? both
          : JSON.stringify(wanted);
      const saved = await ask<PersonalizationResponse>(personal, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body,
        keepalive: isLast && new Blob([body]).size < MAX_LAST_BYTES,
      });
      return saved.version;
    },
  };
}
