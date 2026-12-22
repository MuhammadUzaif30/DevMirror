-- PostgreSQL least-privilege roles: the runtime roles' rights on the tables
-- that exist so far. The roles are created by the db-roles service, which the
-- migrate service waits for. If one is missing, the first GRANT naming it
-- fails, nothing is applied and nothing is recorded; there is deliberately no
-- "if the role exists" check here, which could skip the grants silently.
--
-- From here on, every migration that creates a table carries its own GRANT
-- lines. apps/api/tests/db-privileges.integration.test.ts pins the exact
-- table x role x privilege matrix; a table or grant not listed there fails.

-- Up Migration
GRANT SELECT, INSERT, UPDATE ON users, auth_identities TO devmirror_api;
GRANT SELECT, INSERT, UPDATE, DELETE ON sessions TO devmirror_api;
GRANT SELECT, INSERT, DELETE ON oauth_transactions TO devmirror_api;
GRANT SELECT ON access_allowlist TO devmirror_api;

GRANT SELECT, INSERT ON worker_probe_results TO devmirror_worker;

-- Down Migration
REVOKE ALL ON worker_probe_results FROM devmirror_worker;

REVOKE ALL ON users, auth_identities, sessions, oauth_transactions, access_allowlist
  FROM devmirror_api;
