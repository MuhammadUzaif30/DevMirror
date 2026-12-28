-- ADR 0009: every request to the AI, counted before it is sent. A request that
-- was refused or got no answer counts as well, because the provider counts it.
-- No user, no repository and no text: the limit is one number for the whole
-- app, and deleting something must not give requests back.

-- Up Migration
CREATE TABLE ai_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  model text NOT NULL CHECK (model ~ '^[a-z0-9][a-z0-9.-]{1,79}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- Null while it runs, or if the worker ended before the answer came.
  outcome text CHECK (outcome ~ '^[A-Z_]{1,32}$'),
  input_tokens integer CHECK (input_tokens >= 0),
  output_tokens integer CHECK (output_tokens >= 0)
);

CREATE INDEX ai_requests_created_idx ON ai_requests (created_at);

GRANT SELECT, INSERT (model), UPDATE (outcome, input_tokens, output_tokens)
  ON ai_requests TO devmirror_worker;

-- Down Migration
DROP TABLE ai_requests;
