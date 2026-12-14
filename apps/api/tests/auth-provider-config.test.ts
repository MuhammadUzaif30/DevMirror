import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  describeProviderConfig,
  loadGitHubSignInConfig,
  loadGoogleSignInConfig,
} from "../src/auth/provider-config.js";
import {
  AUTH_SWEEP_INTERVAL_MS,
  startAuthSweep,
  sweepExpiredAuthRows,
} from "../src/auth/oauth-transactions.js";
import {
  FAKE_GITHUB_CLIENT_ID,
  FAKE_GITHUB_CLIENT_SECRET,
  FAKE_GOOGLE_CLIENT_ID,
  FAKE_GOOGLE_CLIENT_SECRET,
} from "./auth-provider-fakes.js";
import type { Pool } from "pg";

let workspace: string;
let secrets: string;

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), "devmirror-workspace-"));
  secrets = mkdtempSync(join(tmpdir(), "devmirror-oauth-secret-"));
});

afterEach(() => {
  rmSync(workspace, { recursive: true, force: true });
  rmSync(secrets, { recursive: true, force: true });
});

function secretFile(name: string, contents: string, directory = secrets): string {
  const path = join(directory, name);
  writeFileSync(path, contents);
  chmodSync(path, 0o600);
  return path;
}

describe("sign-in provider config (all-or-nothing)", () => {
  it("is not configured when both settings are unset or blank", () => {
    expect(loadGoogleSignInConfig({}, workspace)).toEqual({ configured: false });
    expect(
      loadGitHubSignInConfig(
        { GITHUB_APP_CLIENT_ID: " ", GITHUB_APP_CLIENT_SECRET_FILE: "" },
        workspace,
      ),
    ).toEqual({ configured: false });
  });

  it("loads both providers from a client ID and an external secret file", () => {
    const google = secretFile("google", `${FAKE_GOOGLE_CLIENT_SECRET}\n`);
    const github = secretFile("github", FAKE_GITHUB_CLIENT_SECRET);

    expect(
      loadGoogleSignInConfig(
        { GOOGLE_OAUTH_CLIENT_ID: FAKE_GOOGLE_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET_FILE: google },
        workspace,
      ),
    ).toEqual({
      configured: true,
      clientId: FAKE_GOOGLE_CLIENT_ID,
      clientSecret: FAKE_GOOGLE_CLIENT_SECRET,
    });
    expect(
      loadGitHubSignInConfig(
        { GITHUB_APP_CLIENT_ID: FAKE_GITHUB_CLIENT_ID, GITHUB_APP_CLIENT_SECRET_FILE: github },
        workspace,
      ),
    ).toEqual({
      configured: true,
      clientId: FAKE_GITHUB_CLIENT_ID,
      clientSecret: FAKE_GITHUB_CLIENT_SECRET,
    });
  });

  it("refuses one setting without the other, naming only the missing setting", () => {
    expect(() =>
      loadGoogleSignInConfig({ GOOGLE_OAUTH_CLIENT_ID: FAKE_GOOGLE_CLIENT_ID }, workspace),
    ).toThrow(
      "The Google sign-in configuration is incomplete: set GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET_FILE together (missing: GOOGLE_OAUTH_CLIENT_SECRET_FILE).",
    );
    expect(() =>
      loadGitHubSignInConfig(
        { GITHUB_APP_CLIENT_SECRET_FILE: secretFile("g", FAKE_GITHUB_CLIENT_SECRET) },
        workspace,
      ),
    ).toThrow("(missing: GITHUB_APP_CLIENT_ID)");
  });

  it("refuses client IDs of the wrong form without echoing them", () => {
    const path = secretFile("s", FAKE_GOOGLE_CLIENT_SECRET);

    for (const clientId of [
      "12345.apps.googleusercontent.com",
      "x-y.evil.example",
      "123-abc.apps.googleusercontent.com/",
    ]) {
      expect(() =>
        loadGoogleSignInConfig(
          { GOOGLE_OAUTH_CLIENT_ID: clientId, GOOGLE_OAUTH_CLIENT_SECRET_FILE: path },
          workspace,
        ),
      ).toThrow(/^GOOGLE_OAUTH_CLIENT_ID does not have the form of a Google client ID\.$/);
    }

    for (const clientId of ["Iv1", "Iv23li/../x", "abcd1234efgh"]) {
      expect(() =>
        loadGitHubSignInConfig(
          { GITHUB_APP_CLIENT_ID: clientId, GITHUB_APP_CLIENT_SECRET_FILE: path },
          workspace,
        ),
      ).toThrow(/^GITHUB_APP_CLIENT_ID does not have the form of a GitHub client ID\.$/);
    }
  });

  it("refuses a secret file inside the workspace, an empty one, and an implausible secret", () => {
    const inside = secretFile("inside", FAKE_GOOGLE_CLIENT_SECRET, workspace);
    const env = (path: string) => ({
      GOOGLE_OAUTH_CLIENT_ID: FAKE_GOOGLE_CLIENT_ID,
      GOOGLE_OAUTH_CLIENT_SECRET_FILE: path,
    });

    expect(() => loadGoogleSignInConfig(env(inside), workspace)).toThrow(
      /GOOGLE_OAUTH_CLIENT_SECRET_FILE/,
    );
    expect(() => loadGoogleSignInConfig(env(secretFile("empty", "")), workspace)).toThrow(
      /non-empty/,
    );

    for (const contents of ["short", "two words in a file here", "line1\nline2-0123456789"]) {
      let message = "";

      try {
        loadGoogleSignInConfig(env(secretFile("bad", contents)), workspace);
      } catch (error) {
        message = (error as Error).message;
      }

      expect(message).toBe(
        "GOOGLE_OAUTH_CLIENT_SECRET_FILE must refer to a file holding one client secret (16-256 printable characters, no spaces).",
      );
      expect(message).not.toContain(contents);
    }
  });

  it("describes the configuration without the client ID or secret", () => {
    const configured = {
      configured: true as const,
      clientId: FAKE_GOOGLE_CLIENT_ID,
      clientSecret: FAKE_GOOGLE_CLIENT_SECRET,
    };

    expect(describeProviderConfig("Google", configured)).toBe(
      "DevMirror API: Google sign-in configured.",
    );
    expect(describeProviderConfig("GitHub", { configured: false })).toBe(
      "DevMirror API: GitHub sign-in not configured; its routes answer 503.",
    );
  });
});

