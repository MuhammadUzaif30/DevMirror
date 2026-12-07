import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadRedisConfig } from "../src/config/redis.js";
import { REDIS_COMMAND_TIMEOUT_MS, REDIS_CONNECT_TIMEOUT_MS } from "../src/config/timeouts.js";

const PASSWORD = "redis-config-test-value";

describe("loadRedisConfig", () => {
  let workspaceRoot: string;
  let secretDirectory: string;
  let passwordFile: string;

  beforeEach(() => {
    workspaceRoot = mkdtempSync(join(tmpdir(), "devmirror-workspace-"));
    secretDirectory = mkdtempSync(join(tmpdir(), "devmirror-secret-"));
    passwordFile = join(secretDirectory, "redis_api_password");
    writeFileSync(passwordFile, PASSWORD + "\n", { mode: 0o600 });
  });

  afterEach(() => {
    rmSync(workspaceRoot, { recursive: true, force: true });
    rmSync(secretDirectory, { recursive: true, force: true });
  });

  function environment(
    url: string | undefined,
    secretPath: string | undefined = passwordFile,
    username: string | undefined = "api",
  ) {
    return { REDIS_URL: url, REDIS_USERNAME: username, REDIS_PASSWORD_FILE: secretPath };
  }

  function messageFor(url: string | undefined, secretPath?: string): string {
    try {
      loadRedisConfig(environment(url, secretPath), workspaceRoot);
      return "accepted";
    } catch (error) {
      return (error as Error).message;
    }
  }

  it("loads the Compose URL and reads the password from the external file", () => {
    expect(loadRedisConfig(environment("redis://redis:6379/0"), workspaceRoot)).toEqual({
      host: "redis",
      port: 6379,
      db: 0,
      username: "api",
      password: PASSWORD,
      connectTimeoutMs: REDIS_CONNECT_TIMEOUT_MS,
      commandTimeoutMs: REDIS_COMMAND_TIMEOUT_MS,
    });
  });

  it.each(["api", "ops", "worker", "  api  ", "a", "a_b-1"])(
    "accepts the ACL user name %j",
    (name) => {
      expect(
        loadRedisConfig(environment("redis://redis", passwordFile, name), workspaceRoot).username,
      ).toBe(name.trim());
    },
  );

  it.each([undefined, "", "   ", "API", "1api", "api user", "api:x", "a".repeat(33), "user\napi"])(
    "rejects REDIS_USERNAME %j without repeating it",
    (name) => {
      const message = (() => {
        try {
          loadRedisConfig(
            { REDIS_URL: "redis://redis", REDIS_USERNAME: name, REDIS_PASSWORD_FILE: passwordFile },
            workspaceRoot,
          );
          return "accepted";
        } catch (error) {
          return (error as Error).message;
        }
      })();

      expect(message).toBe(
        "REDIS_USERNAME is required: a lowercase Redis ACL user name such as api (letters, digits, - and _, at most 32 characters).",
      );
    },
  );

  it("refuses the built-in default user", () => {
    expect(() =>
      loadRedisConfig(environment("redis://redis", passwordFile, "default"), workspaceRoot),
    ).toThrow("REDIS_USERNAME must not be default; use the least-privilege user for this process.");
  });

  it("checks the user name before reading the password file", () => {
    expect(() =>
      loadRedisConfig(
        environment("redis://redis", "/nonexistent/redis_api_password", "default"),
        workspaceRoot,
      ),
    ).toThrow("REDIS_USERNAME must not be default");
  });

  it("uses fail-fast timeouts of 2 seconds", () => {
    const config = loadRedisConfig(environment("redis://redis:6379/0"), workspaceRoot);

    expect(config.connectTimeoutMs).toBe(2_000);
    expect(config.commandTimeoutMs).toBe(2_000);
  });

  it.each([
    ["redis://redis", { host: "redis", port: 6379, db: 0 }],
    ["redis://redis/", { host: "redis", port: 6379, db: 0 }],
    ["  redis://127.0.0.1:6380/15  ", { host: "127.0.0.1", port: 6380, db: 15 }],
    ["redis://[::1]:6379/2", { host: "::1", port: 6379, db: 2 }],
    ["REDIS://redis:6379/1", { host: "redis", port: 6379, db: 1 }],
  ])("parses %s", (url, expected) => {
    expect(loadRedisConfig(environment(url), workspaceRoot)).toMatchObject(expected);
  });

  it.each([
    [undefined, "REDIS_URL is required."],
    ["   ", "REDIS_URL is required."],
    ["not a url", "REDIS_URL must be a valid Redis connection URL."],
    ["redis://redis:99999", "REDIS_URL must be a valid Redis connection URL."],
    [
      "rediss://redis:6379/0",
      "REDIS_URL must use the redis: scheme (for example redis://redis:6379/0).",
    ],
    [
      "http://redis:6379/0",
      "REDIS_URL must use the redis: scheme (for example redis://redis:6379/0).",
    ],
    ["redis:///0", "REDIS_URL must identify a Redis host."],
    ["redis://redis:0/0", "REDIS_URL must use a port from 1 to 65535."],
    ["redis://redis:6379/16", "REDIS_URL database must be a number from 0 to 15."],
    ["redis://redis:6379/-1", "REDIS_URL database must be a number from 0 to 15."],
    ["redis://redis:6379/abc", "REDIS_URL database must be a number from 0 to 15."],
    ["redis://redis:6379/0/extra", "REDIS_URL database must be a number from 0 to 15."],
    ["redis://redis:6379/0?family=6", "REDIS_URL must not contain query parameters or a fragment."],
    ["redis://redis:6379/0#x", "REDIS_URL must not contain query parameters or a fragment."],
  ])("rejects REDIS_URL %j", (url, message) => {
    expect(messageFor(url)).toBe(message);
  });

  it.each([
    ["password", "redis://:not-a-real-secret@redis:6379/0"],
    ["username and password", "redis://default:not-a-real-secret@redis:6379/0"],
    ["username", "redis://default@redis:6379/0"],
  ])("rejects credentials in the URL (%s) without repeating them", (_kind, url) => {
    const message = messageFor(url);

    expect(message).toBe(
      "REDIS_URL must not contain a username or password; use REDIS_USERNAME and REDIS_PASSWORD_FILE.",
    );
    expect(message).not.toContain("not-a-real-secret");
  });

  it("rejects a password passed as a query parameter without repeating it", () => {
    const message = messageFor("redis://redis:6379/0?password=not-a-real-secret");

    expect(message).toBe("REDIS_URL must not contain query parameters or a fragment.");
    expect(message).not.toContain("not-a-real-secret");
  });

  it("checks the URL before reading the password file", () => {
    expect(messageFor("redis://:x@redis", "relative/path")).toBe(
      "REDIS_URL must not contain a username or password; use REDIS_USERNAME and REDIS_PASSWORD_FILE.",
    );
  });

  it.each([
    [undefined, "REDIS_PASSWORD_FILE must be an absolute path to an external secret file."],
    [
      "relative/redis_password",
      "REDIS_PASSWORD_FILE must be an absolute path to an external secret file.",
    ],
  ])("rejects REDIS_PASSWORD_FILE %j", (secretPath, message) => {
    expect(
      (() => {
        try {
          loadRedisConfig(
            { REDIS_URL: "redis://redis", REDIS_USERNAME: "api", REDIS_PASSWORD_FILE: secretPath },
            workspaceRoot,
          );
          return "accepted";
        } catch (error) {
          return (error as Error).message;
        }
      })(),
    ).toBe(message);
  });

  it("rejects password files inside the workspace, also through a symlink", () => {
    const insideFile = join(workspaceRoot, "redis_password");
    writeFileSync(insideFile, PASSWORD);
    const linkToInside = join(secretDirectory, "link");
    symlinkSync(insideFile, linkToInside);

    expect(messageFor("redis://redis", insideFile)).toBe(
      "REDIS_PASSWORD_FILE must point outside the repository workspace.",
    );
    expect(messageFor("redis://redis", linkToInside)).toBe(
      "REDIS_PASSWORD_FILE must point outside the repository workspace.",
    );
  });

  it("rejects missing and empty password files", () => {
    const emptyFile = join(secretDirectory, "empty");
    writeFileSync(emptyFile, "\r\n");

    expect(messageFor("redis://redis", join(secretDirectory, "missing"))).toBe(
      "REDIS_PASSWORD_FILE must refer to a readable external file.",
    );
    expect(messageFor("redis://redis", emptyFile)).toBe(
      "REDIS_PASSWORD_FILE must refer to a non-empty file.",
    );
  });

  it.each([
    ["an inner space", "two words"],
    ["a tab", "tab\there"],
    ["a second line", "line-one\nline-two"],
    ["a leading space", " leading"],
  ])("rejects a password with %s, like the Redis container does", (_kind, value) => {
    writeFileSync(passwordFile, value + "\n");
    const message = messageFor("redis://redis");

    expect(message).toBe("REDIS_PASSWORD_FILE must contain a single-line password without spaces.");
    expect(message).not.toContain(value);
  });

  it("never includes the password, its path, or the URL in any message", () => {
    const insideFile = join(workspaceRoot, "redis_password");
    writeFileSync(insideFile, PASSWORD);

    for (const [url, secretPath] of [
      ["redis://user:" + PASSWORD + "@redis", passwordFile],
      ["redis://redis/99", passwordFile],
      ["redis://redis", insideFile],
    ] as const) {
      const message = messageFor(url, secretPath);
      expect(message).not.toContain(PASSWORD);
      expect(message).not.toContain(secretPath);
      expect(message).not.toContain(url);
    }
  });
});
