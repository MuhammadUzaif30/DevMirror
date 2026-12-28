import { describe, expect, it, vi } from "vitest";
import { type AiRequestCounter, AiLimitError, withLimits } from "../src/explanations/limits.js";
import type { AiRequest } from "../src/explanations/provider.js";
import { createFakeAiProvider } from "./fake-ai-provider.js";

const request = (signal = new AbortController().signal): AiRequest => ({
  instructions: "Explain.",
  input: "R1",
  schema: {},
  signal,
});

function counter(more: Partial<AiRequestCounter> = {}) {
  const log: string[] = [];
  const limits: AiRequestCounter = {
    reserve: (model) => {
      log.push(`reserve ${model}`);
      return Promise.resolve("id");
    },
    finish: (id, outcome, answer) => {
      log.push(`finish ${id} ${outcome} ${answer?.inputTokens ?? "-"}`);
      return Promise.resolve();
    },
    ...more,
  };
  return { limits, log };
}

describe("a provider with limits", () => {
  it("counts before it asks, and records what became of it", async () => {
    const { limits, log } = counter();
    const { provider } = createFakeAiProvider(() => {
      log.push("asked");
      return { ok: true };
    });
    await expect(withLimits(provider, limits).ask(request())).resolves.toMatchObject({
      json: { ok: true },
    });
    expect(log).toEqual(["reserve fake-model", "asked", "finish id OK 1000"]);
  });

  it.each(["BUSY", "DAY_LIMIT", "COSTS", "REFUSED", "BAD_ANSWER"] as const)(
    "records a request that ended with %s, and passes the error on",
    async (code) => {
      const { limits, log } = counter();
      const { provider } = createFakeAiProvider({ fails: code });
      await expect(withLimits(provider, limits).ask(request())).rejects.toMatchObject({ code });
      expect(log).toEqual(["reserve fake-model", `finish id ${code} -`]);
    },
  );

  it("sends nothing when a limit is reached, or when counting fails", async () => {
    for (const error of [new AiLimitError("DAY", new Date()), new Error("no database")]) {
      const { limits } = counter({ reserve: () => Promise.reject(error) });
      const { provider, requests } = createFakeAiProvider({ json: {} });
      await expect(withLimits(provider, limits).ask(request())).rejects.toBe(error);
      expect(requests).toEqual([]);
    }
  });

  it("does not count a request that was cancelled before", async () => {
    const { limits, log } = counter();
    const { provider } = createFakeAiProvider({ json: {} });
    const signal = AbortSignal.abort(new Error("deleted"));
    await expect(withLimits(provider, limits).ask(request(signal))).rejects.toThrow("deleted");
    expect(log).toEqual([]);
  });

  it("records a request that was cancelled while it ran", async () => {
    const { limits, log } = counter();
    const controller = new AbortController();
    const provider = {
      model: "fake-model",
      ask: () => {
        controller.abort(new Error("deleted"));
        return Promise.reject(new Error("deleted"));
      },
    };
    await expect(withLimits(provider, limits).ask(request(controller.signal))).rejects.toThrow();
    expect(log).toEqual(["reserve fake-model", "finish id CANCELLED -"]);
  });

  it("keeps an answer whose result could not be written down, and says so without details", async () => {
    const onError = vi.fn();
    const { limits } = counter({ finish: () => Promise.reject(new Error("secret detail")) });
    const { provider } = createFakeAiProvider({ json: 1 });
    await expect(withLimits(provider, limits, onError).ask(request())).resolves.toMatchObject({
      json: 1,
    });
    expect(onError).toHaveBeenCalledWith(
      "DevMirror worker: the result of an AI request was not recorded.",
    );
  });
});
