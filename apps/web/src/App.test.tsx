// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { CSRF_HEADER, setCsrfToken } from "./api";
import { GENERIC_SIGN_IN_ERROR } from "./sign-in-errors";

const TOKEN = "test-csrf-value-not-a-secret";

type Route = (init: RequestInit & { headers: Headers }) => Response | Promise<Response>;

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const signedIn =
  (displayName = "Test User") =>
  () =>
    jsonResponse(200, { user: { id: "u1", displayName }, csrfToken: TOKEN });
const unauthenticated = () => jsonResponse(401, { error: { code: "UNAUTHENTICATED" } });
const noAnalyses = () => jsonResponse(200, { runs: [] });
const health = () => jsonResponse(200, { status: "ok", service: "api" });

/** A fetch stub answering by "METHOD path". Unknown routes fail the test. */
function stubApi(routes: Record<string, Route>) {
  const mock = vi.fn(async (path: string, init: RequestInit & { headers: Headers }) => {
    const key = `${init.method ?? "GET"} ${path}`;
    const route = routes[key] ?? (key === "GET /api/v1/analysis" ? noAnalyses : undefined);

    if (route === undefined) {
      throw new Error(`Unexpected request ${init.method} ${path}`);
    }

    return route(init);
  });

  vi.stubGlobal("fetch", mock);
  return mock;
}

function goTo(path: string) {
  window.history.replaceState(null, "", path);
}

function address() {
  return window.location.pathname + window.location.search;
}

beforeEach(() => {
  setCsrfToken(undefined);
  goTo("/");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setCsrfToken(undefined);
});

describe("App sign-in state", () => {
  it("on 200 shows the app with the display name and a Sign out button", async () => {
    const mock = stubApi({ "GET /api/v1/auth/me": signedIn(), "GET /api/v1/health": health });

    render(<App />);

    expect(await screen.findByTestId("display-name")).toHaveProperty("textContent", "Test User");
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
    expect(await screen.findByRole("heading", { name: "Your projects" })).toBeTruthy();
    // That everything works is not worth a word.
    expect(screen.queryByText(/does not answer right now/)).toBeNull();
    const meInit = mock.mock.calls.find(([path]) => path === "/api/v1/auth/me")![1];
    expect(meInit.credentials).toBe("same-origin");
    expect(meInit.headers.has(CSRF_HEADER)).toBe(false);
    expect(address()).toBe("/");
  });

  it("says it if the server does not answer", async () => {
    stubApi({
      "GET /api/v1/auth/me": signedIn(),
      "GET /api/v1/health": () => jsonResponse(503, { status: "down", service: "api" }),
    });

    render(<App />);

    expect(await screen.findByText(/does not answer right now/)).toBeTruthy();
  });

  it("renders a display name as text, never as markup", async () => {
    stubApi({
      "GET /api/v1/auth/me": signedIn("<img src=x onerror=alert(1)>"),
      "GET /api/v1/health": health,
    });

    const { container } = render(<App />);

    expect((await screen.findByTestId("display-name")).textContent).toBe(
      "<img src=x onerror=alert(1)>",
    );
    expect(container.querySelector("img")).toBeNull();
  });

  it("on 401 goes from a deep link to /sign-in and shows the two provider links", async () => {
    goTo("/project/00000000-0000-4000-8000-000000000001?tab=flow");
    stubApi({ "GET /api/v1/auth/me": unauthenticated });

    render(<App />);

    expect(await screen.findByRole("heading", { name: "Sign in to DevMirror" })).toBeTruthy();
    expect(address()).toBe("/sign-in");
    expect(screen.getByRole("link", { name: "Sign in with Google" }).getAttribute("href")).toBe(
      "/api/v1/auth/google",
    );
    expect(screen.getByRole("link", { name: "Sign in with GitHub" }).getAttribute("href")).toBe(
      "/api/v1/auth/github",
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("on 503 shows the fixed not-configured page", async () => {
    goTo("/sign-in");
    stubApi({
      "GET /api/v1/auth/me": () => jsonResponse(503, { error: { code: "AUTH_NOT_CONFIGURED" } }),
    });

    render(<App />);

    expect(await screen.findByRole("heading", { name: "Sign-in is not configured" })).toBeTruthy();
    // Nothing to sign in with, only ways to the page that needs no account.
    expect(screen.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
      "/",
      "/",
    ]);
  });

  it("on another failure shows an unavailable page with a working retry", async () => {
    goTo("/sign-in");
    let calls = 0;
    stubApi({
      "GET /api/v1/auth/me": () => {
        calls += 1;
        return calls === 1
          ? jsonResponse(500, { error: { code: "INTERNAL_ERROR" } })
          : unauthenticated();
      },
    });

    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));

    expect(await screen.findByRole("heading", { name: "Sign in to DevMirror" })).toBeTruthy();
  });

  it("when already signed in, /sign-in goes to /", async () => {
    goTo("/sign-in");
    stubApi({ "GET /api/v1/auth/me": signedIn(), "GET /api/v1/health": health });

    render(<App />);

    expect(await screen.findByTestId("display-name")).toBeTruthy();
    await waitFor(() => expect(address()).toBe("/"));
  });
});

