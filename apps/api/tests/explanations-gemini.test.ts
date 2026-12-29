import dns from "node:dns";
import { request as httpsRequest } from "node:https";
import { describe, expect, it } from "vitest";
import {
  type AiFetch,
  createGeminiProvider,
  GEMINI_MAX_REQUEST_BYTES,
  GEMINI_MAX_RESPONSE_BYTES,
  GEMINI_URL,
} from "../src/explanations/gemini.js";
import type { AiRequest } from "../src/explanations/provider.js";
import { REAL_AI_MESSAGE, takeAttempts } from "./no-real-ai.js";

const KEY = "AIza-fake-key-for-tests";
const request = (more: Partial<AiRequest> = {}): AiRequest => ({
  instructions: "Explain the items.",
  input: "R1: route GET /loans",
  schema: { type: "object" },
  signal: new AbortController().signal,
  ...more,
});
const completed = (text: string) => ({
  status: "completed",
  steps: [
    { type: "thought", content: [{ type: "text", text: "not a part of the answer" }] },
    { type: "model_output", content: [{ type: "text", text }] },
  ],
  usage: { total_input_tokens: 100, total_output_tokens: 20, total_thought_tokens: 30 },
});
const answering =
  (body: unknown, status = 200): AiFetch =>
  () =>
    Promise.resolve(
      new Response(typeof body === "string" ? body : JSON.stringify(body), { status }),
    );
const provider = (fetch: AiFetch, timeoutMs?: number) =>
  createGeminiProvider({
    key: KEY,
    model: "gemini-helium",
    fetch,
    ...(timeoutMs && { timeoutMs }),
  });

/** The message of whatever `ask` rejects with. */
const messageOf = (work: Promise<unknown>) =>
  work.then(
    () => "no error",
    (error: Error) => `${error.name}: ${error.message}`,
  );

describe("the adapter for Gemini", () => {
  it("sends one request to Google, with the key in a header and nowhere else", async () => {
    const calls: [string, RequestInit][] = [];
    const answer = await provider((url, init) => {
      calls.push([url, init]);
      return answering(completed('{"items":[]}'))(url, init);
    }).ask(request());

    expect(answer).toEqual({ json: { items: [] }, inputTokens: 100, outputTokens: 50 });
    expect(calls).toHaveLength(1);
    const [url, init] = calls[0] as [string, RequestInit];
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/interactions");
    expect(url).toBe(GEMINI_URL);
    expect(init).toMatchObject({ method: "POST", redirect: "error" });
    expect(init.headers).toMatchObject({ "x-goog-api-key": KEY });
    expect(init.body).not.toContain(KEY);
    // No tools, nothing kept by Google, and the input is not a part of the instructions.
    expect(JSON.parse(init.body as string)).toEqual({
      model: "gemini-helium",
      input: "R1: route GET /loans",
      system_instruction: "Explain the items.",
      store: false,
      generation_config: { thinking_level: "medium" },
      response_format: {
        type: "text",
        mime_type: "application/json",
        schema: { type: "object" },
      },
    });
  });

  it.each([
    [503, { error: { code: "service_unavailable", message: "high demand" } }, "BUSY"],
    [500, "<html>", "BUSY"],
    [429, { error: { code: "too_many_requests", message: "limit: 5 per minute" } }, "BUSY"],
    [
      429,
      { error: { code: "too_many_requests", message: "limit: 20 requests per day on Free Tier" } },
      "DAY_LIMIT",
    ],
    [429, { error: { code: "quota_exceeded", message: "" } }, "DAY_LIMIT"],
    [402, { error: { code: "payment_required" } }, "COSTS"],
    [403, { error: { code: "billing_disabled" } }, "COSTS"],
    [400, { error: { code: "invalid_request" } }, "REFUSED"],
    [401, {}, "REFUSED"],
    [404, null, "REFUSED"],
  ])("understands status %i with %j as %s", async (status, body, code) => {
    await expect(provider(answering(body, status)).ask(request())).rejects.toMatchObject({
      code,
      status,
    });
  });

  it.each([
    ["no JSON at all", "hello"],
    ["an answer that was cut off", { ...completed("{}"), status: "incomplete" }],
    ["a text that is no JSON", completed('{"items": [')],
    ["an answer without a text", { status: "completed", steps: "none" }],
    ["too much", completed(JSON.stringify("x".repeat(GEMINI_MAX_RESPONSE_BYTES)))],
  ])("refuses %s", async (_name, body) => {
    await expect(provider(answering(body)).ask(request())).rejects.toMatchObject({
      code: "BAD_ANSWER",
    });
  });

  it("sends nothing that is too large", async () => {
    let calls = 0;
    const input = "x".repeat(GEMINI_MAX_REQUEST_BYTES);
    const count: AiFetch = () => {
      calls += 1;
      return Promise.reject(new Error("never"));
    };
    await expect(provider(count).ask(request({ input }))).rejects.toMatchObject({
      code: "TOO_LARGE",
    });
    expect(calls).toBe(0);
  });

  it("gives up after the time limit, and at once when it is cancelled", async () => {
    const never: AiFetch = (_url, { signal }) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason as Error));
      });
    await expect(provider(never, 20).ask(request())).rejects.toMatchObject({ code: "NO_ANSWER" });

    const controller = new AbortController();
    const asked = provider(never).ask(request({ signal: controller.signal }));
    controller.abort(new Error("deleted"));
    await expect(asked).rejects.toThrow("deleted");
  });

  it("never repeats the key or the words of the provider in an error", async () => {
    const texts = await Promise.all([
      messageOf(
        provider(answering({ error: { code: "x", message: `bad key ${KEY}` } }, 400)).ask(
          request(),
        ),
      ),
      messageOf(provider(() => Promise.reject(new Error(`header ${KEY}`))).ask(request())),
    ]);
    expect(texts).toEqual([
      "AiError: AI request failed: REFUSED (status 400).",
      "AiError: AI request failed: NO_ANSWER.",
    ]);
  });
});

describe("the guard against real calls in tests", () => {
  it("stops the adapter with its own fetch, although the adapter catches the error", async () => {
    const real = createGeminiProvider({ key: KEY, model: "gemini-helium" });
    await expect(real.ask(request())).rejects.toMatchObject({ code: "NO_ANSWER" });
    expect(takeAttempts()).toBe(1);
  });

  it("stops every other way that looks the name up", async () => {
    const looked = await new Promise((resolve) => {
      dns.lookup("generativelanguage.googleapis.com", (error) => resolve(error?.message));
    });
    expect(looked).toBe(REAL_AI_MESSAGE);
    const asked = await new Promise((resolve) => {
      httpsRequest(GEMINI_URL)
        .on("error", (error) => resolve(error.message))
        .end();
    });
    expect(asked).toBe(REAL_AI_MESSAGE);
    expect(takeAttempts()).toBe(2);
  });
});
