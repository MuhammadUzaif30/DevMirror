import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseError } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  describeRoleSetupFailure,
  loadRolePasswords,
  ROLE_PASSWORD_VARIABLES,
  RoleSetupError,
} from "../src/db/roles.js";

describe("loadRolePasswords", () => {
  let directory: string;
  let environment: Record<string, string>;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "devmirror-role-secrets-"));
    environment = {};
    for (const [key, variable] of Object.entries(ROLE_PASSWORD_VARIABLES)) {
      environment[variable] = join(directory, key);
      writeFileSync(join(directory, key), `test-only-${key}\n`);
    }
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it("refuses a setup without any file, naming all three variables", () => {
    expect(() => loadRolePasswords({}, "test-only-superuser")).toThrow(
      `(missing: ${Object.values(ROLE_PASSWORD_VARIABLES).join(", ")})`,
    );
  });

  it("reads the three passwords without their trailing line break", () => {
    expect(loadRolePasswords(environment, "test-only-superuser")).toEqual({
      migrator: "test-only-migrator",
      api: "test-only-api",
      worker: "test-only-worker",
    });
  });

  it.each(Object.values(ROLE_PASSWORD_VARIABLES))("refuses a setup without %s", (variable) => {
    delete environment[variable];

    expect(() => loadRolePasswords(environment, "test-only-superuser")).toThrow(
      `(missing: ${variable})`,
    );
  });

  it.each(["test-only value", "test-only-\u00e9", "test\tonly", "a\nb"])(
    "refuses a password that is not printable ASCII without spaces (case %#)",
    (value) => {
      writeFileSync(join(directory, "api"), value);

      expect(() => loadRolePasswords(environment, "test-only-superuser")).toThrow(
        "POSTGRES_API_PASSWORD_FILE must hold one password of printable ASCII characters",
      );
    },
  );

  it("refuses equal passwords, for every pair including the superuser", () => {
    const different = "must all have different passwords";

    for (const key of ["migrator", "api", "worker"]) {
      expect(() => loadRolePasswords(environment, `test-only-${key}`)).toThrow(different);
    }
    for (const [target, source] of [
      ["api", "migrator"],
      ["worker", "migrator"],
      ["worker", "api"],
    ] as const) {
      writeFileSync(join(directory, target), `test-only-${source}`);
      expect(() => loadRolePasswords(environment, "test-only-superuser")).toThrow(different);
      writeFileSync(join(directory, target), `test-only-${target}`);
    }
  });
});

describe("describeRoleSetupFailure", () => {
  it("reduces a server error to its SQLSTATE", () => {
    const error = new DatabaseError("syntax error near test-only-verifier", 1, "error");
    error.code = "42601";
    error.where = "test-only-verifier";

    expect(describeRoleSetupFailure(error)).toBe(
      "PostgreSQL refused a statement (SQLSTATE 42601); nothing was changed.",
    );
  });

  it("explains a refused superuser password", () => {
    const error = new DatabaseError("password authentication failed", 1, "error");
    error.code = "28P01";

    expect(describeRoleSetupFailure(error)).toContain("SQLSTATE 28P01");
  });

  it("prints its own messages and never those of unknown errors", () => {
    expect(describeRoleSetupFailure(new RoleSetupError("own text"))).toBe("own text");
    expect(describeRoleSetupFailure(new Error("test-only-detail"))).not.toContain("test-only");
    expect(
      describeRoleSetupFailure(Object.assign(new Error("x"), { code: "ECONNREFUSED" })),
    ).toContain("ECONNREFUSED");
  });
});
