import { describe, expect, it } from "vitest";
import {
  describeAuthConfig,
  loadAuthConfig,
  loadOwnerConfig,
  parseWebOrigin,
} from "../src/auth/config.js";
import { isOwnerIdentifier } from "../src/auth/allowlist.js";

const ORIGIN = { WEB_ORIGIN: "http://localhost:5173" };

describe("loadAuthConfig: the owner-only gate fails closed", () => {
  it("is not configured without any owner setting", () => {
    const config = loadAuthConfig({ ...ORIGIN });

    expect(config.ok).toBe(false);
    expect(describeAuthConfig(config)).toContain("authentication not configured");
  });

  it("is not configured when the owner settings are blank", () => {
    expect(
      loadAuthConfig({ ...ORIGIN, DEVMIRROR_OWNER_EMAIL: " ", DEVMIRROR_OWNER_GITHUB_ID: "" }).ok,
    ).toBe(false);
  });

  it.each([
    ["uppercase", "Owner@example.test"],
    ["no @", "owner.example.test"],
    ["two @", "owner@@example.test"],
    ["no domain dot", "owner@localhost"],
    ["inner whitespace", "own er@example.test"],
    ["too long", "a".repeat(250) + "@example.test"],
  ])("refuses an owner email that is %s, without echoing it", (_label, email) => {
    const config = loadAuthConfig({ ...ORIGIN, DEVMIRROR_OWNER_EMAIL: email });

    expect(config.ok).toBe(false);
    expect(JSON.stringify(config)).not.toContain(email);
    expect(describeAuthConfig(config)).not.toContain(email);
  });

  it.each([
    ["zero", "0"],
    ["a leading zero", "012345678"],
    ["a sign", "+12345678"],
    ["a negative number", "-1"],
    ["a decimal", "1.5"],
    ["an exponent", "1e9"],
    ["hex", "0x10"],
    ["more than 20 digits", "123456789012345678901"],
  ])("refuses a GitHub ID with %s", (_label, githubId) => {
    expect(loadAuthConfig({ ...ORIGIN, DEVMIRROR_OWNER_GITHUB_ID: githubId }).ok).toBe(false);
  });

  it("refuses a valid owner when one of two settings is invalid", () => {
    expect(
      loadAuthConfig({
        ...ORIGIN,
        DEVMIRROR_OWNER_EMAIL: "owner@example.test",
        DEVMIRROR_OWNER_GITHUB_ID: "abc",
      }).ok,
    ).toBe(false);
  });

  it("refuses a missing or invalid WEB_ORIGIN even with a valid owner", () => {
    const owner = { DEVMIRROR_OWNER_EMAIL: "owner@example.test" };

    expect(loadAuthConfig(owner).ok).toBe(false);
    expect(loadAuthConfig({ ...owner, WEB_ORIGIN: "http://example.test" }).ok).toBe(false);
  });

  it("accepts email only, GitHub ID only, or both", () => {
    expect(loadAuthConfig({ ...ORIGIN, DEVMIRROR_OWNER_EMAIL: "owner@example.test" })).toEqual({
      ok: true,
      webOrigin: "http://localhost:5173",
      owner: { email: "owner@example.test" },
    });
    expect(loadAuthConfig({ ...ORIGIN, DEVMIRROR_OWNER_GITHUB_ID: "12345678" })).toEqual({
      ok: true,
      webOrigin: "http://localhost:5173",
      owner: { githubId: "12345678" },
    });
    const both = loadAuthConfig({
      ...ORIGIN,
      DEVMIRROR_OWNER_EMAIL: "owner@example.test",
      DEVMIRROR_OWNER_GITHUB_ID: "12345678",
    });

    expect(both.ok).toBe(true);
    expect(describeAuthConfig(both)).toBe(
      "DevMirror API: authentication configured, owner-only gate active (owner email set, owner GitHub ID set).",
    );
    expect(describeAuthConfig(both)).not.toContain("owner@example.test");
    expect(describeAuthConfig(both)).not.toContain("12345678");
  });

  it("keeps the GitHub ID as an exact string beyond 2^53 (no Number coercion)", () => {
    const config = loadOwnerConfig({ DEVMIRROR_OWNER_GITHUB_ID: "9007199254740993" });

    expect(config).toEqual({ ok: true, owner: { githubId: "9007199254740993" } });
    // As JavaScript numbers these two IDs are equal; as strings they are not.
    expect(Number("9007199254740993")).toBe(Number("9007199254740992"));
    if (config.ok) {
      expect(isOwnerIdentifier(config.owner, "github-id", "9007199254740992")).toBe(false);
      expect(isOwnerIdentifier(config.owner, "github-id", "9007199254740993")).toBe(true);
    }
  });
});

describe("parseWebOrigin", () => {
  it.each([
    ["https://devmirror.example.test", "https://devmirror.example.test"],
    ["http://localhost:5173", "http://localhost:5173"],
  ])("accepts %s", (value, expected) => {
    expect(parseWebOrigin(value)).toBe(expected);
  });

  it.each([
    "http://127.0.0.1:5173",
    "http://devmirror.example.test",
    "http://localhost:5173/",
    "http://localhost:5173/app",
    "http://user@localhost:5173",
    "https://devmirror.example.test?x=1",
    "localhost:5173",
    "",
  ])("refuses %s", (value) => {
    expect(parseWebOrigin(value)).toBeUndefined();
  });
});
