/**
 * What DevMirror needs from an AI: one question with fixed instructions, and
 * JSON in a fixed form as the answer. The model gets no tools. Everything that
 * comes back is untrusted: whoever asks has to check it.
 */

export interface AiRequest {
  /** Written by us. Never contains anything from a repository. */
  instructions: string;
  /** Facts and code: data from a stranger's repository. */
  input: string;
  /** JSON schema of the answer. */
  schema: Readonly<Record<string, unknown>>;
  /** Aborts the request; the promise then rejects with the signal's reason. */
  signal: AbortSignal;
}

export interface AiAnswer {
  json: unknown;
  inputTokens: number;
  outputTokens: number;
}

export interface AiProvider {
  model: string;
  ask(request: AiRequest): Promise<AiAnswer>;
}

export const AI_ERROR_CODES = [
  /** Overloaded, or too many requests in one minute. Later it can work. */
  "BUSY",
  /** The provider allows no more requests today. */
  "DAY_LIMIT",
  /** The answer suggests that this would cost money. Nothing more is asked today. */
  "COSTS",
  /** The key, the model or the request was not accepted. Asking again changes nothing. */
  "REFUSED",
  /** No answer: the network, or the time limit. */
  "NO_ANSWER",
  /** An answer that is cut off, too large or not JSON. */
  "BAD_ANSWER",
  /** More than may be sent. Nothing was sent. */
  "TOO_LARGE",
] as const;
export type AiErrorCode = (typeof AI_ERROR_CODES)[number];

/** Its message is safe to log: a code and a status, never a text of the provider. */
export class AiError extends Error {
  readonly code: AiErrorCode;
  readonly status: number | null;

  constructor(code: AiErrorCode, status: number | null = null) {
    super(`AI request failed: ${code}${status === null ? "" : ` (status ${status})`}.`);
    this.name = "AiError";
    this.code = code;
    this.status = status;
  }
}
