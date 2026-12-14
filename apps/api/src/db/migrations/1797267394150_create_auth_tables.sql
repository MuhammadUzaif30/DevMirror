-- Phase 1c (ADR 0002): users, sign-in identities, the access allowlist,
-- server-side sessions and short-lived OAuth sign-in transactions.
-- No column holds a provider access, refresh or ID token (Section 6B, D13).
-- Session IDs are stored as SHA-256 hashes; the CSRF value is a per-session
-- random value stored in plaintext in the sessions row (useless without the
-- session cookie).

-- Up Migration
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text CHECK (email IS NULL OR (email = lower(email) AND length(email) <= 254)),
  display_name text NOT NULL CHECK (length(display_name) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE auth_identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('google', 'github')),
  provider_user_id text NOT NULL CHECK (length(provider_user_id) BETWEEN 1 AND 255),
  email text CHECK (email IS NULL OR (email = lower(email) AND length(email) <= 254)),
  email_verified boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- GitHub user IDs are compared as decimal text, never as numbers.
  CHECK (provider <> 'github' OR provider_user_id ~ '^[1-9][0-9]{0,19}$'),
  UNIQUE (provider, provider_user_id)
);

CREATE INDEX auth_identities_user_id_idx ON auth_identities (user_id);

CREATE TABLE access_allowlist (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  identifier_type text NOT NULL CHECK (identifier_type IN ('email', 'github_id')),
  identifier text NOT NULL,
  added_by text NOT NULL CHECK (length(added_by) BETWEEN 1 AND 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (identifier_type = 'email' AND identifier = lower(identifier) AND length(identifier) <= 254
      AND identifier LIKE '%_@_%')
    OR (identifier_type = 'github_id' AND identifier ~ '^[1-9][0-9]{0,19}$')
  ),
  UNIQUE (identifier_type, identifier)
);

CREATE TABLE sessions (
  -- SHA-256 of the 32-byte session ID in the cookie; never the ID itself.
  id_hash bytea PRIMARY KEY CHECK (length(id_hash) = 32),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  csrf_token text NOT NULL CHECK (length(csrf_token) BETWEEN 32 AND 128),
  created_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  CHECK (last_seen_at >= created_at AND expires_at > created_at)
);

CREATE INDEX sessions_user_id_idx ON sessions (user_id);
CREATE INDEX sessions_expires_at_idx ON sessions (expires_at);

-- Used from PR2 (provider sign-in): one row per started sign-in, consumed
-- once by the callback, valid for minutes. The PKCE verifier is not a
-- provider token: it is useless without the matching authorization code.
CREATE TABLE oauth_transactions (
  id_hash bytea PRIMARY KEY CHECK (length(id_hash) = 32),
  state_hash bytea NOT NULL CHECK (length(state_hash) = 32),
  code_verifier text NOT NULL CHECK (length(code_verifier) BETWEEN 43 AND 128),
  nonce text CHECK (nonce IS NULL OR length(nonce) BETWEEN 16 AND 128),
  provider text NOT NULL CHECK (provider IN ('google', 'github')),
  intent text NOT NULL CHECK (intent IN ('sign-in', 'link')),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at > created_at)
);

CREATE INDEX oauth_transactions_expires_at_idx ON oauth_transactions (expires_at);

-- Down Migration
DROP TABLE oauth_transactions;
DROP TABLE sessions;
DROP TABLE access_allowlist;
DROP TABLE auth_identities;
DROP TABLE users;
