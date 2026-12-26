-- Up Migration

-- "Analyze again": a run that is to take the place of an earlier result of the
-- same user. The API names it, the worker replaces it when the new result is
-- published, and then deletes it in the background.
ALTER TABLE analysis_runs
  ADD UNIQUE (user_id, id),
  ADD COLUMN replaces_run_id uuid,
  ADD COLUMN superseded_at timestamptz,
  ADD FOREIGN KEY (user_id, replaces_run_id) REFERENCES analysis_runs (user_id, id)
    ON DELETE SET NULL (replaces_run_id),
  ADD CHECK (superseded_at IS NULL OR (status = 'COMPLETED' AND reused_run_id IS NULL));

CREATE INDEX analysis_runs_replaces_idx ON analysis_runs (user_id, replaces_run_id)
  WHERE replaces_run_id IS NOT NULL;
CREATE INDEX analysis_runs_superseded_idx ON analysis_runs (superseded_at)
  WHERE superseded_at IS NOT NULL;

-- One result for each commit and engine version, apart from replaced ones.
DROP INDEX analysis_runs_one_result_idx;
CREATE UNIQUE INDEX analysis_runs_one_result_idx
  ON analysis_runs (repository_id, commit_sha, engine_version)
  WHERE status = 'COMPLETED' AND reused_run_id IS NULL AND superseded_at IS NULL;

GRANT INSERT (replaces_run_id) ON analysis_runs TO devmirror_api;

-- Down Migration
-- Replaced results would come back as second results of the same commit.
DELETE FROM analysis_runs WHERE superseded_at IS NOT NULL;
-- Runs that still wait would be analyzed as ordinary ones; they end instead.
UPDATE analysis_runs
SET status = 'FAILED', error_code = 'INTERRUPTED', stage = NULL, retry_at = NULL,
    completed_at = now(), updated_at = now()
WHERE replaces_run_id IS NOT NULL AND status IN ('PENDING', 'QUEUED', 'RUNNING');
REVOKE INSERT (replaces_run_id) ON analysis_runs FROM devmirror_api;
DROP INDEX analysis_runs_one_result_idx;
CREATE UNIQUE INDEX analysis_runs_one_result_idx
  ON analysis_runs (repository_id, commit_sha, engine_version)
  WHERE status = 'COMPLETED' AND reused_run_id IS NULL;
ALTER TABLE analysis_runs
  DROP COLUMN superseded_at,
  DROP COLUMN replaces_run_id,
  DROP CONSTRAINT analysis_runs_user_id_id_key;
