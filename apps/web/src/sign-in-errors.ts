/**
 * Maps the API's fixed sign-in error codes (ADR 0002) to fixed messages.
 * The query value is only compared, never shown: any other value gets the
 * generic message.
 */

export const GENERIC_SIGN_IN_ERROR = "Sign-in did not complete. Please try again.";

export function signInErrorMessage(value: string | null): string | undefined {
  if (value === null) {
    return undefined;
  }

  switch (value) {
    case "not_allowed":
      return "This account is not allowed to use DevMirror.";
    case "sign_in_failed":
      return "Sign-in failed. Please try again.";
    case "provider_unavailable":
      return "The sign-in provider is unavailable right now. Please try again later.";
    default:
      return GENERIC_SIGN_IN_ERROR;
  }
}
