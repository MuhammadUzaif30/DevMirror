-- ADR 0009: what the job that explains an analysis needs. The user can stop it, a
-- list can show in one line what a project is about, and the API knows whether AI
-- is on, which only the worker is told.

-- Up Migration
ALTER TABLE explanations
  -- The user does not want the rest. What is saved stays.
  ADD COLUMN cancel_requested_at timestamptz,
  -- Ended because of a newer commit, or other instructions or another model.
  ADD COLUMN replaced_at timestamptz,
  -- When the analysis was finished: the newest one goes first.
  ADD COLUMN analyzed_at timestamptz NOT NULL DEFAULT now(),
  -- Requests to the AI so far. After those of one day, others get their turn.
  ADD COLUMN requests integer NOT NULL DEFAULT 0 CHECK (requests >= 0),
  -- How often each group (by its hash) got no usable answer, also over restarts.
  ADD COLUMN failures jsonb NOT NULL DEFAULT '{}'
    CHECK (jsonb_typeof(failures) = 'object' AND octet_length(failures::text) <= 20000),
  -- What the project is about. A list reads it without the other texts.
  ADD COLUMN about text CHECK (length(about) BETWEEN 1 AND 400);

-- 'refused': the AI refused the questions of two projects, so everybody waits.
ALTER TABLE explanations DROP CONSTRAINT explanations_waits_for_check;
ALTER TABLE explanations ADD CONSTRAINT explanations_waits_for_check
  CHECK (waits_for IN ('day_limit', 'user_limit', 'retry', 'refused'));

-- Which items a group was asked about, as a SHA-256. Groups are made again after a
-- restart, and an analysis can be replaced meanwhile: a number could then mean others.
ALTER TABLE explanation_groups
  ADD COLUMN asked text NOT NULL CHECK (asked ~ '^[0-9a-f]{64}$'),
  ADD UNIQUE (explanation_id, asked);

-- One row, written by the worker when it starts. No row: AI is off.
CREATE TABLE ai_status (
  only_one boolean PRIMARY KEY DEFAULT true CHECK (only_one),
  is_on boolean NOT NULL,
  -- Which instructions and which model.
  writing text CHECK (length(writing) <= 200),
  -- Since when it is on with these. Older analyses wait until somebody opens them.
  on_since timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Somebody opened the project, so its texts are wanted, however old it is.
ALTER TABLE repositories ADD COLUMN texts_wanted_at timestamptz;

GRANT SELECT ON ai_status TO devmirror_api;
GRANT SELECT, INSERT (is_on, writing), UPDATE (is_on, writing, on_since, updated_at)
  ON ai_status TO devmirror_worker;
GRANT UPDATE (texts_wanted_at) ON repositories TO devmirror_api;
GRANT UPDATE (cancel_requested_at) ON explanations TO devmirror_api;
GRANT INSERT (analyzed_at),
  UPDATE (cancel_requested_at, replaced_at, about, analyzed_at, requests, failures)
  ON explanations TO devmirror_worker;
-- The worker reads the facts that it explains.
GRANT SELECT ON insights TO devmirror_worker;

-- Down Migration
REVOKE SELECT ON insights FROM devmirror_worker;
DROP TABLE ai_status;
-- With the column goes its right.
ALTER TABLE repositories DROP COLUMN texts_wanted_at;
ALTER TABLE explanation_groups DROP COLUMN asked;
UPDATE explanations SET waits_for = 'retry' WHERE waits_for = 'refused';
ALTER TABLE explanations DROP CONSTRAINT explanations_waits_for_check;
ALTER TABLE explanations ADD CONSTRAINT explanations_waits_for_check
  CHECK (waits_for IN ('day_limit', 'user_limit', 'retry'));
ALTER TABLE explanations
  DROP COLUMN about, DROP COLUMN failures, DROP COLUMN requests, DROP COLUMN analyzed_at,
  DROP COLUMN replaced_at, DROP COLUMN cancel_requested_at;
