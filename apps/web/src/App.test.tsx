// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("App API connection", () => {
  it("reports a successful response from the API", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ status: "ok", service: "api" }),
      }),
    );

    render(<App />);

    expect(await screen.findByText("Connected to the API")).toBeTruthy();
    expect(screen.getByText("Health check: ok (api)")).toBeTruthy();
    expect(fetch).toHaveBeenCalledWith(
      "/api/v1/health",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("reports when the API cannot be reached", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network unavailable")));

    render(<App />);

    expect(
      await screen.findByText("API unavailable. Check that the API service is running."),
    ).toBeTruthy();
  });
});
