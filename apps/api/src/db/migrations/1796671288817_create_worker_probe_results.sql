-- TEMPORARY SCAFFOLDING (Phase 1a, Docker acceptance criterion 5): the probe
-- job (apps/api/src/jobs/probe.ts) records one row per probe here to prove
-- that the worker consumes a BullMQ job and persists its result. Remove this
-- table (with a new down-only migration), probe.ts and the probe command once
-- real analysis tables exist (tracked in PROJECT_CONTEXT.md 1a.3c).

-- Up Migration
CREATE TABLE worker_probe_results (
  probe_id text PRIMARY KEY CHECK (probe_id ~ '^[a-z0-9-]{1,64}$'),
  job_id text NOT NULL,
  attempts_made integer NOT NULL CHECK (attempts_made >= 1),
  processed_at timestamptz NOT NULL DEFAULT now()
);

-- Down Migration
DROP TABLE worker_probe_results;
