import { type KeyObject, generateKeyPairSync } from "node:crypto";
import type { FetchLike } from "../src/github/http.js";

/**
 * Throwaway test keys, generated in memory for each test run. No real GitHub
 * App key is ever read by the tests.
 */
export function throwawayRsaKeyPair(modulusLength = 2048): {
  privateKey: KeyObject;
  publicKey: KeyObject;
} {
  return generateKeyPairSync("rsa", { modulusLength });
}

export interface RecordedCall {
  url: string;
  init: RequestInit;
  headers: Record<string, string>;
  body: string | undefined;
}

/** A fetch stand-in that records every call and answers from a handler. */
export function recordingFetch(
  handler: (call: RecordedCall, index: number) => Response | Promise<Response>,
): { fetch: FetchLike; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fetch: FetchLike = async (url, init) => {
    const call: RecordedCall = {
      url,
      init,
      headers: { ...(init.headers as Record<string, string>) },
      body: typeof init.body === "string" ? init.body : undefined,
    };
    calls.push(call);

    return handler(call, calls.length - 1);
  };

  return { fetch, calls };
}

export function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

/** The current error's message, or "resolved" if the promise resolved. */
export async function rejectionOf(promise: Promise<unknown>): Promise<Error | "resolved"> {
  try {
    await promise;
    return "resolved";
  } catch (error) {
    return error as Error;
  }
}
