// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CSRF_HEADER,
  UNAUTHENTICATED_EVENT,
  apiFetch,
  fetchMe,
  hasCsrfToken,
  setCsrfToken,
  signOut,
} from "./api";

const TOKEN = "test-csrf-value-not-a-secret";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function stubFetch(...responses: Array<Response | Error>) {
  const mock = vi.fn();

  for (const response of responses) {
    if (response instanceof Error) {
      mock.mockRejectedValueOnce(response);
    } else {
      mock.mockResolvedValueOnce(response);
    }
  }

  vi.stubGlobal("fetch", mock);
  return mock;
}

function sentInit(mock: ReturnType<typeof vi.fn>, call = 0): RequestInit & { headers: Headers } {
  return mock.mock.calls[call]![1] as RequestInit & { headers: Headers };
}

beforeEach(() => {
  setCsrfToken(undefined);
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  vi.unstubAllGlobals();
  setCsrfToken(undefined);
});

describe("apiFetch", () => {
  it("sends same-origin credentials and no CSRF header on GET, even with a token in memory", async () => {
    setCsrfToken(TOKEN);
    const mock = stubFetch(jsonResponse(200, {}));

    await apiFetch("/api/v1/health");

    const init = sentInit(mock);
    expect(mock.mock.calls[0]![0]).toBe("/api/v1/health");
    expect(init.credentials).toBe("same-origin");
    expect(init.method).toBe("GET");
    expect(init.headers.has(CSRF_HEADER)).toBe(false);
  });

  it("does not forward a caller-supplied CSRF header on GET", async () => {
    setCsrfToken(TOKEN);
    const mock = stubFetch(jsonResponse(200, {}));

    await apiFetch("/api/v1/health", { headers: { [CSRF_HEADER]: "from-caller" } });

    expect(sentInit(mock).headers.has(CSRF_HEADER)).toBe(false);
  });

  it.each(["POST", "PUT", "PATCH", "DELETE", "post"])(
    "adds the in-memory CSRF value on %s",
    async (method) => {
      setCsrfToken(TOKEN);
      const mock = stubFetch(new Response(null, { status: 204 }));

      await apiFetch("/api/v1/thing", { method, headers: { [CSRF_HEADER]: "from-caller" } });

      const init = sentInit(mock);
      expect(init.credentials).toBe("same-origin");
      expect(init.headers.get(CSRF_HEADER)).toBe(TOKEN);
    },
  );

  it("sends no CSRF header on POST when no value is in memory", async () => {
    const mock = stubFetch(new Response(null, { status: 204 }));

    await apiFetch("/api/v1/thing", { method: "POST" });

    expect(sentInit(mock).headers.has(CSRF_HEADER)).toBe(false);
  });

  it("on 401 forgets the CSRF value, signals it and goes to /sign-in", async () => {
    setCsrfToken(TOKEN);
    const listener = vi.fn();
    window.addEventListener(UNAUTHENTICATED_EVENT, listener);
    const lengthBefore = window.history.length;
    const mock = stubFetch(
      jsonResponse(401, { error: { code: "UNAUTHENTICATED" } }),
      new Response(null, { status: 204 }),
    );

    const response = await apiFetch("/api/v1/thing", { method: "POST" });
    await apiFetch("/api/v1/thing", { method: "POST" });

    window.removeEventListener(UNAUTHENTICATED_EVENT, listener);
    expect(response.status).toBe(401);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe("/sign-in");
    expect(window.history.length).toBe(lengthBefore);
    expect(hasCsrfToken()).toBe(false);
    expect(sentInit(mock, 1).headers.has(CSRF_HEADER)).toBe(false);
  });

  it("on 401 to the question who is signed in forgets the CSRF value, too, and stays", async () => {
    setCsrfToken(TOKEN);
    window.history.replaceState(null, "", "/");
    stubFetch(jsonResponse(401, { error: { code: "UNAUTHENTICATED" } }));

    await expect(fetchMe()).resolves.toEqual({ kind: "signed-out" });

    expect(hasCsrfToken()).toBe(false);
    expect(window.location.pathname).toBe("/");
  });

  it("on 401 while on /sign-in keeps the address and its query", async () => {
    window.history.replaceState(null, "", "/sign-in?error=not_allowed");
    stubFetch(jsonResponse(401, { error: { code: "UNAUTHENTICATED" } }));

    await apiFetch("/api/v1/auth/me");

    expect(window.location.pathname + window.location.search).toBe("/sign-in?error=not_allowed");
  });
});

