import { REDIS_READINESS_TIMEOUT_MS } from "../config/timeouts.js";

/** The part of the ioredis client the probe needs; also easy to fake in tests. */
export interface PingableRedisClient {
  readonly status: string;
  ping(): Promise<string>;
}

/**
 * Builds the Redis readiness probe used by GET /api/v1/ready.
 *
 * The client authenticates when it connects, so a PONG proves Redis is
 * reachable and accepts the password. The probe rejects when the client is
 * not connected (without waiting: the offline queue is disabled), when Redis
 * answers with an error, or when no reply arrives within timeoutMs.
 */
export function createRedisProbe(
  client: PingableRedisClient,
  timeoutMs = REDIS_READINESS_TIMEOUT_MS,
): () => Promise<void> {
  return async () => {
    if (client.status !== "ready") {
      throw new Error("Redis is not connected.");
    }

    let timer: ReturnType<typeof setTimeout> | undefined;

    try {
      const reply = await Promise.race([
        client.ping(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error("Redis readiness probe timed out.")),
            timeoutMs,
          );
        }),
      ]);

      if (reply !== "PONG") {
        throw new Error("Redis readiness probe received an unexpected reply.");
      }
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  };
}
