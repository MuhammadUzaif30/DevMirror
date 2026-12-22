-- Phase 2 (ADR 0004): repositories, analysis runs, the files each run found
-- and usage records. No column holds repository contents or a token.

-- Up Migration
CREATE TABLE repositories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  github_repo_id bigint NOT NULL CHECK (github_repo_id > 0),
  full_name text NOT NULL CHECK (full_name ~ '^[A-Za-z0-9-]{1,39}/[A-Za-z0-9._-]{1,100}$'),
  -- Public repositories only, until private access is verified per user (Phase 7).
  visibility text NOT NULL CHECK (visibility = 'public'),
  default_branch text NOT NULL CHECK (length(default_branch) BETWEEN 1 AND 255),
  last_commit_sha text NOT NULL CHECK (last_commit_sha ~ '^[0-9a-f]{40}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- One row per user and GitHub repository: nothing is shared between users.
  UNIQUE (owner_user_id, github_repo_id)
);

CREATE TABLE analysis_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- What the user typed. The repository row exists only once GitHub confirmed it.
  requested_name text NOT NULL
    CHECK (requested_name ~ '^[A-Za-z0-9-]{1,39}/[A-Za-z0-9._-]{1,100}$'),
  repository_id uuid REFERENCES repositories (id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'QUEUED', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED')),
  stage text CHECK (stage IN ('FETCHING', 'SCANNING', 'FINALIZING')),
  engine_version text,
  commit_sha text CHECK (commit_sha ~ '^[0-9a-f]{40}$'),
  branch_name text CHECK (length(branch_name) BETWEEN 1 AND 255),
  -- Every claim by a worker gets the next number; only the latest may publish.
  claims integer NOT NULL DEFAULT 0 CHECK (claims >= 0),
  -- Starts that count towards the limit of 3 (not rate-limit waits, not clean shutdowns).
  starts integer NOT NULL DEFAULT 0 CHECK (starts BETWEEN 0 AND 3),
  clean_requeues integer NOT NULL DEFAULT 0 CHECK (clean_requeues BETWEEN 0 AND 10),
  rate_limit_wait_ms integer NOT NULL DEFAULT 0 CHECK (rate_limit_wait_ms BETWEEN 0 AND 600000),
  -- The run waits on purpose until then (or, on a rate-limit failure, when to try again).
  retry_at timestamptz,
  -- The only column the API may change.
  cancel_requested_at timestamptz,
  error_code text CHECK (error_code ~ '^[A-Z_]{1,64}$'),
  -- Set when an earlier run of the same commit and engine already had the result.
  reused_run_id uuid REFERENCES analysis_runs (id) ON DELETE CASCADE,
  summary jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  completed_at timestamptz,
  CHECK (status <> 'COMPLETED' OR (repository_id IS NOT NULL AND commit_sha IS NOT NULL
    AND engine_version IS NOT NULL AND summary IS NOT NULL)),
  CHECK ((status = 'FAILED') = (error_code IS NOT NULL)),
  CHECK ((status IN ('COMPLETED', 'FAILED', 'CANCELLED')) = (completed_at IS NOT NULL))
);

-- One active run per user, whatever happens in the application.
CREATE UNIQUE INDEX analysis_runs_one_active_per_user_idx ON analysis_runs (user_id)
  WHERE status IN ('PENDING', 'QUEUED', 'RUNNING');
-- One stored result per commit and engine version.
CREATE UNIQUE INDEX analysis_runs_one_result_idx
  ON analysis_runs (repository_id, commit_sha, engine_version)
  WHERE status = 'COMPLETED' AND reused_run_id IS NULL;
CREATE INDEX analysis_runs_user_created_idx ON analysis_runs (user_id, created_at DESC, id);
CREATE INDEX analysis_runs_reused_idx ON analysis_runs (reused_run_id);

CREATE TABLE analysis_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  analysis_id uuid NOT NULL REFERENCES analysis_runs (id) ON DELETE CASCADE,
  -- Compared byte by byte: names that differ only by case are different files.
  path text COLLATE "C" NOT NULL CHECK (octet_length(path) BETWEEN 1 AND 1024),
  language text CHECK (language ~ '^[a-z]{1,20}$'),
  content_hash text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  size_bytes integer NOT NULL CHECK (size_bytes >= 0),
  line_count integer NOT NULL CHECK (line_count >= 0),
  is_generated boolean NOT NULL,
  UNIQUE (analysis_id, path)
);

-- The daily quota counts these rows. repository_id and analysis_id are plain
-- values, not foreign keys: a record must outlive what it refers to, or
-- deleting a repository would reset the quota.
CREATE TABLE usage_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  operation_type text NOT NULL CHECK (operation_type IN ('analysis', 'github_request')),
  repository_id uuid,
  analysis_id uuid,
  units_consumed integer NOT NULL CHECK (units_consumed > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX usage_records_user_operation_created_idx
  ON usage_records (user_id, operation_type, created_at);

-- The API submits a run by naming the user and the repository, and may later
-- only ask for its cancellation: status, attempts, commit and results belong
-- to the worker.
GRANT SELECT, INSERT (user_id, requested_name), UPDATE (cancel_requested_at)
  ON analysis_runs TO devmirror_api;
GRANT SELECT, DELETE ON repositories TO devmirror_api;
GRANT SELECT ON analysis_files TO devmirror_api;
GRANT SELECT, INSERT ON usage_records TO devmirror_api;

GRANT SELECT, INSERT, UPDATE ON repositories TO devmirror_worker;
GRANT SELECT, UPDATE, DELETE ON analysis_runs TO devmirror_worker;
GRANT SELECT, INSERT ON analysis_files TO devmirror_worker;
GRANT INSERT ON usage_records TO devmirror_worker;

-- Down Migration
DROP TABLE usage_records;
DROP TABLE analysis_files;
DROP TABLE analysis_runs;
DROP TABLE repositories;
