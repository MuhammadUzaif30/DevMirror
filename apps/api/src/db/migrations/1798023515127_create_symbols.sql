-- Phase 3 (ADR 0005): the symbols found in each JavaScript and TypeScript
-- file, and what became of each file. Only names, kinds and lines: no source
-- text, comment or value.

-- Up Migration

-- Null: another language, or a result from before symbols were supported.
ALTER TABLE analysis_files ADD COLUMN parse_status text
  CHECK (parse_status IN ('parsed', 'partial', 'skipped', 'timed_out', 'too_complex',
                          'limit_reached', 'not_parsed'));

CREATE TABLE symbols (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_id uuid NOT NULL REFERENCES analysis_files (id) ON DELETE CASCADE,
  -- Order of discovery in the file, from 0.
  position integer NOT NULL CHECK (position BETWEEN 0 AND 1999),
  -- The containing symbol of the same file, for example a method's class.
  parent_position integer CHECK (parent_position BETWEEN 0 AND position - 1),
  kind text NOT NULL
    CHECK (kind IN ('function', 'class', 'method', 'interface', 'type_alias', 'enum',
                    'namespace', 'variable')),
  -- Untrusted text from the repository, but always an identifier.
  name text NOT NULL CHECK (octet_length(name) BETWEEN 1 AND 256),
  qualified_name text NOT NULL CHECK (octet_length(qualified_name) BETWEEN 1 AND 1024),
  -- 1-based and inclusive.
  start_line integer NOT NULL CHECK (start_line >= 1),
  end_line integer NOT NULL CHECK (end_line >= start_line),
  is_exported boolean NOT NULL,
  -- Also the index for the cascade from analysis_files.
  UNIQUE (file_id, position),
  FOREIGN KEY (file_id, parent_position) REFERENCES symbols (file_id, position)
);

-- Deleting a symbol looks for its children; without this index each of up to
-- 150,000 deletes would read the whole table.
CREATE INDEX symbols_parent_idx ON symbols (file_id, parent_position)
  WHERE parent_position IS NOT NULL;
-- The first step of deleting a repository. The existing index on this column
-- holds completed runs only, so it cannot serve the cascade.
CREATE INDEX analysis_runs_repository_idx ON analysis_runs (repository_id);

-- The worker writes symbols once, with their run; nobody changes them.
GRANT SELECT ON symbols TO devmirror_api;
GRANT SELECT, INSERT ON symbols TO devmirror_worker;

-- Down Migration
-- Results without their symbols stay readable, but must not be reused as
-- complete ones after the next "up".
UPDATE analysis_runs
SET engine_version = 'scan-2-without-symbols-' || id, summary = summary - 'parse'
WHERE engine_version = 'scan-2';
DROP INDEX analysis_runs_repository_idx;
DROP TABLE symbols;
ALTER TABLE analysis_files DROP COLUMN parse_status;
