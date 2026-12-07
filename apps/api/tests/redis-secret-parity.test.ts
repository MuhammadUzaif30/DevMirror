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

function composeBlock(name: string): string {
  const text = readFileSync(composeFile, "utf8");
  const match = new RegExp(
    `^ *# --- begin ${name} .*\\n([\\s\\S]*?)^ *# --- end ${name} ---$`,
    "m",
  ).exec(text);

  if (!match?.[1]) {
    throw new Error(`compose.yaml must contain the ${name} block markers.`);
  }

  // Compose turns $$ into $ before the shell sees the script.
  return match[1].replaceAll("$$", "$");
}

function hashSecretBlock(): string {
  return composeBlock("hash_secret");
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

// The start script refuses to write the ACL file unless the api, ops and
// worker passwords all differ. This runs the exact `hash_secret` and
// `distinct_hashes` blocks from compose.yaml with three password files.
describe("Redis start script: every user needs its own password", () => {
  let directory: string;
  let script: string;

  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), "devmirror-redis-distinct-"));
    script = (composeBlock("hash_secret") + "\n" + composeBlock("distinct_hashes")).replaceAll(
      "/run/secrets/",
      directory + "/",
    );
  });

  afterAll(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  function run(
    api: string,
    ops: string,
    worker: string,
  ): { status: number | null; stderr: string } {
    writeFileSync(join(directory, "redis_api_password"), api);
    writeFileSync(join(directory, "redis_ops_password"), ops);
    writeFileSync(join(directory, "redis_worker_password"), worker);
    const result = spawnSync("sh", ["-euc", script + "\necho distinct\n"], { encoding: "utf8" });

    return { status: result.status, stderr: result.stderr };
  }

  const refusal = "The Redis api, ops and worker users must all have different passwords";

  it("accepts three different passwords", () => {
    const result = run(
      "api-value-0123456789\n",
      "ops-value-0123456789\n",
      "worker-value-0123456789\n",
    );

    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
  });

  it.each([
    [
      "api = ops",
      "same-value-0123456789\n",
      "same-value-0123456789\n",
      "worker-value-0123456789\n",
    ],
    [
      "api = worker",
      "same-value-0123456789\n",
      "ops-value-0123456789\n",
      "same-value-0123456789\n",
    ],
    [
      "ops = worker",
      "api-value-0123456789\n",
      "same-value-0123456789\n",
      "same-value-0123456789\n",
    ],
    ["all three equal", "same-value-0123456789", "same-value-0123456789", "same-value-0123456789"],
    // Line endings are stripped before hashing, so these are the same password.
    [
      "api = worker, differing only by CRLF",
      "same-value-0123456789\r\n",
      "ops-value-0123456789\n",
      "same-value-0123456789",
    ],
  ])("refuses to start when %s", (_name, api, ops, worker) => {
    const result = run(api, ops, worker);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(refusal);
    // The refusal never prints a password or a hash.
    expect(result.stderr).not.toMatch(/value-0123456789|[0-9a-f]{64}/);
  });
});