describe("the sign-in page error message", () => {
  it.each([
    ["not_allowed", "This account is not allowed to use DevMirror."],
    ["sign_in_failed", "Sign-in failed. Please try again."],
    [
      "provider_unavailable",
      "The sign-in provider is unavailable right now. Please try again later.",
    ],
    ["something_else", GENERIC_SIGN_IN_ERROR],
  ])("?error=%s shows a fixed message", async (code, message) => {
    goTo(`/sign-in?error=${code}`);
    stubApi({ "GET /api/v1/auth/me": unauthenticated });

    render(<App />);

    expect((await screen.findByRole("alert")).textContent).toBe(message);
    expect(address()).toBe(`/sign-in?error=${code}`);
  });

  it("never renders query text (XSS)", async () => {
    const payload = "<img src=x onerror=alert(1)>";
    goTo(`/sign-in?error=${encodeURIComponent(payload)}`);
    stubApi({ "GET /api/v1/auth/me": unauthenticated });

    const { container } = render(<App />);

    expect((await screen.findByRole("alert")).textContent).toBe(GENERIC_SIGN_IN_ERROR);
    expect(container.querySelector("img")).toBeNull();
    expect(container.innerHTML).not.toContain("onerror");
    expect(container.textContent).not.toContain(payload);
    expect(container.textContent).not.toContain("alert(1)");
  });

  it("never renders a raw (unencoded) query either", async () => {
    goTo("/sign-in?error=<script>alert(1)</script>");
    stubApi({ "GET /api/v1/auth/me": unauthenticated });

    const { container } = render(<App />);

    expect((await screen.findByRole("alert")).textContent).toBe(GENERIC_SIGN_IN_ERROR);
    expect(container.querySelector("script")).toBeNull();
    expect(container.textContent).not.toContain("alert(1)");
  });
});

describe("the sign-in page", () => {
  it("says what the two are used for, what is kept, and who can sign in", async () => {
    goTo("/sign-in");
    stubApi({ "GET /api/v1/auth/me": unauthenticated });
    const { container } = render(<App />);
    await screen.findByRole("heading", { name: "Sign in to DevMirror" });
    const words = container.textContent;
    expect(words).toContain("only its owner can sign in");
    // Whole sentences: each of them has to be true for what the API does.
    expect([...container.querySelectorAll("dd")].map((one) => one.textContent)).toEqual([
      "DevMirror asks for your email address and the ID of your account. Nothing else.",
      "DevMirror reads your name or user name, the ID of your account and, if GitHub gives it, your email address. Then it gives back the key it used for that. It gets no access to your repositories.",
      "These details, to know you again. No password, and no key to your account. A cookie keeps you signed in, for 24 hours at most.",
      "The files of public GitHub projects that you choose. It cannot change them. It keeps names, short texts and connections, not the files. If AI texts are turned on, parts of this public code go to an AI service.",
    ]);
    const links = screen.getAllByRole("link").map((link) => link.getAttribute("href"));
    expect(links).toEqual(["/", "/api/v1/auth/google", "/api/v1/auth/github"]);
  });
});

describe("sign out", () => {
  it("posts the logout with JSON {}, the CSRF header, then shows /sign-in", async () => {
    const mock = stubApi({
      "GET /api/v1/auth/me": signedIn(),
      "GET /api/v1/health": health,
      "POST /api/v1/auth/logout": () => new Response(null, { status: 204 }),
    });

    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));

    expect(await screen.findByRole("heading", { name: "Sign in to DevMirror" })).toBeTruthy();
    expect(address()).toBe("/sign-in");
    const init = mock.mock.calls.find(([path]) => path === "/api/v1/auth/logout")![1];
    expect(init.method).toBe("POST");
    expect(init.body).toBe("{}");
    expect(init.credentials).toBe("same-origin");
    expect(init.headers.get("Content-Type")).toBe("application/json");
    expect(init.headers.get(CSRF_HEADER)).toBe(TOKEN);
  });

  it("a 401 from logout (session already gone) also ends at /sign-in", async () => {
    stubApi({
      "GET /api/v1/auth/me": signedIn(),
      "GET /api/v1/health": health,
      "POST /api/v1/auth/logout": unauthenticated,
    });

    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));

    expect(await screen.findByRole("heading", { name: "Sign in to DevMirror" })).toBeTruthy();
    expect(address()).toBe("/sign-in");
  });

  it("a refused logout keeps the user on the page and says so", async () => {
    stubApi({
      "GET /api/v1/auth/me": signedIn(),
      "GET /api/v1/health": health,
      "POST /api/v1/auth/logout": () => jsonResponse(403, { error: { code: "CSRF_REJECTED" } }),
    });

    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Sign-out failed. Please try again.",
    );
    expect(address()).toBe("/");
  });
});

describe("a 401 from any later API call", () => {
  it("sends a signed-in user to /sign-in", async () => {
    stubApi({ "GET /api/v1/auth/me": signedIn(), "GET /api/v1/health": unauthenticated });

    render(<App />);

    expect(await screen.findByRole("heading", { name: "Sign in to DevMirror" })).toBeTruthy();
    await waitFor(() => expect(address()).toBe("/sign-in"));
  });
});

describe("the address of a map", () => {
  it("is kept, but no other unknown one", async () => {
    const id = "00000000-0000-4000-8000-000000000001";
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    stubApi({
      "GET /api/v1/auth/me": signedIn(),
      "GET /api/v1/health": health,
      [`GET /api/v1/analysis/${id}`]: () => jsonResponse(404, { error: { code: "NOT_FOUND" } }),
    });
    goTo(`/map/${id}?in=src`);
    render(<App />);
    expect(await screen.findByText("Not found", {}, { timeout: 5000 })).toBeTruthy();
    expect(address()).toBe(`/map/${id}?in=src`);
    // Back to the projects, without loading the page again.
    fireEvent.click(screen.getByRole("link", { name: "Back to your projects" }));
    expect(await screen.findByRole("heading", { name: "Your projects" })).toBeTruthy();
    expect(address()).toBe("/");
    cleanup();

    goTo("/map/unknown");
    render(<App />);
    await waitFor(() => expect(address()).toBe("/"));
  });
});
