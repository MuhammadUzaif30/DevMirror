-- Phase 6B (ADR 0008): what the flow analysis found in one result, and what a
-- user changed on the map of a repository. The JSON columns hold names, lines,
-- paths and the short texts that ADR 0008 allows; they name files by path, never
-- by ID, and are only ever read together with their run.

-- Up Migration
CREATE TABLE insights (
  analysis_id uuid PRIMARY KEY REFERENCES analysis_runs (id) ON DELETE CASCADE,
  project jsonb NOT NULL
    CHECK (jsonb_typeof(project) = 'object' AND octet_length(project::text) <= 400000),
  -- What was found before a limit cut the lists.
  totals jsonb NOT NULL
    CHECK (jsonb_typeof(totals) = 'object' AND octet_length(totals::text) <= 1000),
  -- Places that could be reached, but not followed.
  untraced integer NOT NULL CHECK (untraced BETWEEN 0 AND 1000000)
);

CREATE TABLE insight_items (
  analysis_id uuid NOT NULL REFERENCES insights (analysis_id) ON DELETE CASCADE,
  kind text NOT NULL
    CHECK (kind IN ('page', 'shared', 'route', 'model', 'flow', 'form', 'role')),
  position integer NOT NULL CHECK (position BETWEEN 0 AND 4999),
  -- What other items call it: a hash of what it is, for a role the path. Forms have none.
  key text COLLATE "C" CHECK (octet_length(key) BETWEEN 1 AND 1024),
  -- The file it is written in, if that is known.
  file_id uuid,
  outline jsonb NOT NULL
    CHECK (jsonb_typeof(outline) = 'object' AND octet_length(outline::text) <= 400000),
  -- What only the page of one flow needs.
  detail jsonb CHECK (jsonb_typeof(detail) = 'object' AND octet_length(detail::text) <= 400000),
  PRIMARY KEY (analysis_id, kind, position),
  UNIQUE (analysis_id, kind, key),
  CHECK ((kind = 'form') = (key IS NULL)),
  CHECK ((kind IN ('route', 'flow')) = (detail IS NOT NULL)),
  CHECK (kind IN ('page', 'shared') OR file_id IS NOT NULL),
  FOREIGN KEY (analysis_id, file_id) REFERENCES analysis_files (analysis_id, id) ON DELETE CASCADE
);

CREATE INDEX insight_items_file_idx ON insight_items (analysis_id, file_id)
  WHERE file_id IS NOT NULL;

-- Which function uses which, for the change check. "" is the file as a whole.
CREATE TABLE symbol_uses (
  analysis_id uuid NOT NULL REFERENCES insights (analysis_id) ON DELETE CASCADE,
  position integer NOT NULL CHECK (position BETWEEN 0 AND 39999),
  from_file_id uuid NOT NULL,
  from_symbol text NOT NULL CHECK (length(from_symbol) <= 200 AND from_symbol !~ '[[:cntrl:]]'),
  to_file_id uuid NOT NULL,
  to_symbol text NOT NULL CHECK (length(to_symbol) <= 200 AND to_symbol !~ '[[:cntrl:]]'),
  PRIMARY KEY (analysis_id, position),
  FOREIGN KEY (analysis_id, from_file_id)
    REFERENCES analysis_files (analysis_id, id) ON DELETE CASCADE,
  FOREIGN KEY (analysis_id, to_file_id)
    REFERENCES analysis_files (analysis_id, id) ON DELETE CASCADE
);

-- One for each foreign key: without it, deleting a file would read the whole table.
CREATE INDEX symbol_uses_from_idx ON symbol_uses (analysis_id, from_file_id);
CREATE INDEX symbol_uses_to_idx ON symbol_uses (analysis_id, to_file_id);

-- Positions, colors and notes of one user for one repository. Items are found by
-- path and role, so they outlive an analysis; they go with the repository.
ALTER TABLE repositories ADD UNIQUE (owner_user_id, id);
CREATE TABLE personalizations (
  user_id uuid NOT NULL,
  repository_id uuid NOT NULL,
  -- Goes up by one with every save: a save on top of another one is refused.
  version integer NOT NULL CHECK (version >= 1),
  items jsonb NOT NULL
    CHECK (CASE WHEN jsonb_typeof(items) = 'array' THEN jsonb_array_length(items) <= 1000
                ELSE false END),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, repository_id),
  CHECK (octet_length(items::text) <= 1500000),
  -- Only for the user's own repository.
  FOREIGN KEY (user_id, repository_id)
    REFERENCES repositories (owner_user_id, id) ON DELETE CASCADE
);

-- Results are written once, with their run, and deleted by the worker. The
-- worker has no access to personalizations: notes are none of its business.
GRANT SELECT ON insights, insight_items, symbol_uses TO devmirror_api;
GRANT INSERT ON insights TO devmirror_worker;
GRANT SELECT, INSERT, DELETE ON insight_items, symbol_uses TO devmirror_worker;
GRANT SELECT, INSERT ON personalizations TO devmirror_api;
GRANT UPDATE (version, items, updated_at) ON personalizations TO devmirror_api;

-- Down Migration
-- Notes of users are lost here: nothing else holds them.
DROP TABLE personalizations;
ALTER TABLE repositories DROP CONSTRAINT repositories_owner_user_id_id_key;
DROP TABLE symbol_uses;
DROP TABLE insight_items;
DROP TABLE insights;
-- Results without their flows stay readable, but must not be reused as complete
-- ones after the next "up".
UPDATE analysis_runs
SET engine_version = engine_version || '-without-flows-' || id, summary = summary - 'flows'
WHERE engine_version ~ '^scan-([4-9]|[1-9][0-9]+)$';
