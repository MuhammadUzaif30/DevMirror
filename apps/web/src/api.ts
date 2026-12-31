import { SIGN_IN_PATH, currentPathname, navigate } from "./navigation";

/**
 * The web app's only way to call the API.
 *
 * - credentials "same-origin": the browser sends the HttpOnly session cookie
 *   itself; nothing here reads or writes cookies.
 * - The CSRF value from GET /api/v1/auth/me lives in this module's memory
 *   only (never in web storage or a cookie). It is added as
 *   X-CSRF-Token on non-GET requests only.
 * - Any 401 forgets the CSRF value and sends the user to /sign-in. Only the
 *   question who is signed in does not: "nobody" is an answer to it, and App
 *   knows which pages are there for everybody.
 */

const ME_PATH = "/api/v1/auth/me";

export const CSRF_HEADER = "X-CSRF-Token";

/** Fired on window when any API call answers 401. */
export const UNAUTHENTICATED_EVENT = "devmirror:unauthenticated";

let csrfToken: string | undefined;

export function setCsrfToken(value: string | undefined): void {
  csrfToken = value;
}

/** For tests and the sign-out flow. */
export function hasCsrfToken(): boolean {
  return csrfToken !== undefined;
}

export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const method = (init.method ?? "GET").toUpperCase();
  const headers = new Headers(init.headers);

  // Never forward a caller-supplied value; only the in-memory one is sent.
  headers.delete(CSRF_HEADER);

  if (method !== "GET" && csrfToken !== undefined) {
    headers.set(CSRF_HEADER, csrfToken);
  }

  const response = await fetch(path, {
    ...init,
    method,
    headers,
    credentials: "same-origin",
  });

  if (response.status === 401) {
    csrfToken = undefined;
    window.dispatchEvent(new Event(UNAUTHENTICATED_EVENT));

    // Keep the current address (and its ?error=) when already on /sign-in.
    if (path !== ME_PATH && currentPathname() !== SIGN_IN_PATH) {
      navigate(SIGN_IN_PATH, { replace: true });
    }
  }

  return response;
}

export interface SignedInUser {
  displayName: string;
}

export type MeResult =
  | { kind: "signed-in"; user: SignedInUser }
  | { kind: "signed-out" }
  | { kind: "not-configured" }
  | { kind: "error" };

/** GET /api/v1/auth/me; on 200 keeps the CSRF value in memory. */
export async function fetchMe(signal?: AbortSignal): Promise<MeResult> {
  let response: Response;

  try {
    response = await apiFetch(ME_PATH, signal === undefined ? {} : { signal });
  } catch (error) {
    if (signal?.aborted) {
      throw error;
    }

    return { kind: "error" };
  }

  if (response.status === 401) {
    return { kind: "signed-out" };
  }

  if (response.status === 503) {
    return { kind: "not-configured" };
  }

  if (response.status !== 200) {
    return { kind: "error" };
  }

  let body: unknown;

  try {
    body = await response.json();
  } catch {
    return { kind: "error" };
  }

  const record = body as { user?: { displayName?: unknown }; csrfToken?: unknown } | null;
  const displayName = record?.user?.displayName;
  const token = record?.csrfToken;

  if (typeof displayName !== "string" || typeof token !== "string" || token === "") {
    return { kind: "error" };
  }

  setCsrfToken(token);

  return { kind: "signed-in", user: { displayName } };
}

/**
 * POST /api/v1/auth/logout. True when the session is gone (204, or 401: it
 * had already ended); the CSRF value is forgotten either way.
 */
export async function signOut(): Promise<boolean> {
  let response: Response;

  try {
    response = await apiFetch("/api/v1/auth/logout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
  } catch {
    return false;
  }

  if (response.status === 204 || response.status === 401) {
    setCsrfToken(undefined);
    return true;
  }

  return false;
}