describe("the CSRF value stays in memory only", () => {
  it("is never written to localStorage, sessionStorage or document.cookie", async () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const cookieSetter = vi.spyOn(document, "cookie", "set");
    const mock = stubFetch(
      jsonResponse(200, { user: { id: "u1", displayName: "Test User" }, csrfToken: TOKEN }),
      new Response(null, { status: 204 }),
    );

    await expect(fetchMe()).resolves.toEqual({
      kind: "signed-in",
      user: { displayName: "Test User" },
    });
    await apiFetch("/api/v1/thing", { method: "POST" });

    expect(sentInit(mock, 1).headers.get(CSRF_HEADER)).toBe(TOKEN);
    expect(setItem).not.toHaveBeenCalled();
    expect(cookieSetter).not.toHaveBeenCalled();
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(document.cookie).toBe("");
  });

  it("no web source file touches browser storage or document.cookie", () => {
    const sources = import.meta.glob<string>(["./*.{ts,tsx}", "!./*.test.{ts,tsx}"], {
      query: "?raw",
      import: "default",
      eager: true,
    });
    const names = Object.keys(sources);

    expect(names).toEqual(expect.arrayContaining(["./api.ts", "./App.tsx", "./pages.tsx"]));

    for (const name of names) {
      expect(sources[name], name).not.toMatch(
        /localStorage|sessionStorage|document\.cookie|indexedDB/,
      );
    }
  });
});

describe("fetchMe", () => {
  it("maps 401 to signed-out and 503 to not-configured", async () => {
    stubFetch(
      jsonResponse(401, { error: { code: "UNAUTHENTICATED" } }),
      jsonResponse(503, { error: { code: "AUTH_NOT_CONFIGURED" } }),
    );

    await expect(fetchMe()).resolves.toEqual({ kind: "signed-out" });
    await expect(fetchMe()).resolves.toEqual({ kind: "not-configured" });
    expect(hasCsrfToken()).toBe(false);
  });

  it("maps a network failure, other statuses and malformed bodies to error", async () => {
    stubFetch(
      new Error("network down"),
      jsonResponse(500, { error: { code: "INTERNAL_ERROR" } }),
      jsonResponse(400, { error: { code: "INVALID_COOKIE" } }),
      jsonResponse(200, { user: { displayName: "A" } }),
      jsonResponse(200, { user: {}, csrfToken: TOKEN }),
      new Response("not json", { status: 200 }),
    );

    for (let index = 0; index < 6; index += 1) {
      await expect(fetchMe()).resolves.toEqual({ kind: "error" });
    }

    expect(hasCsrfToken()).toBe(false);
  });
});

describe("signOut", () => {
  it("posts {} as JSON with the CSRF header and forgets the value on 204", async () => {
    setCsrfToken(TOKEN);
    const mock = stubFetch(new Response(null, { status: 204 }));

    await expect(signOut()).resolves.toBe(true);

    const [path, init] = mock.mock.calls[0]! as [string, RequestInit & { headers: Headers }];
    expect(path).toBe("/api/v1/auth/logout");
    expect(init.method).toBe("POST");
    expect(init.body).toBe("{}");
    expect(init.credentials).toBe("same-origin");
    expect(init.headers.get("Content-Type")).toBe("application/json");
    expect(init.headers.get(CSRF_HEADER)).toBe(TOKEN);
    expect(hasCsrfToken()).toBe(false);
  });

  it("reports failure on 403 and on a network error", async () => {
    setCsrfToken(TOKEN);
    stubFetch(jsonResponse(403, { error: { code: "CSRF_REJECTED" } }), new Error("down"));

    await expect(signOut()).resolves.toBe(false);
    await expect(signOut()).resolves.toBe(false);
  });
});
