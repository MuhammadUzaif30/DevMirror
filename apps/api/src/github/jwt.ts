import { type KeyObject, sign } from "node:crypto";

/** Issued this long in the past, to allow for clock drift (GitHub's advice). */
export const APP_JWT_BACKDATE_SECONDS = 60;
/** Valid this long from now; GitHub accepts at most 10 minutes. */
export const APP_JWT_LIFETIME_SECONDS = 9 * 60;

function base64UrlJson(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

/**
 * The GitHub App's JSON Web Token (RS256, signed with Node's crypto): iat is
 * now - 60 s, exp is now + 9 min, iss is the App ID. It authenticates only
 * the request that mints an installation token.
 */
export function createAppJwt(appId: number, privateKey: KeyObject, nowMs: number): string {
  const nowSeconds = Math.floor(nowMs / 1000);
  const signingInput =
    base64UrlJson({ alg: "RS256", typ: "JWT" }) +
    "." +
    base64UrlJson({
      iat: nowSeconds - APP_JWT_BACKDATE_SECONDS,
      exp: nowSeconds + APP_JWT_LIFETIME_SECONDS,
      iss: appId,
    });
  const signature = sign("sha256", Buffer.from(signingInput), privateKey).toString("base64url");

  return signingInput + "." + signature;
}
