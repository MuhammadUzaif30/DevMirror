/** GitHub's rate-limit response headers, parsed; a missing or bad one is undefined. */
export interface RateLimitInfo {
  limit: number | undefined;
  remaining: number | undefined;
  used: number | undefined;
  /** x-ratelimit-reset: when the window resets, in epoch seconds. */
  resetEpochSeconds: number | undefined;
  resource: string | undefined;
  /** retry-after, in seconds. */
  retryAfterSeconds: number | undefined;
}

function wholeNumber(value: string | null): number | undefined {
  return value !== null && /^[0-9]{1,15}$/.test(value.trim()) ? Number(value.trim()) : undefined;
}

export function parseRateLimit(headers: Headers): RateLimitInfo {
  const resource = headers.get("x-ratelimit-resource")?.trim();

  return {
    limit: wholeNumber(headers.get("x-ratelimit-limit")),
    remaining: wholeNumber(headers.get("x-ratelimit-remaining")),
    used: wholeNumber(headers.get("x-ratelimit-used")),
    resetEpochSeconds: wholeNumber(headers.get("x-ratelimit-reset")),
    resource: resource && /^[a-z_]{1,64}$/.test(resource) ? resource : undefined,
    retryAfterSeconds: wholeNumber(headers.get("retry-after")),
  };
}

/**
 * How long GitHub asks the client to wait before retrying, or undefined if
 * the response is not a rate-limit response. Only 403 and 429 count, and only
 * with retry-after (secondary limits) or x-ratelimit-remaining 0 (primary
 * limit, waiting until x-ratelimit-reset). A primary-limit response without
 * a usable reset time waits 60 s, GitHub's documented minimum for secondary
 * limits, so it is never retried at once.
 */
export function rateLimitWaitMs(
  status: number,
  rateLimit: RateLimitInfo,
  nowMs: number,
): number | undefined {
  if (status !== 403 && status !== 429) {
    return undefined;
  }

  if (rateLimit.retryAfterSeconds !== undefined) {
    return rateLimit.retryAfterSeconds * 1000;
  }

  if (rateLimit.remaining === 0) {
    if (rateLimit.resetEpochSeconds === undefined) {
      return 60_000;
    }

    return Math.max(0, rateLimit.resetEpochSeconds * 1000 - nowMs);
  }

  return undefined;
}
