import { createHash, createHmac, pbkdf2Sync, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * PostgreSQL SCRAM-SHA-256 password verifiers (RFC 5802, RFC 7677), computed
 * here so that a password itself is never sent to the server. PostgreSQL
 * stores a string of this form unchanged:
 * SCRAM-SHA-256$<iterations>:<salt>$<StoredKey>:<ServerKey> (base64 parts).
 *
 * A verifier is a secret too (it allows offline guessing): never log one.
 */
export const SCRAM_ITERATIONS = 4_096;
const SALT_BYTES = 16;
const KEY_BYTES = 32;
const VERIFIER_FORM =
  /^SCRAM-SHA-256\$([1-9][0-9]{0,9}):([A-Za-z0-9+/=]+)\$([A-Za-z0-9+/=]+):([A-Za-z0-9+/=]+)$/;

function deriveKeys(password: string, salt: Buffer, iterations: number) {
  const salted = pbkdf2Sync(password, salt, iterations, KEY_BYTES, "sha256");
  const clientKey = createHmac("sha256", salted).update("Client Key").digest();

  return {
    storedKey: createHash("sha256").update(clientKey).digest(),
    serverKey: createHmac("sha256", salted).update("Server Key").digest(),
  };
}

/**
 * The password must be printable ASCII without spaces, for which the SASLprep
 * normalization that clients apply changes nothing (roles.ts checks it).
 */
export function createScramVerifier(
  password: string,
  salt: Buffer = randomBytes(SALT_BYTES),
): string {
  const { storedKey, serverKey } = deriveKeys(password, salt, SCRAM_ITERATIONS);

  return `SCRAM-SHA-256$${SCRAM_ITERATIONS}:${salt.toString("base64")}$${storedKey.toString("base64")}:${serverKey.toString("base64")}`;
}

/** True if the stored verifier was made from this password. */
export function matchesScramVerifier(password: string, verifier: string | null): boolean {
  const parts = VERIFIER_FORM.exec(verifier ?? "");

  if (!parts) {
    return false;
  }

  const iterations = Number(parts[1]);
  const storedKey = Buffer.from(parts[3] ?? "", "base64");
  const serverKey = Buffer.from(parts[4] ?? "", "base64");

  if (
    iterations !== SCRAM_ITERATIONS ||
    storedKey.length !== KEY_BYTES ||
    serverKey.length !== KEY_BYTES
  ) {
    return false;
  }

  const expected = deriveKeys(password, Buffer.from(parts[2] ?? "", "base64"), iterations);

  return (
    timingSafeEqual(expected.storedKey, storedKey) && timingSafeEqual(expected.serverKey, serverKey)
  );
}
