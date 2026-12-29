import { expect, it } from "vitest";

// It must not import the guard: this shows that vitest.config.ts loads it for
// every test file. What it stops is in explanations-gemini.test.ts.
it("every test file runs with the guard against real AI calls", () => {
  expect(globalThis.fetch.name).toBe("guardedFetch");
});
