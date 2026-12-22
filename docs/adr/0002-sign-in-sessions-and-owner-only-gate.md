# ADR 0002: Sign-in, server-side sessions and the owner-only gate (Phase 1c)

- Status: **Accepted; live proofs passed 2026-12-15** (owner, 2026-12-14). PR1 (`auth-sessions`) implements
  sessions, cookies, CSRF, the allowlist and the owner-only gate. PR2
  (`auth-providers`) implements Google and GitHub sign-in (decisions 12-17)
  and the periodic sweep. PR3 (`auth-web`) adds the minimal sign-in web
  UI (no new dependency). Live proofs with the real providers: owner-run,
  passed 2026-12-15.
- Date: 2026-12-14
- Required by: `PROJECT_CONTEXT.md` Section 17 (1c), Section 20 (D9, D13),
  Section 6B

## Context

DevMirror needs Google and GitHub sign-in with backend allowlisting and
server-side sessions in HTTP-only cookies (D9). Sign-in is distinct from
repository authorization. D9 asks for a comparison of auth libraries before
choosing one. The project keeps dependencies minimal (no Octokit so far).
At the time, the API and worker connected to PostgreSQL as the bootstrap
superuser (KNOWN GAP, Section 21); auth tables raised the cost of that gap. ADR
0003 closed it on 2026-12-22.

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
10. **Owner-only gate** (in force until this ADR is amended; the PostgreSQL
    least-privilege roles of ADR 0003 do not lift it): only the owner may hold an allowlist entry or a session. The owner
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

12. **Sign-in routes (PR2):** `GET /api/v1/auth/{google,github}` (start) and
    `GET /api/v1/auth/{google,github}/callback`. They run after cookie
    parsing and before the session and CSRF checks (they are GET
    navigations without a session; state, PKCE and the transaction cookie
    protect them). Redirect URIs are `WEB_ORIGIN` + the callback path, never
    built from `Host` or forwarding headers. Success redirects to
    `WEB_ORIGIN/`; every failure to `WEB_ORIGIN/sign-in?error=<code>` with
    the fixed codes `not_allowed`, `sign_in_failed` or
    `provider_unavailable` only; no caller-chosen redirect exists. An
    unconfigured provider answers 503 `PROVIDER_NOT_CONFIGURED`.
13. **Sign-in transactions:** the start route stores an `oauth_transactions`
    row (SHA-256 of a random transaction ID as key, SHA-256 of a random
    `state`, a PKCE S256 verifier, a Google nonce, provider, intent, 10
    minute expiry) and sets `__Host-dm_oauth` (the transaction ID;
    `Max-Age=600; Path=/; HttpOnly; Secure; SameSite=Lax`, no `Domain`;
    Lax because the callback is a cross-site top-level navigation). Start
    first deletes expired rows and refuses (redirect with
    `provider_unavailable`, no cookie) while 100 unexpired rows exist. The
    callback consumes the row with `DELETE ... RETURNING` (single use, also
    on failure), requires the same provider, an unexpired row and a `state`
    parameter whose SHA-256 equals the stored one, and always clears the
    cookie.
14. **Google:** authorization code flow, scope `openid email`, PKCE S256,
    nonce, no offline access. The code is exchanged at
    `oauth2.googleapis.com/token`; only the ID token is read (the access
    token is dropped unused). The ID token is verified here: RS256 only
    (`none`, HS256 and every other algorithm refused before any key lookup);
    key by `kid` from `www.googleapis.com/oauth2/v3/certs`, imported with
    `createPublicKey({format: 'jwk'})` (RSA, at least 2048 bits), cached in
    memory for its `Cache-Control` max-age clamped to 1 minute - 6 hours,
    and refetched once on an unknown `kid` (at most every 30 s); `aud`
    exactly the client ID; `iss` `accounts.google.com` or
    `https://accounts.google.com`; `azp`, if present, the client ID; `exp`
    and `iat` with at most 60 s skew; `nonce` equal; `email_verified`
    `true` or `"true"`; email lowercased.
15. **GitHub:** the App's user authorization (web application flow) with
    `state` and **PKCE S256** (supported for GitHub Apps on github.com since
    2025-07-14; GitHub refuses `plain`; GHES 3.20 does not support PKCE). No
    `scope` is sent. The code is exchanged with the client secret (form
    body, never in a URL); a 200 answer with an `error` field is a failure.
    The user token is used in memory for `GET /user` (numeric `id` read
    from the JSON source text, never through a JavaScript number) and
    `GET /user/emails` (primary and verified only; without that permission
    the sign-in still works by ID, without email). It is then **always
    revoked** with `DELETE /applications/{client_id}/token` (Basic auth with
    the client ID and secret), also when a later step fails; only the
    status is logged (expected 204). The refresh token is never read.
16. **Owner gate at sign-in:** decided before any row is written. Google
    qualifies only with a verified email equal to `DEVMIRROR_OWNER_EMAIL`,
    GitHub only with a numeric ID equal to `DEVMIRROR_OWNER_GITHUB_ID`
    (decimal text), and in both cases the matching allowlist row must exist.
    A refused sign-in creates no user, identity or session and redirects
    with `not_allowed`. A qualified one upserts the user and identity in one
    transaction (auto-link per decision 11), then creates the session
    (rotation per decision 6; `createSession` re-checks the gate).
17. **Provider HTTP client:** separate from the GitHub App client: exact
    host allowlist (`github.com`, `api.github.com`, `oauth2.googleapis.com`,
    `www.googleapis.com`), HTTPS on the default port only, no redirects
    followed, 10 s timeout, 64 KiB response cap, one log line per call with
    a fixed label and the status only. There is no test-mode bypass; tests
    inject a fake `fetch`. Errors carry fixed reason codes, never provider
    text. The redactor also removes `GOCSPX-` and `ya29.` shapes and the
    values of `code`, `access_token`, `refresh_token`, `id_token` and
    `client_secret` in JSON or form text; the image scan gained
    `google-client-secret` and `google-access-token` checks.
18. **Configuration:** each provider is all-or-nothing. Client IDs are plain
    settings (`GOOGLE_OAUTH_CLIENT_ID`, `GITHUB_APP_CLIENT_ID`); secrets are
    external files (host: `DEVMIRROR_GOOGLE_OAUTH_CLIENT_SECRET_FILE`,
    `DEVMIRROR_GITHUB_APP_CLIENT_SECRET_FILE`; mounted into the api service
    only by `compose.auth-google.yaml` / `compose.auth-github.yaml`, which
    `scripts/dev-compose.mjs` adds only when both settings of a provider are
    exported, after checking the file is outside the repository, a regular
    file without hard links, and mode 600). The API reads them through
    `GOOGLE_OAUTH_CLIENT_SECRET_FILE` / `GITHUB_APP_CLIENT_SECRET_FILE`.
19. **Sweep:** expired sessions (absolute or idle) and expired sign-in
    transactions are deleted at API startup and then hourly (the timer never
    keeps the process alive; it logs counts only).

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
- Expired sessions that are never presented again are removed by the hourly
  sweep (PR2), together with expired sign-in transactions.
- A user token for GitHub sign-in exists only in memory during one callback
  and is revoked before the callback answers.
- Live proofs with the real providers: owner-run, passed 2026-12-15 (Section
  21, 1c; procedure in the README).
