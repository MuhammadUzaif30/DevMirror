import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isPathInside, readExternalSecretFile } from "../src/config/secret-file.js";

const SECRET_VALUE = "secret-file-test-value";

describe("readExternalSecretFile", () => {
  let workspaceRoot: string;
  let secretDirectory: string;
  let secretFile: string;

  beforeEach(() => {
    workspaceRoot = mkdtempSync(join(tmpdir(), "devmirror-workspace-"));
    secretDirectory = mkdtempSync(join(tmpdir(), "devmirror-secret-"));
    secretFile = join(secretDirectory, "password");
    writeFileSync(secretFile, SECRET_VALUE + "\n", { mode: 0o600 });
  });

  afterEach(() => {
    rmSync(workspaceRoot, { recursive: true, force: true });
    rmSync(secretDirectory, { recursive: true, force: true });
  });

  function messageFor(path: string | undefined): string {
    try {
      readExternalSecretFile("EXAMPLE_PASSWORD_FILE", path, workspaceRoot);
      return "accepted";
    } catch (error) {
      return (error as Error).message;
    }
  }

  it("reads the password and removes trailing line breaks only", () => {
    expect(readExternalSecretFile("EXAMPLE_PASSWORD_FILE", secretFile, workspaceRoot)).toBe(
      SECRET_VALUE,
    );

    writeFileSync(secretFile, " padded value \r\n\r\n");
    expect(readExternalSecretFile("EXAMPLE_PASSWORD_FILE", secretFile, workspaceRoot)).toBe(
      " padded value ",
    );
  });

  it("trims whitespace around the configured path", () => {
    expect(readExternalSecretFile("EXAMPLE_PASSWORD_FILE", `  ${secretFile} `, workspaceRoot)).toBe(
      SECRET_VALUE,
    );
  });

  it("uses the variable name in every message", () => {
    const insideFile = join(workspaceRoot, "password");
    writeFileSync(insideFile, SECRET_VALUE);
    const emptyFile = join(secretDirectory, "empty");
    writeFileSync(emptyFile, "\n");
    const directory = join(secretDirectory, "directory");
    mkdirSync(directory);

    expect([
      messageFor(undefined),
      messageFor("   "),
      messageFor("relative/password"),
      messageFor(insideFile),
      messageFor(join(secretDirectory, "missing")),
      messageFor(directory),
      messageFor(emptyFile),
    ]).toEqual([
      "EXAMPLE_PASSWORD_FILE must be an absolute path to an external secret file.",
      "EXAMPLE_PASSWORD_FILE must be an absolute path to an external secret file.",
      "EXAMPLE_PASSWORD_FILE must be an absolute path to an external secret file.",
      "EXAMPLE_PASSWORD_FILE must point outside the repository workspace.",
      "EXAMPLE_PASSWORD_FILE must refer to a readable external file.",
      "EXAMPLE_PASSWORD_FILE must refer to a readable external file.",
      "EXAMPLE_PASSWORD_FILE must refer to a non-empty file.",
    ]);
  });

  it("rejects symlinks into or out of the workspace", () => {
    const insideFile = join(workspaceRoot, "password");
    writeFileSync(insideFile, SECRET_VALUE);
    const outsideLinkToInside = join(secretDirectory, "link-to-inside");
    symlinkSync(insideFile, outsideLinkToInside);
    const insideLinkToOutside = join(workspaceRoot, "link-to-outside");
    symlinkSync(secretFile, insideLinkToOutside);

    expect(messageFor(outsideLinkToInside)).toBe(
      "EXAMPLE_PASSWORD_FILE must point outside the repository workspace.",
    );
    expect(messageFor(insideLinkToOutside)).toBe(
      "EXAMPLE_PASSWORD_FILE must point outside the repository workspace.",
    );
  });

  it("never includes the path or the file contents in its messages", () => {
    const insideFile = join(workspaceRoot, "password");
    writeFileSync(insideFile, SECRET_VALUE);

    for (const path of [insideFile, join(secretDirectory, "missing")]) {
      const message = messageFor(path);
      expect(message).not.toContain(SECRET_VALUE);
      expect(message).not.toContain(path);
    }
  });
});

describe("isPathInside", () => {
  it("detects the parent itself and nested paths, but not siblings", () => {
    expect(isPathInside("/workspace", "/workspace")).toBe(true);
    expect(isPathInside("/workspace", "/workspace/a/b")).toBe(true);
    expect(isPathInside("/workspace", "/workspace/../outside")).toBe(false);
    expect(isPathInside("/workspace", "/workspace-other/file")).toBe(false);
    expect(isPathInside("/workspace", "/elsewhere")).toBe(false);
  });
});
