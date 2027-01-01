-- ADR 0009: "This is wrong". A text by the AI that one user does not want to see any
-- more, word for word, so that another text about the same thing is shown again. It is
-- private, and it goes with the repository.

-- Up Migration
CREATE TABLE text_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  repository_id uuid NOT NULL,
  -- What the text was made from: the explanation itself may be replaced.
  commit_sha text NOT NULL CHECK (commit_sha ~ '^[0-9a-f]{40}$'),
  instructions_version text NOT NULL CHECK (instructions_version ~ '^[a-z0-9.-]{1,40}$'),
  model text NOT NULL CHECK (model ~ '^[a-z0-9][a-z0-9.-]{1,79}$'),
  texts jsonb NOT NULL
    CHECK (CASE WHEN jsonb_typeof(texts) = 'array' THEN jsonb_array_length(texts) BETWEEN 1 AND 50
                ELSE false END),
  -- SHA-256 of the texts: the same ones are only reported once.
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  note text CHECK (length(note) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, repository_id, fingerprint),
  CHECK (octet_length(texts::text) <= 100000),
  -- Only for the user's own repository.
  FOREIGN KEY (user_id, repository_id)
    REFERENCES repositories (owner_user_id, id) ON DELETE CASCADE
);

-- The worker has no access: what a user says about a text is none of its business.
GRANT SELECT, DELETE,
  INSERT (user_id, repository_id, commit_sha, instructions_version, model, texts, fingerprint),
  UPDATE (note)
  ON text_reports TO devmirror_api;

-- Down Migration
-- Reports of users are lost here: nothing else holds them.
DROP TABLE text_reports;
