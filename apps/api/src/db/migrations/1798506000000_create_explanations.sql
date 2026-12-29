-- ADR 0009: the texts that an AI wrote about one commit of a repository. They
-- are found by what they were made from, so the same commit is never explained
-- twice, and they go with the repository. No column holds source code.

-- Up Migration
CREATE TABLE explanations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  repository_id uuid NOT NULL,
  commit_sha text NOT NULL CHECK (commit_sha ~ '^[0-9a-f]{40}$'),
  engine_version text NOT NULL CHECK (length(engine_version) BETWEEN 1 AND 100),
  -- Which instructions and checks, and which model.
  instructions_version text NOT NULL CHECK (instructions_version ~ '^[a-z0-9.-]{1,40}$'),
  model text NOT NULL CHECK (model ~ '^[a-z0-9][a-z0-9.-]{1,79}$'),
  status text NOT NULL DEFAULT 'WAITING'
    CHECK (status IN ('WAITING', 'RUNNING', 'COMPLETED', 'PARTIAL', 'FAILED')),
  -- Why it waits on purpose, and until when. Without them: for its turn.
  waits_for text CHECK (waits_for IN ('day_limit', 'user_limit', 'retry')),
  continues_at timestamptz,
  -- Every claim by a worker gets the next number; only the latest may write.
  claims integer NOT NULL DEFAULT 0 CHECK (claims >= 0),
  -- Starts that count towards the limit of 3 (not waits for a limit, not clean shutdowns).
  starts integer NOT NULL DEFAULT 0 CHECK (starts BETWEEN 0 AND 3),
  -- How many groups there are, once a worker has made them.
  groups integer CHECK (groups BETWEEN 1 AND 100),
  error_code text CHECK (error_code ~ '^[A-Z_]{1,64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  UNIQUE (repository_id, commit_sha, engine_version, instructions_version, model),
  CHECK ((waits_for IS NULL) = (continues_at IS NULL)),
  CHECK (waits_for IS NULL OR status = 'WAITING'),
  CHECK ((status = 'FAILED') = (error_code IS NOT NULL)),
  CHECK ((status IN ('COMPLETED', 'PARTIAL', 'FAILED')) = (completed_at IS NOT NULL)),
  -- Only for the user's own repository.
  FOREIGN KEY (user_id, repository_id)
    REFERENCES repositories (owner_user_id, id) ON DELETE CASCADE
);

CREATE INDEX explanations_open_idx ON explanations (created_at, id)
  WHERE status IN ('WAITING', 'RUNNING');

-- For the delete of a repository.
CREATE INDEX explanations_owner_idx ON explanations (user_id, repository_id);

-- One answer of the AI after all checks: saved at once, so that nothing is asked twice.
CREATE TABLE explanation_groups (
  explanation_id uuid NOT NULL REFERENCES explanations (id) ON DELETE CASCADE,
  position integer NOT NULL CHECK (position BETWEEN 0 AND 99),
  texts jsonb NOT NULL
    CHECK (jsonb_typeof(texts) = 'object' AND octet_length(texts::text) <= 300000),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (explanation_id, position)
);

-- An explained analysis counts for its user, also after the repository is gone.
ALTER TABLE usage_records DROP CONSTRAINT usage_records_operation_type_check;
ALTER TABLE usage_records ADD CONSTRAINT usage_records_operation_type_check
  CHECK (operation_type IN ('analysis', 'github_request', 'explanation'));

GRANT SELECT ON explanations, explanation_groups TO devmirror_api;
-- What an explanation was made from, and whose it is, never changes.
GRANT SELECT,
  UPDATE (status, waits_for, continues_at, claims, starts, groups, error_code, created_at,
          updated_at, completed_at),
  INSERT (user_id, repository_id, commit_sha, engine_version, instructions_version, model)
  ON explanations TO devmirror_worker;
GRANT SELECT, INSERT ON explanation_groups TO devmirror_worker;
GRANT SELECT (user_id, operation_type, created_at) ON usage_records TO devmirror_worker;

-- Down Migration
REVOKE SELECT (user_id, operation_type, created_at) ON usage_records FROM devmirror_worker;
DELETE FROM usage_records WHERE operation_type = 'explanation';
ALTER TABLE usage_records DROP CONSTRAINT usage_records_operation_type_check;
ALTER TABLE usage_records ADD CONSTRAINT usage_records_operation_type_check
  CHECK (operation_type IN ('analysis', 'github_request'));
DROP TABLE explanation_groups;
DROP TABLE explanations;
