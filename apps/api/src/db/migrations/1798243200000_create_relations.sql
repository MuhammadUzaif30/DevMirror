-- Phases 4 and 5 (ADR 0006): how the files and symbols of one result belong
-- together, and repositories that are deleted in the background. Only names of
-- packages, paths of routes and lines: no source text.

-- Up Migration

-- Set by the API when the user deletes a repository. From then on nothing shows
-- it, and the worker deletes it step by step.
ALTER TABLE repositories ADD COLUMN delete_requested_at timestamptz;
CREATE INDEX repositories_deleting_idx ON repositories (delete_requested_at)
  WHERE delete_requested_at IS NOT NULL;

ALTER TABLE analysis_files
  -- Null: a file without symbols, or a result from before relations were supported.
  ADD COLUMN reference_status text
    CHECK (reference_status IN ('resolved', 'limit_reached', 'timed_out')),
  -- How many references have no relation, by a fixed reason.
  ADD COLUMN reference_counts jsonb CHECK (jsonb_typeof(reference_counts) = 'object'),
  ADD CHECK ((reference_status IS NULL) = (reference_counts IS NULL)),
  -- What the foreign keys below refer to: a file together with its run.
  ADD UNIQUE (analysis_id, id);

CREATE TABLE external_packages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  analysis_id uuid NOT NULL REFERENCES analysis_runs (id) ON DELETE CASCADE,
  -- Untrusted text from the repository, but always a possible package name, or
  -- "node:" and a module of Node.js.
  name text COLLATE "C" NOT NULL CHECK (name ~ '^(node:)?[A-Za-z0-9@~][A-Za-z0-9._~/-]{0,213}$'),
  UNIQUE (analysis_id, name),
  UNIQUE (analysis_id, id)
);

