import { Redis, type RedisOptions } from "ioredis";
import { loadRedisConfig, type RedisConfig } from "../config/redis.js";
import { REDIS_QUIT_TIMEOUT_MS } from "../config/timeouts.js";
import { createCancellableDnsConnector } from "./connector.js";

const RECONNECT_INITIAL_DELAY_MS = 100;
const RECONNECT_MAX_DELAY_MS = 2_000;
/** At most one connection-error log line per window; the rest are counted. */
export const REDIS_ERROR_LOG_INTERVAL_MS = 30_000;

// Resolves the Redis host name with Node's cancellable DNS client instead of
// the blocking system resolver, so a stopped Redis never delays exit.
const CancellableDnsConnector = createCancellableDnsConnector();

/**
 * Delay before reconnect attempt `attempt` (1, 2, 3, ...): 100 ms doubling
 * up to 2 s. It never returns null, so the client keeps reconnecting forever
 * and recovers when Redis comes back, without restarting the API.
 */
export function redisReconnectDelayMs(attempt: number): number {
  const exponent = Math.min(Math.max(attempt, 1) - 1, 10);

  return Math.min(RECONNECT_INITIAL_DELAY_MS * 2 ** exponent, RECONNECT_MAX_DELAY_MS);
}

/**
 * Maps the validated configuration to ioredis options. `satisfies` (not a
 * type annotation) is required: ioredis 6.1.1's own RedisOptions type is not
 * assignable to its constructor under exactOptionalPropertyTypes.
 */
export function toRedisOptions(config: RedisConfig) {
  return {
    host: config.host,
    port: config.port,
    db: config.db,
    // ioredis sends HELLO 3 AUTH <username> <password> (or AUTH with both).
    username: config.username,
    password: config.password,
    connectTimeout: config.connectTimeoutMs,
    commandTimeout: config.commandTimeoutMs,
    // Fail commands immediately while disconnected instead of queueing them,
    // so readiness and requests never wait for a reconnect.
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    // Connect in the background; API startup never waits for Redis.
    lazyConnect: false,
    retryStrategy: redisReconnectDelayMs,
    Connector: CancellableDnsConnector,
  } satisfies RedisOptions;
}

/**
 * Reduces an error to a short, safe label such as ECONNREFUSED, ETIMEDOUT,
 * WRONGPASS, NOAUTH or LOADING. Raw messages are never logged: they can
 * contain addresses and are not needed to diagnose the problem.
 */
export function describeRedisError(error: unknown): string {
  if (error && typeof error === "object") {
    const code = (error as { code?: unknown }).code;

    if (typeof code === "string" && /^[A-Z][A-Z0-9_]{1,40}$/.test(code)) {
      return code;
    }

    const message = (error as { message?: unknown }).message;

    if (typeof message === "string") {
      const prefix = /^([A-Z][A-Z0-9_]{1,40})\b/.exec(message.trim())?.[1];

      if (prefix) {
        return prefix;
      }

      if (/timed? ?out/i.test(message)) {
        return "TIMEOUT";
      }
    }
  }

  return "unknown error";
}

export interface RedisErrorLoggerOptions {
  log?: (message: string) => void;
  now?: () => number;
  intervalMs?: number;
}

/**
 * ioredis emits an "error" event for every failed reconnect attempt. Log the
 * first one, then at most one line per interval with a count of the others.
 */
export function createRedisErrorLogger({
  log = (message) => console.error(message),
  now = Date.now,
  intervalMs = REDIS_ERROR_LOG_INTERVAL_MS,
}: RedisErrorLoggerOptions = {}) {
  let lastLoggedAt: number | undefined;
  let suppressed = 0;

  return {
    onError(error: unknown): void {
      const time = now();

      if (lastLoggedAt !== undefined && time - lastLoggedAt < intervalMs) {
        suppressed += 1;
        return;
      }

      const repeated =
        suppressed > 0 ? ` (${suppressed} similar error(s) since the last message)` : "";
      log(
        `Redis connection error (${describeRedisError(error)}); reconnecting automatically.${repeated}`,
      );
      lastLoggedAt = time;
      suppressed = 0;
    },
    onReady(): void {
      if (lastLoggedAt !== undefined) {
        log("Redis connection restored.");
        lastLoggedAt = undefined;
        suppressed = 0;
      }
    },
  };
}

export interface CreateRedisClientOptions {
  config?: RedisConfig;
  log?: (message: string) => void;
}

/**
 * Creates the API's Redis client. It starts connecting in the background and
 * reconnects forever. Errors are logged through the sanitized, rate-limited
 * listener; without a listener ioredis would print raw errors itself.
 */
export function createRedisClient({
  config = loadRedisConfig(),
  log,
}: CreateRedisClientOptions = {}): Redis {
  const client = new Redis(toRedisOptions(config));
  const errorLogger = createRedisErrorLogger(log ? { log } : {});

  client.on("error", (error: unknown) => errorLogger.onError(error));
  client.on("ready", () => errorLogger.onReady());

  return client;
}

/** The part of the ioredis client that shutdown needs; also easy to fake in tests. */
export interface ClosableRedisClient {
  readonly status: string;
  quit(): Promise<unknown>;
  disconnect(): void;
  once(event: "end", listener: () => void): unknown;
}

/**
 * Closes the client and resolves once ioredis has emitted "end".
 *
 * - Already ended: resolves at once (ioredis emits no further "end").
 * - Connected ("ready"): QUIT lets Redis finish replying first; if QUIT fails
 *   or does not finish within quitTimeoutMs, disconnect() closes the socket.
 * - Not connected (connecting, reconnecting, never connected): QUIT cannot be
 *   sent, so disconnect() stops reconnecting and closes immediately.
 */
export function closeRedisClient(
  client: ClosableRedisClient,
  quitTimeoutMs = REDIS_QUIT_TIMEOUT_MS,
): Promise<void> {
  if (client.status === "end") {
    return Promise.resolve();
  }

  return new Promise<void>((resolve) => {
    if (client.status !== "ready") {
      client.once("end", resolve);
      client.disconnect();
      return;
    }

    const fallbackTimer = setTimeout(() => client.disconnect(), quitTimeoutMs);

    client.once("end", () => {
      clearTimeout(fallbackTimer);
      resolve();
    });
    client.quit().catch(() => client.disconnect());
  });
}
