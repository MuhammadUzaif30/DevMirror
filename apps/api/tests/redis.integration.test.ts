import { randomBytes } from "node:crypto";
import { Redis } from "ioredis";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { loadRedisConfig, type RedisConfig } from "../src/config/redis.js";
import { closeRedisClient, createRedisClient, toRedisOptions } from "../src/redis/client.js";
import { createRedisProbe } from "../src/redis/readiness.js";

// Runs only against a real Redis (the Compose `redis` service), with the same
// REDIS_URL, REDIS_USERNAME and REDIS_PASSWORD_FILE as the API, so it
// connects as the least-privilege `api` ACL user. That user has no keys and
// no write, admin or configuration commands, so this test writes nothing.
// Redis's own settings (persistence, memory policy, the ACL file) are checked
// by CI as the `ops` user instead.
const shouldRun = process.env.DEVMIRROR_RUN_REDIS_INTEGRATION === "1";

type Outcome = { reply: string } | { error: string };

/**
 * Connects once (no reconnects), sends PING, and reports either the reply or
 * the error message. Used to check how Redis treats given credentials.
 */
async function pingWith(
  config: RedisConfig,
  credentials: { username?: string; password?: string },
): Promise<Outcome> {
  const options: Partial<ReturnType<typeof toRedisOptions>> = { ...toRedisOptions(config) };
  delete options.username;
  delete options.password;
  const client = new Redis({
    ...options,
    ...credentials,
    lazyConnect: true,
    retryStrategy: () => null,
  });
  const errors: string[] = [];
  client.on("error", (error: Error) => errors.push(error.message));

  try {
    await client.connect();
    return { reply: await client.ping() };
  } catch (error) {
    return { error: [(error as Error).message, ...errors].join(" | ") };
  } finally {
    client.disconnect();
  }
}

async function replyOrError(command: Promise<unknown>): Promise<string> {
  try {
    return `reply: ${JSON.stringify(await command)}`;
  } catch (error) {
    return (error as Error).message;
  }
}

describe.skipIf(!shouldRun)("Redis integration (api ACL user)", () => {
  let config: RedisConfig;
  let client: Redis;

  beforeAll(async () => {
    config = loadRedisConfig();
    client = createRedisClient({ config });

    if (client.status !== "ready") {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Redis did not become ready.")), 10_000);
        client.once("ready", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  });

  afterAll(async () => {
    if (client) {
      await closeRedisClient(client);
    }
  });

  it("connects as the api user, not as default", () => {
    expect(config.username).toBe("api");
  });

  it("answers an authenticated PING and reports the API ready", async () => {
    await expect(createRedisProbe(client)()).resolves.toBeUndefined();

    const app = createApp({
      probePostgres: async () => undefined,
      probeRedis: createRedisProbe(client),
    });
    const response = await request(app).get("/api/v1/ready");

    expect(response.status).toBe(200);
    expect(response.body.dependencies.redis).toBe("ok");
  });

  it("may read INFO (used by the ioredis ready check)", async () => {
    expect(await client.info("server")).toMatch(/redis_version:/);
  });

  it.each([
    ["SET", (redis: Redis) => redis.set("devmirror:integration-test:denied", "x")],
    ["GET", (redis: Redis) => redis.get("devmirror:ci:anything")],
    ["DEL", (redis: Redis) => redis.del("devmirror:bull:anything")],
    ["KEYS", (redis: Redis) => redis.keys("*")],
    ["SCAN", (redis: Redis) => redis.scan("0")],
    ["CONFIG GET", (redis: Redis) => redis.config("GET", "maxmemory")],
    ["ACL LIST", (redis: Redis) => redis.call("ACL", "LIST")],
    ["CLIENT LIST", (redis: Redis) => redis.client("LIST")],
    ["EVAL", (redis: Redis) => redis.eval("return 1", 0)],
    ["PUBLISH", (redis: Redis) => redis.publish("devmirror:channel", "x")],
  ])("is denied %s with NOPERM", async (_name, run) => {
    // Every command here is harmless if it were ever allowed (no FLUSH*), so
    // a misconfigured ACL can never make this test destroy data.
    expect(await replyOrError(run(client))).toMatch(/^NOPERM /);
  });

  it("rejects a wrong password for the api user with WRONGPASS", async () => {
    const outcome = await pingWith(config, {
      username: config.username,
      password: "wrong-" + randomBytes(16).toString("hex"),
    });

    expect(outcome).toHaveProperty("error");
    expect((outcome as { error: string }).error).toMatch(/WRONGPASS/);
  });

  it("rejects a connection without credentials with NOAUTH", async () => {
    const outcome = await pingWith(config, {});

    expect(outcome).toHaveProperty("error");
    expect((outcome as { error: string }).error).toMatch(/NOAUTH/);
  });

  it("rejects the switched-off default user, even with a valid password", async () => {
    const outcome = await pingWith(config, { username: "default", password: config.password });

    expect(outcome).toHaveProperty("error");
    expect((outcome as { error: string }).error).toMatch(/WRONGPASS/);
  });

  it("never exposes the real or the wrong password in error output", async () => {
    const wrongPassword = "wrong-" + randomBytes(16).toString("hex");
    const outcomes = [
      await pingWith(config, { username: config.username, password: wrongPassword }),
      await pingWith(config, {}),
      await pingWith(config, { username: "default", password: config.password }),
    ];
    const output = JSON.stringify(outcomes);

    expect(output).not.toContain(config.password);
    expect(output).not.toContain(wrongPassword);
  });
});
