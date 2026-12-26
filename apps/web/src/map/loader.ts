import { useEffect, useState } from "react";
import { apiFetch } from "../api";

export const LOAD_TIMEOUT_MS = 15_000;

export type Loaded<T> =
  | { kind: "ok"; value: T }
  | { kind: "error"; code: string | undefined; retryAt: string | undefined };

/** Reads one address of the API. Never rejects. */
async function load<T>(url: string): Promise<Loaded<T>> {
  try {
    const response = await apiFetch(url, { signal: AbortSignal.timeout(LOAD_TIMEOUT_MS) });
    const body = (await response.json()) as unknown;

    if (response.ok) {
      return { kind: "ok", value: body as T };
    }

    const { code, retryAt } =
      (body as { error?: { code?: unknown; retryAt?: unknown } }).error ?? {};
    return {
      kind: "error",
      code: typeof code === "string" ? code : undefined,
      retryAt: typeof retryAt === "string" ? retryAt : undefined,
    };
  } catch {
    return { kind: "error", code: undefined, retryAt: undefined };
  }
}

/**
 * Answers that were loaded for this page. A finished analysis never changes, so
 * going back to a folder needs no request. What failed is asked for again.
 * Only the last `keep` answers are kept.
 */
export function createLoader(keep = Infinity) {
  const answers = new Map<string, Promise<Loaded<unknown>>>();

  return <T>(url: string): Promise<Loaded<T>> => {
    const known = answers.get(url) as Promise<Loaded<T>> | undefined;

    if (known) {
      return known;
    }

    const answer = load<T>(url);
    answers.set(url, answer);
    for (const oldest of answers.keys()) {
      if (answers.size <= keep) break;
      answers.delete(oldest);
    }
    void answer.then(({ kind }) => {
      if (kind === "error") answers.delete(url);
    });
    return answer;
  };
}

export type Loader = ReturnType<typeof createLoader>;

const quiet = new WeakMap<Loader, Map<string, Promise<unknown>>>();

/**
 * For what the page can do without: undefined if it could not be loaded, and then it
 * is not asked for again.
 */
export function quietly<T>(loader: Loader, url: string): Promise<T | undefined> {
  const answers = quiet.get(loader) ?? new Map<string, Promise<unknown>>();
  quiet.set(loader, answers);
  const known = answers.get(url) as Promise<T | undefined> | undefined;

  if (known) {
    return known;
  }

  const answer = loader<T>(url).then((loaded) => (loaded.kind === "ok" ? loaded.value : undefined));
  answers.set(url, answer);
  return answer;
}

/** Lets `quietly` ask once more for what could not be loaded. */
export function forget(loader: Loader, url: string): void {
  quiet.get(loader)?.delete(url);
}

/** The answer for `url`, undefined while it is on its way. Nothing is loaded without a `url`. */
export function useLoaded<T>(
  loader: Loader,
  url: string | undefined,
): [answer: Loaded<T> | undefined, retry: () => void] {
  const [answer, setAnswer] = useState<{ url: string; attempt: number; loaded: Loaded<T> }>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;

    if (url !== undefined) {
      void loader<T>(url).then((loaded) => {
        if (current) setAnswer({ url, attempt, loaded });
      });
    }

    return () => {
      current = false;
    };
  }, [loader, url, attempt]);

  return [
    answer !== undefined && answer.url === url && answer.attempt === attempt
      ? answer.loaded
      : undefined,
    () => setAttempt((value) => value + 1),
  ];
}
