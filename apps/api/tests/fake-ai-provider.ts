import {
  type AiAnswer,
  AiError,
  type AiErrorCode,
  type AiProvider,
  type AiRequest,
} from "../src/explanations/provider.js";

type Reply = { json: unknown } | { fails: AiErrorCode } | ((request: AiRequest) => unknown);

/** Answers from a list, for tests only. One reply for each request; without one it fails. */
export function createFakeAiProvider(...replies: Reply[]) {
  const requests: AiRequest[] = [];
  const provider: AiProvider = {
    model: "fake-model",
    ask(request): Promise<AiAnswer> {
      requests.push(request);
      const reply = replies.shift();

      if (reply === undefined) {
        return Promise.reject(new Error("The fake AI has no reply left."));
      }

      if ("fails" in reply) {
        return Promise.reject(new AiError(reply.fails, 503));
      }

      const json = typeof reply === "function" ? reply(request) : reply.json;
      return Promise.resolve({ json, inputTokens: 1000, outputTokens: 100 });
    },
  };
  return { provider, requests };
}
