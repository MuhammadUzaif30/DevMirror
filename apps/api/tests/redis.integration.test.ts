import { randomBytes } from "node:crypto";
import { Redis } from "ioredis";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { loadRedisConfig, type RedisConfig } from "../src/config/redis.js";
import { closeRedisClient, createRedisClient, toRedisOptions } from "../src/redis/client.js";
import { createRedisProbe } from "../src/redis/readiness.js";

// Runs only against a real Redis (the Compose `redis` service), using the
// same REDIS_URL and REDIS_PASSWORD_FILE as the API. Never runs FLUSHDB or
// FLUSHALL: it writes only keys under its own random prefix and deletes them.
const shouldRun = process.env.DEVMIRROR_RUN_REDIS_INTEGRATION === "1";

type Outcome = { reply: string } | { error: string };

/**
 * Connects once (no reconnects), sends PING, and reports either the reply or
 * the error message. Used to check how Redis treats a given password.
 */
async function pingWith(config: RedisConfig, password: string | undefined): Promise<Outcome> {
  const options: Partial<ReturnType<typeof toRedisOptions>> = { ...toRedisOptions(config) };
  delete options.password;
  const client = new Redis({
    ...options,
    ...(password === undefined ? {} : { password }),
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

describe.skipIf(!shouldRun)("Redis integration", () => {
  let config: RedisConfig;
  let client: Redis;
  const keyPrefix = `devmirror:integration-test:${randomBytes(8).toString("hex")}:`;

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
    if (!client) {
      return;
    }

    try {
      // Delete only this run's keys, found by their random prefix.
      let cursor = "0";
      do {
        const [next, keys] = await client.scan(cursor, "MATCH", keyPrefix + "*", "COUNT", 100);
        cursor = next;
        if (keys.length > 0) {
          await client.del(...keys);
        }
      } while (cursor !== "0");
    } finally {
      await closeRedisClient(client);
    }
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

  it("rejects a wrong password with WRONGPASS", async () => {
    const outcome = await pingWith(config, "wrong-" + randomBytes(16).toString("hex"));

    expect(outcome).toHaveProperty("error");
    expect((outcome as { error: string }).error).toMatch(/WRONGPASS/);
  });

  it("rejects a connection without a password with NOAUTH", async () => {
    const outcome = await pingWith(config, undefined);

    expect(outcome).toHaveProperty("error");
    expect((outcome as { error: string }).error).toMatch(/NOAUTH/);
  });

  it("never exposes the real or the wrong password in error output", async () => {
    const wrongPassword = "wrong-" + randomBytes(16).toString("hex");
    const outcomes = [await pingWith(config, wrongPassword), await pingWith(config, undefined)];
    const output = JSON.stringify(outcomes);

    expect(output).not.toContain(config.password);
    expect(output).not.toContain(wrongPassword);
  });

  it("stores only a hash of the password in its access rules", async () => {
    const rules = (await client.call("ACL", "LIST")) as string[];
    const text = rules.join("\n");

    expect(text).toMatch(/^user default on .*#[0-9a-f]{64}/m);
    expect(text).not.toContain(config.password);
  });

  it("uses noeviction, AOF with everysec, no RDB snapshots, and a 128 MB limit", async () => {
    const get = async (name: string) => {
      const reply = (await client.config("GET", name)) as string[];
      return reply[1];
    };

    expect(await get("maxmemory-policy")).toBe("noeviction");
    expect(await get("maxmemory")).toBe(String(128 * 1024 * 1024));
    expect(await get("appendonly")).toBe("yes");
    expect(await get("appendfsync")).toBe("everysec");
    expect(await get("save")).toBe("");
    expect(await get("protected-mode")).toBe("yes");
  });

  it("writes, reads, and deletes its own keys only", async () => {
    const key = keyPrefix + "round-trip";

    expect(await client.set(key, "value", "EX", 60)).toBe("OK");
    expect(await client.get(key)).toBe("value");
    expect(await client.del(key)).toBe(1);
    expect(await client.exists(key)).toBe(0);
  });
});
