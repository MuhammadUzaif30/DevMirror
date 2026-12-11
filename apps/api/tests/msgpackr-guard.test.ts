import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { msgpackrGuardFailure } from "../src/config/msgpackr-guard.js";

// The worker's msgpackr start guard (C2c): the pure check, where it sits in
// the worker's imports, and the real worker refusing to start.
const NOT_SET =
  'DevMirror worker could not start: MSGPACKR_NATIVE_ACCELERATION_DISABLED is not set; it must be "true" so that msgpackr\'s native add-on stays off.';
const NOT_EXACT =
  'DevMirror worker could not start: MSGPACKR_NATIVE_ACCELERATION_DISABLED must be exactly "true" so that msgpackr\'s native add-on stays off.';
// The worker's next check after the guard (worker.ts, loadRedisConfig).
const REDIS_URL_REQUIRED = "DevMirror worker could not start: REDIS_URL is required.";

const repositoryRoot = new URL("../../../", import.meta.url);
const sourceFile = (path: string) => readFileSync(new URL(path, repositoryRoot), "utf8");

describe("msgpackrGuardFailure", () => {
  it('refuses an unset variable, and passes "true" (control)', () => {
    expect(msgpackrGuardFailure({})).toBe(NOT_SET);
    expect(msgpackrGuardFailure({ MSGPACKR_NATIVE_ACCELERATION_DISABLED: "true" })).toBeUndefined();
  });

  it.each(["", "false", "1", "TRUE", "True", " true", "true ", "yes"])(
    'refuses %j, and passes "true" (control)',
    (value) => {
      expect(msgpackrGuardFailure({ MSGPACKR_NATIVE_ACCELERATION_DISABLED: value })).toBe(
        NOT_EXACT,
      );
      expect(
        msgpackrGuardFailure({ MSGPACKR_NATIVE_ACCELERATION_DISABLED: "true" }),
      ).toBeUndefined();
    },
  );

  it("never repeats the value", () => {
    const failure = msgpackrGuardFailure({
      MSGPACKR_NATIVE_ACCELERATION_DISABLED: "value-that-must-not-appear",
    });

    expect(failure).toBe(NOT_EXACT);
    expect(failure).not.toContain("value-that-must-not-appear");
  });
});

/** Every module specifier of the file's import and export-from statements, in order. */
function importSpecifiers(text: string): string[] {
  return [...text.matchAll(/^\s*(?:import|export)\b[^"'`;]*?["']([^"']+)["']/gm)].map(
    (match) => match[1] ?? "",
  );
}

describe("msgpackr guard placement", () => {
  it("is the worker's first import", () => {
    expect(importSpecifiers(sourceFile("apps/api/src/worker.ts"))[0]).toBe(
      "./config/msgpackr-guard-run.js",
    );
  });

  it("runs from a module whose only import is the pure guard", () => {
    const text = sourceFile("apps/api/src/config/msgpackr-guard-run.ts");

    expect(importSpecifiers(text)).toEqual(["./msgpackr-guard.js"]);
    expect(text).not.toMatch(/\brequire\s*\(|\bimport\s*\(/);
  });

  it("checks with a pure module that imports nothing", () => {
    const text = sourceFile("apps/api/src/config/msgpackr-guard.ts");

    expect(importSpecifiers(text)).toEqual([]);
    expect(text).not.toMatch(/\brequire\s*\(|\bimport\s*\(|\bprocess\b|\bconsole\b/);
  });
});

/**
 * Runs the worker's source (through tsx) with exactly the given environment:
 * nothing inherited, no Redis or database settings, no secrets, so it can
 * reach neither the network nor any service.
 */
function runWorker(environment: Record<string, string>) {
  const result = spawnSync(process.execPath, ["--import", "tsx", "apps/api/src/worker.ts"], {
    cwd: repositoryRoot,
    env: { TSX_TSCONFIG_PATH: "apps/api/tsconfig.json", ...environment },
    encoding: "utf8",
    timeout: 30_000,
  });
  const lines = result.stderr.split("\n");
  const count = (line: string) => lines.filter((candidate) => candidate === line).length;

  return { status: result.status, signal: result.signal, count };
}

describe("worker start with the msgpackr guard", () => {
  it("refuses to start with the variable unset (exit 1, one line)", () => {
    const result = runWorker({});

    expect(result.signal).toBeNull();
    expect(result.status).toBe(1);
    expect(result.count(NOT_SET)).toBe(1);
    expect(result.count(REDIS_URL_REQUIRED)).toBe(0);
  });

  it('refuses to start with "false" (exit 1, one line)', () => {
    const result = runWorker({ MSGPACKR_NATIVE_ACCELERATION_DISABLED: "false" });

    expect(result.signal).toBeNull();
    expect(result.status).toBe(1);
    expect(result.count(NOT_EXACT)).toBe(1);
    expect(result.count(REDIS_URL_REQUIRED)).toBe(0);
  });

  it('passes "true" on to the next check, REDIS_URL (control)', () => {
    const result = runWorker({ MSGPACKR_NATIVE_ACCELERATION_DISABLED: "true" });

    expect(result.signal).toBeNull();
    expect(result.status).toBe(1);
    expect(result.count(REDIS_URL_REQUIRED)).toBe(1);
    expect(result.count(NOT_SET)).toBe(0);
    expect(result.count(NOT_EXACT)).toBe(0);
  });
});
