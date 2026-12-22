# ADR 0003: PostgreSQL least-privilege roles

- Status: **Accepted** (owner, 2026-12-22). Implemented in PR1 (`db-roles`,
  #36) and PR2 (`db-roles-switch`, #37).
- Date: 2026-12-22
- Required by: `PROJECT_CONTEXT.md` Section 21 (the superuser KNOWN GAP and
  tracked item (a)), ADR 0002 context

## Context

Until this slice the API, the worker and the migrations all connected as
`devmirror`, the bootstrap superuser that the PostgreSQL image creates. One
SQL injection or a compromised worker would have meant every table, every
role and, through `COPY ... PROGRAM`, commands inside the database container.
Phase 2 brings untrusted repository content into the worker, so the gap had
to close first.

## Decision

1. **Three login roles**, each `NOSUPERUSER NOCREATEDB NOCREATEROLE
NOREPLICATION NOBYPASSRLS NOINHERIT` and a member of nothing:
   - `devmirror_migrator` owns every table and sequence in schema `public`
     and may create there. Used only by `migrate` and the allowlist command.
   - `devmirror_api`: `users` and `auth_identities` SELECT, INSERT, UPDATE;
     `sessions` SELECT, INSERT, UPDATE, DELETE; `oauth_transactions` SELECT,
     INSERT, DELETE; `access_allowlist` SELECT.
   - `devmirror_worker`: `worker_probe_results` SELECT, INSERT.
2. **The superuser is bootstrap and admin only**: the `db-roles` service,
   backups and `psql` inside the `postgres` container. Its password file is
   mounted into `postgres` and `db-roles`, nowhere else.
3. **Runtime roles get nothing else**: no `pgmigrations` access, no schema
   CREATE, no TEMP. CONNECT and TEMP are revoked from PUBLIC on the database,
   and also on `postgres` and `template1` (otherwise the roles could connect
   there and create temporary tables); CONNECT is granted per role.
4. **Grants live in the migration that creates the table.** There are no
   default DML grants; default privileges only revoke PUBLIC's rights. A gated
   CI test pins the exact table x role x privilege matrix, sequences,
   functions, types and schemas: an unlisted table or an extra grant fails.
5. **Bootstrap:** the one-shot Compose service `db-roles` runs on every `up`;
   everything that uses the database waits for it to succeed. It is
   idempotent and works in one transaction: create missing roles, restore
   changed attributes, remove memberships, set passwords, apply the revokes,
   and move ownership of existing tables and sequences with an explicit loop
   (`REASSIGN OWNED` would also touch objects it should not).
6. **Passwords** are external files, one per role, with the same preflight
   rules as `postgres_password`; all four must be different files with
   different contents. Each is mounted into `db-roles` and into the one
   service that logs in with it. Node computes the SCRAM-SHA-256 verifier, so
   PostgreSQL never receives a password in a statement. The session first
   switches statement logging off and verifies that it is off, so not even a
   failed statement writes a verifier to the server log.
7. **A grants migration never skips.** If a role is missing it fails
   (SQLSTATE 42704) and is not recorded as applied.
8. **Tests that need more** (temporary databases, removing rows) use a
   separate superuser connection in the `db-roles` container. No runtime role
   is widened for a test.

## Alternatives considered

- **One shared application role:** simpler, but the worker, which will handle
  untrusted repositories, could read sessions and identities.
- **`docker-entrypoint-initdb.d` scripts:** run only on an empty volume, so
  existing databases would never get the roles.
- **Roles in a migration:** the migrator would need CREATEROLE, and
  passwords or verifiers would sit near versioned SQL.
- **Default DML privileges:** a new table would silently become readable.

## Consequences

- Every migration that creates a table carries its own GRANT lines and
  changes the expected matrix in `apps/api/tests/db-privileges-helpers.ts`.
- On a new or upgraded database the API starts before the grants migration
  has run; until `run --rm migrate`, its queries on the auth tables are
  refused (42501). `/ready` checks connectivity only.
- Changing a role's password means replacing its file and recreating
  `db-roles` and the service that uses it. Sessions already open stay open
  until they close.
- The **owner-only gate (ADR 0002, decision 10) stays in force**. Lifting it
  still needs a code change and an amendment to ADR 0002.
- Remaining risk, local development only: the `api` container mounts the
  checkout's source, and `db-roles` runs code from the same checkout as the
  superuser. Someone who controls the dev API container and can write to that
  mount could reach the superuser on the next `up`. The production images
  contain their code and mount no source.
- Production on managed PostgreSQL has no `db-roles` container by itself: the
  same command must run as a one-off step with the managed admin user. That
  user is usually not a true superuser, so this needs a check when the AWS
  database is chosen.
