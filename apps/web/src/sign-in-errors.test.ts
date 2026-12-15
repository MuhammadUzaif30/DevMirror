import { describe, expect, it } from "vitest";
import { GENERIC_SIGN_IN_ERROR, signInErrorMessage } from "./sign-in-errors";

describe("signInErrorMessage", () => {
  it("shows nothing without an error value", () => {
    expect(signInErrorMessage(null)).toBeUndefined();
  });

  it("maps the three fixed codes to their own fixed messages", () => {
    const messages = ["not_allowed", "sign_in_failed", "provider_unavailable"].map((code) =>
      signInErrorMessage(code),
    );

    expect(messages).toEqual([
      "This account is not allowed to use DevMirror.",
      "Sign-in failed. Please try again.",
      "The sign-in provider is unavailable right now. Please try again later.",
    ]);
  });

  it.each([
    "",
    "NOT_ALLOWED",
    " not_allowed",
    "not_allowed ",
    "__proto__",
    "toString",
    "constructor",
    "<img src=x onerror=alert(1)>",
    "unknown_code",
  ])("gives any other value (%j) the generic message", (value) => {
    expect(signInErrorMessage(value)).toBe(GENERIC_SIGN_IN_ERROR);
  });
});
