# ADR 0002: Sign-in, server-side sessions and the owner-only gate (Phase 1c)

- Status: **Accepted** (owner, 2026-12-14). PR1 (`auth-sessions`) implements
  sessions, cookies, CSRF, the allowlist and the owner-only gate. Provider
  sign-in (Google, GitHub) follows in PR2 and the web UI in PR3.
- Date: 2026-12-14
- Required by: `PROJECT_CONTEXT.md` Section 17 (1c), Section 20 (D9, D13),
  Section 6B

## Context

DevMirror needs Google and GitHub sign-in with backend allowlisting and
server-side sessions in HTTP-only cookies (D9). Sign-in is distinct from
repository authorization. D9 asks for a comparison of auth libraries before
choosing one. The project keeps dependencies minimal (no Octokit so far).
The API and worker still connect to PostgreSQL as the bootstrap superuser
(KNOWN GAP, Section 21); auth tables raise the cost of that gap.

## Library comparison (D9)

- **Passport.js** (plus strategies and `express-session`): mature, but the
  common GitHub strategy targets OAuth Apps and does not revoke the user
  token, sessions come from `express-session` with its own store and signed
  cookie, and several transitive packages would handle cookies and tokens.
- **Better Auth**: a full framework that owns its own schema, session storage
  and routes; adopting it would replace the reviewed data model (Section 8)
  and much of the security policy with framework defaults.
- **openid-client**: a small, certified OIDC client (depends on `jose`);
  the fallback if a certified library is later preferred for Google.
- **Hand-rolled with Node `crypto` and `fetch`** (chosen): the flows are
  small, the repository already owns a strict HTTP client with a host
  allowlist and JWT code, and every rule (cookie attributes, CSRF, owner gate,
  token revocation) stays visible and tested. No new runtime dependency.

## Decision

1. **GitHub sign-in** uses the existing dev GitHub App's user authorization
   (not an OAuth App): D1 requires a GitHub App, and Phase 7 needs a user
   token from the same App for `GET /user/installations`. **Google** requests
   the scopes `openid email` only (not `profile`).
2. **Sessions in PostgreSQL**, not Redis: revoke-all and allowlist checks are
   relational, the Redis `api` ACL user needs no keys, and sessions survive a
   Redis restart.
3. **Storage:** session IDs are stored as SHA-256 hashes; the CSRF value is a
   per-session random value stored in plaintext in the sessions row (useless
   without the session cookie). Rows also hold `user_id`, `created_at`,
   `last_seen_at` and `expires_at`. No provider access, refresh or ID token
   is stored anywhere (D13). Because the session ID is opaque and random,
   **no session signing secret** exists.
4. **Cookie:** `__Host-dm_session`, 32 random bytes as unpadded base64url;
   `HttpOnly; Secure; Path=/; SameSite=Strict`, no `Domain`,
   `Max-Age=86400` (the absolute lifetime). Logout and revoke-all clear it
   with the same attributes and `Max-Age=0`.
5. **Lifetimes:** idle 2 hours, absolute 24 hours (matching D13's 24-hour
   freshness window); `last_seen_at` is written at most every 5 minutes.
   Expired sessions are deleted when presented.
6. **Rotation:** every sign-in or link issues a new session ID and deletes any
   session the request presented (session fixation). Logout deletes the
   session; revoke-all (`POST /auth/sessions/revoke-all`, added to Section 9) deletes every session of the user. Both clear the browser's cookie.
7. **Every request** re-checks, in the same query, that the user is not
   deleted and still has an effective allowlist entry.
8. **Cookie parsing** is hand-rolled and strict. Header-level problems (over
   4096 bytes, a malformed pair, the session cookie twice) answer **400
   `INVALID_COOKIE`**. A well-formed header whose session value is invalid
   (not canonical unpadded base64url, not exactly 32 bytes, unknown or
   expired) answers **401 `UNAUTHENTICATED` plus the clearing cookie**, so a
   browser never stays stuck with a bad cookie.
9. **CSRF** on every request other than GET and HEAD, all required: `Origin`
   exactly equal to `WEB_ORIGIN` (missing Origin refused); `Sec-Fetch-Site`
   equal to `same-origin` when present; `X-CSRF-Token` equal to the session's
   value (constant-time comparison). Bodies must be `application/json` (at
   most 1 KiB). `GET /auth/me` returns the CSRF value.
10. **Owner-only gate** (until the PostgreSQL least-privilege role slice is
    done): only the owner may hold an allowlist entry or a session. The owner
    is identified by `DEVMIRROR_OWNER_EMAIL` and/or
    `DEVMIRROR_OWNER_GITHUB_ID`, supplied by the owner at runtime (at least
    one; lowercase email form; positive integer ID). It is enforced twice:
    the allowlist command refuses to add anything but the owner's own
    identifiers, and the API treats an allowlist row as effective only if it
    matches the owner settings, so a row inserted directly in SQL grants
    nothing. A Google identity qualifies only by a provider-verified email
    equal to the owner email; a GitHub identity only by a numeric ID equal to
    the owner ID, compared as decimal text (never as a JavaScript number).
    **Fail closed:** missing or invalid settings make every auth route answer
    503 `AUTH_NOT_CONFIGURED` and the command refuse to add; `/health` and
    `/ready` are unaffected. **There is no off flag**: lifting the gate needs
    a code change and an amendment to this ADR.
11. **Accounts and linking (PR2):** identities are keyed by
    `(provider, provider_user_id)`; auto-link only when both emails are
    provider-verified and exactly one user matches; manual link/unlink
    (`/auth/identities`) is deferred to a later slice.

## Cookie and redirect note

After a provider callback (a cross-site top-level navigation) the API sets
the session cookie and redirects to `/`. Browsers may not send a
`SameSite=Strict` cookie on that landing document request. Nothing
server-side may need the session cookie on that request: the SPA calls
`/auth/me` after load, which is same-site and carries the cookie. If Strict
ever causes a bounce in the live proof, the fallback is `SameSite=Lax` for
the session cookie with the three CSRF checks unchanged.

## Consequences

- Removing the owner from the allowlist, or soft-deleting the user, ends
  their sessions on the next request.
- Expired sessions that are never presented again stay in the table until a
  periodic sweep exists (tracked; PR2 adds it for `sessions` and
  `oauth_transactions`).
- Live proofs with the real providers are pending (Section 21, 1c).
