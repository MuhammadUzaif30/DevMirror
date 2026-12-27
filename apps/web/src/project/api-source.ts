import type {
  AnalysisRun,
  AnalysisSourceResponse,
  ChangeCheckResponse,
  FlowDetail,
  LooseEndsResponse,
  PersonalItem,
  PersonalizationRequest,
  PersonalizationResponse,
  ProjectOverview,
  StartHereResponse,
} from "@devmirror/shared";
import { apiFetch } from "../api";
import { inOrder } from "./order";
import { type ProjectSource, type SourceCode, SourceError } from "./source";

export const REQUEST_TIMEOUT_MS = 15_000;
/** A browser sends no more than 64 KB for a page that is gone. */
const MAX_LAST_BYTES = 60_000;

/** One request to the API. Whatever goes wrong is a SourceError. */
export async function ask<T>(path: string, init: RequestInit = {}): Promise<T> {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  let response: Response;
  try {
    response = await apiFetch(path, {
      ...init,
      signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
    });
  } catch {
    throw new SourceError({ isOffline: true });
  }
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

/**
 * A whole territory has no path, and the API does not accept an empty one. No file of a repository
 * is called like this.
 */
const TERRITORY = "/";

/** Exactly what the contract allows: nothing else is accepted. */
const itemOf = ({ path, role, position, size, color, hidden, note }: PersonalItem) => ({
  path: path === "" ? TERRITORY : path,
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
        // Nobody has written anything about this project: the page shows the facts.
        purposes: [],
        pages: [],
        actions: [],
        routes: [],
        steps: [],
      };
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
      const own = items.map((item) => (item.path === TERRITORY ? { ...item, path: "" } : item));
      return { items: own, version };
    },
    savePersonal: async (version, items, isLast = false) => {
      const wanted: PersonalizationRequest = { version, items: items.map(itemOf) };
      const body = JSON.stringify(wanted);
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