CREATE TABLE routes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  analysis_id uuid NOT NULL,
  file_id uuid NOT NULL,
  framework text NOT NULL CHECK (framework IN ('express', 'next')),
  method text NOT NULL
    CHECK (method IN ('GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'ALL')),
  -- Untrusted text from the repository: printable, on one line.
  path text NOT NULL CHECK (octet_length(path) <= 256 AND path !~ '[[:cntrl:]]'),
  -- False: mounted at a place that is not known.
  is_complete boolean NOT NULL,
  start_line integer NOT NULL CHECK (start_line >= 1),
  end_line integer NOT NULL CHECK (end_line >= start_line),
  UNIQUE (analysis_id, id),
  FOREIGN KEY (analysis_id, file_id) REFERENCES analysis_files (analysis_id, id) ON DELETE CASCADE
);

CREATE INDEX routes_file_idx ON routes (analysis_id, file_id);

-- The edges. Both ends belong to the run of the edge, whatever the application
-- does: files, packages and routes are referred to together with the run, and a
-- symbol by its position in a file that is.
CREATE TABLE relations (
  analysis_id uuid NOT NULL,
  position integer NOT NULL CHECK (position BETWEEN 0 AND 199999),
  type text NOT NULL
    CHECK (type IN ('IMPORTS', 'RE_EXPORTS', 'CALLS', 'EXTENDS', 'IMPLEMENTS', 'HANDLES')),
  source_file_id uuid NOT NULL,
  -- The symbol in that file, or null: the file itself.
  source_position integer,
  target_file_id uuid,
  target_position integer,
  target_package_id uuid,
  target_route_id uuid,
  -- How the target was found.
  method text NOT NULL
    CHECK (method IN ('relative', 'tsconfig_paths', 'base_url', 'workspace', 'workspace_source',
                      'package', 'builtin', 'local', 'imported', 'reexport', 'member', 'this',
                      'super', 'instance', 'inherited', 'express_route', 'next_file')),
  confidence text NOT NULL CHECK (confidence IN ('detected', 'inferred', 'uncertain')),
  -- Shared by the candidates of one uncertain relation.
  candidate_group integer CHECK (candidate_group >= 0),
  is_type_only boolean NOT NULL,
  -- The first occurrence: in the source file, for HANDLES in the route's file.
  start_line integer NOT NULL CHECK (start_line >= 1),
  end_line integer NOT NULL CHECK (end_line >= start_line),
  occurrences integer NOT NULL CHECK (occurrences >= 1),
  PRIMARY KEY (analysis_id, position),
  CHECK (num_nonnulls(target_file_id, target_package_id, target_route_id) = 1),
  CHECK (target_position IS NULL OR target_file_id IS NOT NULL),
  CHECK ((type = 'HANDLES') = (target_route_id IS NOT NULL)),
  CHECK ((method IN ('package', 'builtin')) = (target_package_id IS NOT NULL)),
  CHECK ((confidence = 'uncertain') = (candidate_group IS NOT NULL)),
  CHECK (type NOT IN ('IMPORTS', 'RE_EXPORTS')
         OR (source_position IS NULL AND target_position IS NULL)),
  CHECK (type NOT IN ('EXTENDS', 'IMPLEMENTS')
         OR (source_position IS NOT NULL AND (target_file_id IS NULL OR target_position IS NOT NULL))),
  FOREIGN KEY (analysis_id, source_file_id)
    REFERENCES analysis_files (analysis_id, id) ON DELETE CASCADE,
  FOREIGN KEY (source_file_id, source_position)
    REFERENCES symbols (file_id, position) ON DELETE CASCADE,
  FOREIGN KEY (analysis_id, target_file_id)
    REFERENCES analysis_files (analysis_id, id) ON DELETE CASCADE,
  FOREIGN KEY (target_file_id, target_position)
    REFERENCES symbols (file_id, position) ON DELETE CASCADE,
  FOREIGN KEY (analysis_id, target_package_id)
    REFERENCES external_packages (analysis_id, id) ON DELETE CASCADE,
  FOREIGN KEY (analysis_id, target_route_id)
    REFERENCES routes (analysis_id, id) ON DELETE CASCADE
);

-- One for each foreign key: without it, deleting a file or a symbol would read
-- the whole table. They also answer "what does it use" and "who uses it".
CREATE INDEX relations_source_file_idx ON relations (analysis_id, source_file_id, type);
CREATE INDEX relations_source_symbol_idx ON relations (source_file_id, source_position, type)
  WHERE source_position IS NOT NULL;
CREATE INDEX relations_target_file_idx ON relations (analysis_id, target_file_id, type)
  WHERE target_file_id IS NOT NULL;
CREATE INDEX relations_target_symbol_idx ON relations (target_file_id, target_position, type)
  WHERE target_position IS NOT NULL;
CREATE INDEX relations_target_package_idx ON relations (analysis_id, target_package_id, type)
  WHERE target_package_id IS NOT NULL;
CREATE INDEX relations_target_route_idx ON relations (analysis_id, target_route_id)
  WHERE target_route_id IS NOT NULL;

-- Written once, with their run. The worker deletes what a deleted repository
-- leaves: relations, packages, files (with their symbols and routes), runs and
-- the repository. The API can only ask for that, and no longer delete anything.
GRANT SELECT ON external_packages, routes, relations TO devmirror_api;
GRANT SELECT, INSERT ON routes TO devmirror_worker;
GRANT SELECT, INSERT, DELETE ON external_packages, relations TO devmirror_worker;
GRANT DELETE ON analysis_files, repositories TO devmirror_worker;
REVOKE DELETE ON repositories FROM devmirror_api;
GRANT UPDATE (delete_requested_at) ON repositories TO devmirror_api;

-- Down Migration
DROP TABLE relations;
DROP TABLE routes;
DROP TABLE external_packages;
-- The user deleted these: without the column they would come back.
DELETE FROM repositories WHERE delete_requested_at IS NOT NULL;
-- Results without their relations stay readable, but must not be reused as
-- complete ones after the next "up".
UPDATE analysis_runs
SET engine_version = 'scan-3-without-relations-' || id, summary = summary - 'relations'
WHERE engine_version = 'scan-3';
REVOKE DELETE ON analysis_files, repositories FROM devmirror_worker;
GRANT DELETE ON repositories TO devmirror_api;
ALTER TABLE analysis_files DROP COLUMN reference_counts, DROP COLUMN reference_status,
  DROP CONSTRAINT analysis_files_analysis_id_id_key;
ALTER TABLE repositories DROP COLUMN delete_requested_at;
