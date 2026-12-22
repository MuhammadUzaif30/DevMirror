import { createHash, createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createScramVerifier, matchesScramVerifier } from "../src/db/scram.js";

describe("SCRAM-SHA-256 verifiers", () => {
  // The example exchange of RFC 7677, section 3 (user "user", password "pencil").
  it("matches the RFC 7677 test vector", () => {
    const salt = Buffer.from("W22ZaJ0SNY7soEsUEjb6gQ==", "base64");
    const verifier = createScramVerifier("pencil", salt);
    const [, storedKey = "", serverKey = ""] = /\$([^$:]+):([^$:]+)$/.exec(verifier) ?? [];
    const authMessage =
      "n=user,r=rOprNGfwEbeRWgbNEkqO,r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0," +
      "s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096,c=biws,r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0";

    expect(verifier.startsWith("SCRAM-SHA-256$4096:W22ZaJ0SNY7soEsUEjb6gQ==$")).toBe(true);
    // v= is HMAC(ServerKey, AuthMessage).
    expect(
      createHmac("sha256", Buffer.from(serverKey, "base64")).update(authMessage).digest("base64"),
    ).toBe("6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=");
    // p= is ClientKey XOR HMAC(StoredKey, AuthMessage), and SHA-256(ClientKey) is StoredKey.
    const signature = createHmac("sha256", Buffer.from(storedKey, "base64"))
      .update(authMessage)
      .digest();
    const proof = Buffer.from("dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ=", "base64");
    const clientKey = Buffer.from(proof.map((byte, index) => byte ^ (signature[index] ?? 0)));
    expect(createHash("sha256").update(clientKey).digest("base64")).toBe(storedKey);
  });

  it("uses a new salt each time and still recognizes its password", () => {
    const first = createScramVerifier("test-only-value");
    const second = createScramVerifier("test-only-value");

    expect(first).not.toBe(second);
    expect(matchesScramVerifier("test-only-value", first)).toBe(true);
    expect(matchesScramVerifier("test-only-value", second)).toBe(true);
    expect(matchesScramVerifier("test-only-other", first)).toBe(false);
  });

  it.each([
    ["no password", null],
    ["an empty string", ""],
    ["an MD5 hash", "md5" + "0".repeat(32)],
    ["another iteration count", createScramVerifier("test-only-value").replace("4096", "1")],
    ["a truncated key", createScramVerifier("test-only-value").slice(0, -8)],
  ])("does not recognize %s", (_label, stored) => {
    expect(matchesScramVerifier("test-only-value", stored)).toBe(false);
  });
});