describe("periodic auth sweep", () => {
  function fakePool(result: () => Promise<{ rowCount: number }>) {
    const queries: { text: string; values: unknown[] }[] = [];
    const pool = {
      query: async (text: string, values: unknown[]) => {
        queries.push({ text, values });
        return result();
      },
    } as unknown as Pool;

    return { pool, queries };
  }

  it("deletes expired sessions (absolute and idle) and expired transactions", async () => {
    const { pool, queries } = fakePool(async () => ({ rowCount: 3 }));
    const now = new Date("2026-12-14T12:00:00.000Z");

    await expect(sweepExpiredAuthRows(pool, now)).resolves.toEqual({
      sessions: 3,
      transactions: 3,
    });
    expect(queries).toEqual([
      {
        text: "DELETE FROM sessions WHERE expires_at <= $1 OR last_seen_at <= $2",
        values: [now, new Date("2026-12-14T10:00:00.000Z")],
      },
      { text: "DELETE FROM oauth_transactions WHERE expires_at <= $1", values: [now] },
    ]);
  });

  it("runs at startup and then hourly, logs counts only, and stops cleanly", async () => {
    expect(AUTH_SWEEP_INTERVAL_MS).toBe(3_600_000);
    const { pool, queries } = fakePool(async () => ({ rowCount: 1 }));
    const lines: string[] = [];
    const stop = startAuthSweep(pool, { intervalMs: 20, log: (line) => lines.push(line) });

    await new Promise((resolve) => setTimeout(resolve, 70));
    stop();
    const after = queries.length;
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(after).toBeGreaterThanOrEqual(4);
    expect(queries.length).toBe(after);
    expect(lines[0]).toBe(
      "DevMirror API: auth sweep removed 1 expired session(s) and 1 expired sign-in transaction(s).",
    );
  });

  it("logs a failed sweep by error class only and keeps running", async () => {
    const { pool } = fakePool(async () => {
      throw new TypeError("connection to postgres://user:secret@db failed");
    });
    const lines: string[] = [];
    const stop = startAuthSweep(pool, { intervalMs: 1_000_000, log: (line) => lines.push(line) });
    await new Promise((resolve) => setTimeout(resolve, 10));
    stop();

    expect(lines).toEqual(["DevMirror API: auth sweep failed (TypeError)."]);
  });
});
