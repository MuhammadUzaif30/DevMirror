import type { RedisOptions } from "ioredis";
import type { RedisConfig } from "../config/redis.js";
import { toRedisOptions } from "./client.js";

/** The Redis ACL user every BullMQ connection must use (compose.yaml). */
export const WORKER_REDIS_USERNAME = "worker";

/**
 * BullMQ connections run Lua scripts against `devmirror:bull:*` only, so they
 * must log in as the `worker` user. Refusing any other user here gives a
 * clear message instead of NOPERM errors later (or, with a broader user,
 * silently more access than intended).
 */
export function assertWorkerRedisUser(config: RedisConfig): void {
  if (config.username !== WORKER_REDIS_USERNAME) {
    throw new Error(
      `BullMQ connections must use REDIS_USERNAME=${WORKER_REDIS_USERNAME} (the least-privilege worker user).`,
    );
  }
}

/**
 * ioredis options for a BullMQ Worker. It keeps the API client's host, user,
 * password, timeouts for connecting, reconnect strategy and cancellable DNS
 * connector, and changes what blocking commands need:
 * - no command timeout: BZPOPMIN waits for jobs on purpose;
 * - maxRetriesPerRequest null and the offline queue on: BullMQ requires them
 *   for workers, so a Redis restart pauses work instead of failing it.
 * The password is never placed in a URL. (`satisfies`, not a return type:
 * ioredis 6.1.1's RedisOptions is not assignable to its own constructor
 * under exactOptionalPropertyTypes.)
 */
export function toWorkerConnectionOptions(config: RedisConfig) {
  assertWorkerRedisUser(config);
  const { commandTimeout, ...base } = toRedisOptions(config);
  void commandTimeout; // deliberately dropped (see above)

  return {
    ...base,
    enableOfflineQueue: true,
    maxRetriesPerRequest: null,
  } satisfies RedisOptions;
}

/**
 * ioredis options for short-lived producers and checks (the probe command
 * and the heartbeat PING): the API client's fail-fast settings, as the
 * worker user.
 */
export function toProducerConnectionOptions(config: RedisConfig) {
  assertWorkerRedisUser(config);

  return toRedisOptions(config);
}
