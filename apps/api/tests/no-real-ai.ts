import dns from "node:dns";
import { afterEach } from "vitest";

/**
 * Runs before every test file (vitest.config.ts). A test never asks the real
 * AI: the global fetch and the name lookup refuse its host. The refusal is
 * also remembered, so that a test fails even if the code catches the error.
 */
const HOST = "generativelanguage.googleapis.com";
export const REAL_AI_MESSAGE = "A test tried to call the real AI.";

let attempts = 0;

/** For the test of this guard: how often it stopped a call. Starts again at 0. */
export function takeAttempts(): number {
  const seen = attempts;
  attempts = 0;
  return seen;
}

function stop(): Error {
  attempts += 1;
  return new Error(REAL_AI_MESSAGE);
}

const realFetch = globalThis.fetch;
globalThis.fetch = function guardedFetch(input, init) {
  const url = input instanceof Request ? input.url : String(input);
  return url.includes(HOST) ? Promise.reject(stop()) : realFetch(input, init);
};

const realLookup = dns.lookup;
dns.lookup = ((host: string, ...rest: unknown[]) => {
  if (typeof host === "string" && host.toLowerCase().includes("googleapis.com")) {
    const callback = rest.at(-1) as (error: Error) => void;
    const error = stop();
    process.nextTick(() => callback(error));
    return;
  }

  (realLookup as (...all: unknown[]) => void)(host, ...rest);
}) as typeof dns.lookup;

afterEach(() => {
  if (takeAttempts() > 0) {
    throw new Error(REAL_AI_MESSAGE);
  }
});
