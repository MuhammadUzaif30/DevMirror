import { describe, expect, it } from "vitest";
import type { AllowlistEntry, AllowlistStore, AllowlistType } from "../src/auth/allowlist.js";
import { runAllowlistCommand } from "../src/auth/allowlist-cli.js";
import { type OwnerConfig, loadOwnerConfig } from "../src/auth/config.js";
import { FAKE_OWNER_EMAIL, FAKE_OWNER_GITHUB_ID } from "./auth-test-helpers.js";

const OWNER: OwnerConfig = {
  ok: true,
  owner: { email: FAKE_OWNER_EMAIL, githubId: FAKE_OWNER_GITHUB_ID },
};

function memoryStore(): { store: AllowlistStore; rows: AllowlistEntry[] } {
  const rows: AllowlistEntry[] = [];
  const find = (type: AllowlistType, identifier: string) =>
    rows.findIndex((row) => row.type === type && row.identifier === identifier);

  return {
    rows,
    store: {
      async add(type, identifier, addedBy) {
        if (find(type, identifier) >= 0) return false;
        rows.push({ type, identifier, addedBy, createdAt: new Date(0) });
        return true;
      },
      async remove(type, identifier) {
        const index = find(type, identifier);
        if (index < 0) return false;
        rows.splice(index, 1);
        return true;
      },
      async list() {
        return [...rows];
      },
    },
  };
}

async function run(argv: string[], owner: OwnerConfig = OWNER) {
  const memory = memoryStore();
  const out: string[] = [];
  const err: string[] = [];
  const code = await runAllowlistCommand(argv, {
    owner,
    store: () => memory.store,
    out: (line) => out.push(line),
    err: (line) => err.push(line),
  });

  return { code, out, err, rows: memory.rows, memory };
}

describe("allowlist command", () => {
  it("adds the owner's email and GitHub ID", async () => {
    expect((await run(["add", "email", FAKE_OWNER_EMAIL])).rows).toHaveLength(1);
    const result = await run(["add", "github-id", FAKE_OWNER_GITHUB_ID]);

    expect(result.code).toBe(0);
    expect(result.rows).toEqual([
      {
        type: "github-id",
        identifier: FAKE_OWNER_GITHUB_ID,
        addedBy: "allowlist-cli",
        createdAt: new Date(0),
      },
    ]);
  });

  it.each([
    ["another email", ["add", "email", "someone-else@example.test"]],
    ["another GitHub ID", ["add", "github-id", "87654321"]],
    [
      "a GitHub ID equal to the owner's only as a JavaScript number",
      ["add", "github-id", "9007199254740992"],
    ],
  ])("refuses to add %s (not the owner) and adds nothing", async (_label, argv) => {
    const owner: OwnerConfig = {
      ok: true,
      owner: { email: FAKE_OWNER_EMAIL, githubId: "9007199254740993" },
    };
    const result = await run(argv, owner);

    expect(result.code).toBe(1);
    expect(result.rows).toEqual([]);
    expect(result.err.join("\n")).toContain(
      "Refused: under the owner-only gate, only the configured owner's own identifier may be added (ADR 0002). Nothing was added.",
    );
  });

  it("refuses to add the owner's email as a GitHub ID and vice versa", async () => {
    expect((await run(["add", "github-id", FAKE_OWNER_EMAIL])).code).toBe(1);
    expect((await run(["add", "email", FAKE_OWNER_GITHUB_ID])).code).toBe(1);
  });

  it("refuses every add when the owner settings are missing or invalid (fail closed)", async () => {
    for (const environment of [{}, { DEVMIRROR_OWNER_EMAIL: "Owner@Example.test" }]) {
      const result = await run(["add", "email", FAKE_OWNER_EMAIL], loadOwnerConfig(environment));

      expect(result.code).toBe(1);
      expect(result.rows).toEqual([]);
      expect(result.err.join("\n")).toContain("owner-only gate is not configured");
    }
  });

  it("refuses values in the wrong form before anything else", async () => {
    expect((await run(["add", "email", "Owner@example.test"])).code).toBe(1);
    expect((await run(["add", "github-id", "012"])).code).toBe(1);
  });

  it("removes any entry, even when the gate is not configured", async () => {
    const result = await run(["remove", "email", "someone-else@example.test"], loadOwnerConfig({}));

    expect(result.code).toBe(0);
    expect(result.out).toEqual(["Not on the allowlist: email someone-else@example.test."]);
  });

  it("lists entries and marks the ones the gate ignores", async () => {
    const memory = memoryStore();
    await memory.store.add("email", FAKE_OWNER_EMAIL, "allowlist-cli");
    await memory.store.add("email", "inserted-by-sql@example.test", "sql");
    const out: string[] = [];
    const code = await runAllowlistCommand(["list"], {
      owner: OWNER,
      store: () => memory.store,
      out: (line) => out.push(line),
      err: () => undefined,
    });

    expect(code).toBe(0);
    expect(out).toEqual([
      `email ${FAKE_OWNER_EMAIL} (added by allowlist-cli): effective`,
      "email inserted-by-sql@example.test (added by sql): ignored (not the configured owner)",
    ]);
  });

  it.each([
    [[]],
    [["add"]],
    [["add", "email"]],
    [["add", "phone", "1"]],
    [["list", "x"]],
    [["add", "email", FAKE_OWNER_EMAIL, "extra"]],
  ])("prints the usage and exits 2 for %j", async (argv) => {
    expect((await run(argv)).code).toBe(2);
  });
});
