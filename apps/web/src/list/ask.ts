import type { AnalysisRun, AnalysisRunsResponse } from "@devmirror/shared";
import { requestErrorMessage } from "../analysis-text";
import { apiFetch } from "../api";

export const REQUEST_TIMEOUT_MS = 15_000;

/** Sends a state-changing request; returns a message if it failed. */
export async function send(
  method: "POST" | "DELETE",
  path: string,
  body = {},
): Promise<string | null> {
  try {
    const response = await apiFetch(path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (response.ok) {
      return null;
    }

    const answer = (await response.json()) as { error?: { code?: unknown; retryAt?: unknown } };
    return requestErrorMessage(answer.error?.code, answer.error?.retryAt);
  } catch {
    return requestErrorMessage(undefined);
  }
}

/** Undefined if the list could not be loaded. */
export async function loadRuns(): Promise<AnalysisRun[] | undefined> {
  try {
    const response = await apiFetch("/api/v1/analysis", {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    return response.ok ? ((await response.json()) as AnalysisRunsResponse).runs : undefined;
  } catch {
    return undefined;
  }
}
