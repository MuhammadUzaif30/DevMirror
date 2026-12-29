import { describe, expect, it } from "vitest";
import type { RedisConfig } from "../src/config/redis.js";
import { BULLMQ_PREFIX, DEFAULT_JOB_OPTIONS, QUEUE_NAMES } from "../src/jobs/queues.js";
import {
  assertWorkerRedisUser,
  toProducerConnectionOptions,
  toWorkerConnectionOptions,
} from "../src/redis/bullmq-connection.js";
import { toRedisOptions } from "../src/redis/client.js";

const PASSWORD = "bullmq-connection-test-password";

const config: RedisConfig = {
  host: "redis",
  port: 6379,
  db: 0,
  username: "worker",
  password: PASSWORD,
  connectTimeoutMs: 2_000,
  commandTimeoutMs: 2_000,
};

describe("toWorkerConnectionOptions", () => {
  it("logs in as worker with the password, without a command timeout, retrying forever", () => {
    const options = toWorkerConnectionOptions(config);

    expect(options).toMatchObject({
      host: "redis",
      port: 6379,
      db: 0,
      username: "worker",
      password: PASSWORD,
      connectTimeout: 2_000,
      enableOfflineQueue: true,
      maxRetriesPerRequest: null,
    });
    // BZPOPMIN blocks on purpose; a command timeout would break it.
    expect(options).not.toHaveProperty("commandTimeout");
  });

  it("reuses the cancellable DNS connector and the reconnect strategy of the API client", () => {
    const options = toWorkerConnectionOptions(config);
    const api = toRedisOptions(config);

    expect(options.Connector).toBe(api.Connector);
    expect(options.retryStrategy).toBe(api.retryStrategy);
  });

  it("never puts credentials in a URL or path", () => {
    const options = toWorkerConnectionOptions(config) as Record<string, unknown>;

    for (const key of ["path", "url"]) {
      expect(options).not.toHaveProperty(key);
    }
    expect(JSON.stringify({ host: options.host })).not.toContain(PASSWORD);
  });
});

describe("toProducerConnectionOptions", () => {
  it("keeps the API client's fail-fast settings as the worker user", () => {
    expect(toProducerConnectionOptions(config)).toEqual(toRedisOptions(config));
  });
});

describe("assertWorkerRedisUser", () => {
  it.each(["api", "ops", "workers", "default"])("refuses REDIS_USERNAME=%s", (username) => {
    const other = { ...config, username };
    const message =
      "BullMQ connections must use REDIS_USERNAME=worker (the least-privilege worker user).";

    expect(() => assertWorkerRedisUser(other)).toThrow(message);
    expect(() => toWorkerConnectionOptions(other)).toThrow(message);
    expect(() => toProducerConnectionOptions(other)).toThrow(message);
  });
});

describe("queue settings", () => {
  it("keeps every BullMQ key under the prefix the worker ACL user may use", () => {
    // compose.yaml: user worker ... ~devmirror:bull:*
    expect(BULLMQ_PREFIX + ":").toBe("devmirror:bull:");
  });

  it("has exactly the queues for analyses, cleanup and texts by an AI", () => {
    expect(Object.values(QUEUE_NAMES)).toEqual(["analysis", "cleanup", "ai"]);
  });

  it("retries three times with exponential backoff and bounds the job history", () => {
    expect(DEFAULT_JOB_OPTIONS).toEqual({
      attempts: 3,
      backoff: { type: "exponential", delay: 1_000 },
      removeOnComplete: { count: 1_000 },
      removeOnFail: { count: 5_000 },
    });
  });
});
