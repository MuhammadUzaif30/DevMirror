import { generateKeyPairSync, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  APP_JWT_BACKDATE_SECONDS,
  APP_JWT_LIFETIME_SECONDS,
  createAppJwt,
} from "../src/github/jwt.js";
import { throwawayRsaKeyPair } from "./github-test-helpers.js";

const { privateKey, publicKey } = throwawayRsaKeyPair();
const NOW_MS = Date.UTC(2026, 11, 13, 12, 0, 0, 750);

function decode(part: string): unknown {
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
}

describe("createAppJwt", () => {
  it("signs an RS256 token that verifies with the throwaway public key", () => {
    const jwt = createAppJwt(123456, privateKey, NOW_MS);
    const [header, payload, signature] = jwt.split(".") as [string, string, string];

    expect(jwt.split(".")).toHaveLength(3);
    expect(decode(header)).toEqual({ alg: "RS256", typ: "JWT" });
    expect(
      verify(
        "sha256",
        Buffer.from(header + "." + payload),
        publicKey,
        Buffer.from(signature, "base64url"),
      ),
    ).toBe(true);
  });

  it("sets iat to now - 60 s, exp to now + 9 min and iss to the App ID", () => {
    const [, payload] = createAppJwt(123456, privateKey, NOW_MS).split(".") as [string, string];
    const nowSeconds = Math.floor(NOW_MS / 1000);

    expect(APP_JWT_BACKDATE_SECONDS).toBe(60);
    expect(APP_JWT_LIFETIME_SECONDS).toBe(540);
    expect(decode(payload)).toEqual({
      iat: nowSeconds - 60,
      exp: nowSeconds + 540,
      iss: 123456,
    });
  });

  it("does not verify with another key or after tampering (negative controls)", () => {
    const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey;
    const [header, payload, signature] = createAppJwt(1, privateKey, NOW_MS).split(".") as [
      string,
      string,
      string,
    ];
    const tampered = Buffer.from(JSON.stringify({ iat: 0, exp: 0, iss: 2 })).toString("base64url");

    expect(
      verify(
        "sha256",
        Buffer.from(header + "." + payload),
        other,
        Buffer.from(signature, "base64url"),
      ),
    ).toBe(false);
    expect(
      verify(
        "sha256",
        Buffer.from(header + "." + tampered),
        publicKey,
        Buffer.from(signature, "base64url"),
      ),
    ).toBe(false);
  });
});
