import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadRedisConfig } from "../src/config/redis.js";

// The Redis container hashes each password file with the `hash_secret` block
// in compose.yaml, and the API reads the same file with loadRedisConfig. If
// they disagreed about a file (for example about a trailing line break), the
// API would log WRONGPASS against a healthy Redis. This test runs the exact
// block from compose.yaml with `sh` (only the secrets directory is changed)
// and requires both sides to accept the same files with the same password,
// and to reject the same files.

const composeFile = fileURLToPath(new URL("../../../compose.yaml", import.meta.url));

function hashSecretBlock(): string {
  const text = readFileSync(composeFile, "utf8");
  const match = /^ *# --- begin hash_secret.*\n([\s\S]*?)^ *# --- end hash_secret ---$/m.exec(text);

  if (!match?.[1]) {
    throw new Error("compose.yaml must contain the hash_secret block markers.");
  }

  // Compose turns $$ into $ before the shell sees the script.
  return match[1].replaceAll("$$", "$");
}

type Outcome = { accepted: true; sha256: string } | { accepted: false };

describe("Redis password files: start script and API agree", () => {
  let directory: string;
  let workspace: string;
  let block: string;

  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), "devmirror-redis-parity-"));
    workspace = mkdtempSync(join(tmpdir(), "devmirror-redis-parity-workspace-"));
    block = hashSecretBlock().replaceAll("/run/secrets/", directory + "/");
  });

  afterAll(() => {
    rmSync(directory, { recursive: true, force: true });
    rmSync(workspace, { recursive: true, force: true });
  });

  function startScript(contents: string): Outcome {
    writeFileSync(join(directory, "redis_api_password"), contents);
    const result = spawnSync("sh", ["-euc", block + "\nhash_secret redis_api_password\n"], {
      encoding: "utf8",
    });

    if (result.status === 0 && /^[0-9a-f]{64}\n$/.test(result.stdout)) {
      return { accepted: true, sha256: result.stdout.trim() };
    }

    return { accepted: false };
  }

  function api(contents: string): Outcome {
    const file = join(directory, "redis_api_password");
    writeFileSync(file, contents);

    try {
      const { password } = loadRedisConfig(
        { REDIS_URL: "redis://redis", REDIS_USERNAME: "api", REDIS_PASSWORD_FILE: file },
        workspace,
      );
      return { accepted: true, sha256: createHash("sha256").update(password).digest("hex") };
    } catch {
      return { accepted: false };
    }
  }

  const value = "parity-test-value-0123456789";
  const valueHash = createHash("sha256").update(value).digest("hex");

  it.each([
    ["no line break", value, true],
    ["LF", value + "\n", true],
    ["two LFs", value + "\n\n", true],
    ["CRLF", value + "\r\n", true],
    ["two CRLFs", value + "\r\n\r\n", true],
    ["LF then CR", value + "\n\r", true],
    ["a lone CR", value + "\r", true],
    ["empty file", "", false],
    ["only LF", "\n", false],
    ["only CRLF", "\r\n", false],
    ["leading space", " " + value, false],
    ["space inside", "parity test", false],
    ["CR inside", "parity\rtest", false],
    ["LF inside", "parity\ntest", false],
    ["tab at the end", value + "\t", false],
    ["space after the line break", value + "\n ", false],
  ])("%s: both sides give the same result", (_name, contents, accepted) => {
    const script = startScript(contents);
    const reader = api(contents);

    expect(script).toEqual(reader);
    expect(script.accepted).toBe(accepted);

    if (script.accepted) {
      // Every accepted variant is the same password, so the hash is too.
      expect(script.sha256).toBe(valueHash);
    }
  });
});
