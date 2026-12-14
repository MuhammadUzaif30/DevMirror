import { describe, expect, it } from "vitest";
import {
  COOKIE_HEADER_MAX_BYTES,
  SESSION_COOKIE_NAME,
  decodeSessionId,
  encodeSessionId,
  parseCookieHeader,
  sessionClearCookie,
  sessionSetCookie,
} from "../src/auth/cookies.js";

// A fixed, obviously fake session ID (32 bytes 0x01..0x20).
const FAKE_ID = Buffer.from(Array.from({ length: 32 }, (_value, index) => index + 1));
const FAKE_VALUE = FAKE_ID.toString("base64url");

describe("parseCookieHeader: header-level checks (400 INVALID_COOKIE)", () => {
  it("accepts no header and an empty header as no session", () => {
    expect(parseCookieHeader(undefined)).toEqual({ kind: "ok", sessionValue: undefined });
    expect(parseCookieHeader("")).toEqual({ kind: "ok", sessionValue: undefined });
  });

  it("finds the session cookie among other cookies", () => {
    expect(parseCookieHeader(`theme=dark; ${SESSION_COOKIE_NAME}=${FAKE_VALUE}; x=1`)).toEqual({
      kind: "ok",
      sessionValue: FAKE_VALUE,
    });
  });

  it("accepts a header of exactly the cap and refuses one byte more", () => {
    const prefix = `${SESSION_COOKIE_NAME}=${FAKE_VALUE}; pad=`;
    const atCap = prefix + "a".repeat(COOKIE_HEADER_MAX_BYTES - prefix.length);

    expect(atCap.length).toBe(COOKIE_HEADER_MAX_BYTES);
    expect(parseCookieHeader(atCap).kind).toBe("ok");
    expect(parseCookieHeader(atCap + "a")).toEqual({ kind: "invalid-header" });
  });

  it("refuses the session cookie twice, even with the same value", () => {
    expect(
      parseCookieHeader(
        `${SESSION_COOKIE_NAME}=${FAKE_VALUE}; ${SESSION_COOKIE_NAME}=${FAKE_VALUE}`,
      ),
    ).toEqual({ kind: "invalid-header" });
  });

  it.each([
    ["a pair without '='", "novalue"],
    ["an empty name", "=x"],
    ["an empty pair (trailing separator)", "a=1; "],
    ["an empty pair (double separator)", "a=1; ; b=2"],
    ["a separator without a space", "a=1;b=2"],
    ["a name with a space", "a b=1"],
    ["a name with a non-token character", "a(b)=1"],
    ["a control character in a value", "a=1\u0001"],
    ["a tab in a value", "a=x\ty"],
    ["leading whitespace", " a=1"],
  ])("refuses %s", (_label, header) => {
    expect(parseCookieHeader(header)).toEqual({ kind: "invalid-header" });
  });
});

describe("decodeSessionId: value checks (401 + clearing cookie)", () => {
  it("decodes a canonical 32-byte value", () => {
    expect(FAKE_VALUE).toHaveLength(43);
    expect(decodeSessionId(FAKE_VALUE)?.equals(FAKE_ID)).toBe(true);
    expect(encodeSessionId(FAKE_ID)).toBe(FAKE_VALUE);
  });

  it.each([
    ["padded base64url", FAKE_VALUE + "="],
    // 0xfb bytes encode to "+/v7..." in standard base64.
    ["standard base64 characters", Buffer.alloc(32, 0xfb).toString("base64").replace(/=+$/, "")],
    ["too short (31 bytes)", FAKE_ID.subarray(0, 31).toString("base64url")],
    ["too long (33 bytes)", Buffer.concat([FAKE_ID, Buffer.from([1])]).toString("base64url")],
    ["empty", ""],
    ["a quoted value", `"${FAKE_VALUE.slice(0, 41)}"`],
  ])("refuses %s", (_label, value) => {
    expect(decodeSessionId(value)).toBeUndefined();
  });

  it("refuses a last character whose unused bits are set (re-encoding differs)", () => {
    // 32 bytes leave 2 unused bits in the last character; "B" sets one.
    const canonicalLast = FAKE_VALUE.at(-1);
    const nonCanonical = FAKE_VALUE.slice(0, 42) + (canonicalLast === "B" ? "C" : "B");

    expect(Buffer.from(nonCanonical, "base64url")).toHaveLength(32);
    expect(decodeSessionId(nonCanonical)).toBeUndefined();
  });

  it("encodeSessionId refuses an ID that is not 32 bytes", () => {
    expect(() => encodeSessionId(Buffer.alloc(31))).toThrow();
  });
});

describe("Set-Cookie values", () => {
  it("sets the session cookie with the exact attributes", () => {
    expect(sessionSetCookie(FAKE_VALUE, 86_400)).toBe(
      `__Host-dm_session=${FAKE_VALUE}; Max-Age=86400; Path=/; HttpOnly; Secure; SameSite=Strict`,
    );
  });

  it("clears it with the same attributes and Max-Age=0", () => {
    expect(sessionClearCookie()).toBe(
      "__Host-dm_session=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Strict",
    );
  });

  it("never carries a Domain attribute", () => {
    expect(sessionSetCookie(FAKE_VALUE, 86_400)).not.toMatch(/domain/i);
    expect(sessionClearCookie()).not.toMatch(/domain/i);
  });

  it("refuses to set an invalid value or Max-Age", () => {
    expect(() => sessionSetCookie("not-a-session-id", 86_400)).toThrow();
    expect(() => sessionSetCookie(FAKE_VALUE, 0)).toThrow();
    expect(() => sessionSetCookie(FAKE_VALUE, 1.5)).toThrow();
  });
});
