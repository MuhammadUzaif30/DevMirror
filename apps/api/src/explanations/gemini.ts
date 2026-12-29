import { type AiAnswer, AiError, type AiProvider, type AiRequest } from "./provider.js";

/** Google's official API, and the only address this file ever contacts. */
export const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";
export const GEMINI_API_REVISION = "2026-05-20";

/**
 * Slow answers took up to three and a half minutes in the test. Node's fetch
 * itself gives up after five minutes, so a longer limit would not work.
 */
export const GEMINI_TIMEOUT_MS = 290_000;
/** Instructions, input and schema together. */
export const GEMINI_MAX_REQUEST_BYTES = 400_000;
export const GEMINI_MAX_RESPONSE_BYTES = 2_000_000;

export type AiFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface GeminiOptions {
  key: string;
  model: string;
  fetch?: AiFetch;
  timeoutMs?: number;
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const listOf = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isObject) : []);
const textOf = (value: unknown): string => (typeof value === "string" ? value : "");
const countOf = (value: unknown): number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;

/** The body as text, or an error as soon as it gets too large. */
async function readLimited(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;

  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;

    if (size > GEMINI_MAX_RESPONSE_BYTES) {
      throw new AiError("BAD_ANSWER", response.status);
    }

    chunks.push(chunk);
  }

  return Buffer.concat(chunks).toString("utf8");
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** What went wrong, from the status and the provider's own words, which go no further. */
function failure(status: number, body: unknown): AiError {
  const error = isObject(body) && isObject(body.error) ? body.error : {};
  const code = textOf(error.code) || textOf(error.status);
  const message = textOf(error.message);

  if (status === 402 || /billing|payment/i.test(code)) {
    return new AiError("COSTS", status);
  }

  if (status === 429) {
    const isDaily = code === "quota_exceeded" || /per ?day|daily/i.test(message);
    return new AiError(isDaily ? "DAY_LIMIT" : "BUSY", status);
  }

  return new AiError(status >= 500 || status === 408 ? "BUSY" : "REFUSED", status);
}

function answerOf(status: number, body: unknown): AiAnswer {
  if (!isObject(body) || body.status !== "completed") {
    throw new AiError("BAD_ANSWER", status);
  }

  const text = listOf(body.steps)
    .filter((step) => step.type === "model_output")
    .flatMap((step) => listOf(step.content))
    .filter((part) => part.type === "text")
    .map((part) => textOf(part.text))
    .join("");
  const json = parsed(text);

  if (json === undefined) {
    throw new AiError("BAD_ANSWER", status);
  }

  const usage = isObject(body.usage) ? body.usage : {};
  return {
    json,
    inputTokens: countOf(usage.total_input_tokens),
    // Google counts what the model thinks like what it writes.
    outputTokens: countOf(usage.total_output_tokens) + countOf(usage.total_thought_tokens),
  };
}

/**
 * Gemini over plain fetch. The key travels in a header, only to GEMINI_URL and
 * never after a redirect. Google keeps nothing of the conversation (`store`).
 * One call is one request: whoever calls counts it, and decides about a retry.
 */
export function createGeminiProvider({
  key,
  model,
  fetch: send = (url, init) => fetch(url, init),
  timeoutMs = GEMINI_TIMEOUT_MS,
}: GeminiOptions): AiProvider {
  return {
    model,

    async ask({ instructions, input, schema, signal }: AiRequest): Promise<AiAnswer> {
      signal.throwIfAborted();
      const body = JSON.stringify({
        model,
        input,
        system_instruction: instructions,
        store: false,
        generation_config: { thinking_level: "medium" },
        response_format: { type: "text", mime_type: "application/json", schema },
      });

      if (Buffer.byteLength(body) > GEMINI_MAX_REQUEST_BYTES) {
        throw new AiError("TOO_LARGE");
      }

      try {
        const response = await send(GEMINI_URL, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
          headers: {
            "content-type": "application/json",
            "x-goog-api-key": key,
            "api-revision": GEMINI_API_REVISION,
          },
          body,
        });
        const answer = parsed(await readLimited(response));

        if (response.status !== 200) {
          throw failure(response.status, answer);
        }

        return answerOf(response.status, answer);
      } catch (error) {
        signal.throwIfAborted();
        // The error of fetch can name an address or a header: only its place in the list counts.
        throw error instanceof AiError ? error : new AiError("NO_ANSWER");
      }
    },
  };
}
