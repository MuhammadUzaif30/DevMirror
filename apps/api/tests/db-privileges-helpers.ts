// Shared by the gated privilege tests: the exact rights that exist in the
// database, and how to connect as each role.
import { Pool, type ClientBase, type ClientConfig } from "pg";
import { loadDatabaseConfig, type DatabaseConfig } from "../src/config/database.js";
import { toClientConfig } from "../src/db/migrate.js";
import type { QueryLimits } from "../src/db/pool.js";
import { createPostgresSocketFactory } from "../src/db/socket.js";
import { DATABASE_ROLES, ROLE_PASSWORD_VARIABLES, type DatabaseRoleKey } from "../src/db/roles.js";

type Matrix = Record<string, Record<"devmirror_api" | "devmirror_worker", string[]>>;

/**
 * THE privilege matrix: every table in schema public x runtime role x right.
 * A migration that creates a table adds its GRANT lines and its row here. A
 * table, sequence, view or grant that is not listed fails the test.
 */
export const EXPECTED_PRIVILEGES: Matrix = {
  access_allowlist: { devmirror_api: ["SELECT"], devmirror_worker: [] },
  // The worker adds a request and what became of it, but cannot take one back (below).
  ai_requests: { devmirror_api: [], devmirror_worker: ["SELECT"] },
  ai_status: { devmirror_api: ["SELECT"], devmirror_worker: ["SELECT"] },
  analysis_files: {
    devmirror_api: ["SELECT"],
    devmirror_worker: ["DELETE", "INSERT", "SELECT"],
  },
  // The API's INSERT and UPDATE are limited to single columns (below).
  analysis_runs: {
    devmirror_api: ["SELECT"],
    devmirror_worker: ["DELETE", "SELECT", "UPDATE"],
  },
  auth_identities: { devmirror_api: ["INSERT", "SELECT", "UPDATE"], devmirror_worker: [] },
  // The worker's INSERT and UPDATE are limited to single columns (below).
  explanation_groups: { devmirror_api: ["SELECT"], devmirror_worker: ["INSERT", "SELECT"] },
  explanations: { devmirror_api: ["SELECT"], devmirror_worker: ["SELECT"] },
  external_packages: {
    devmirror_api: ["SELECT"],
    devmirror_worker: ["DELETE", "INSERT", "SELECT"],
  },
  insight_items: { devmirror_api: ["SELECT"], devmirror_worker: ["DELETE", "INSERT", "SELECT"] },
  insights: { devmirror_api: ["SELECT"], devmirror_worker: ["INSERT", "SELECT"] },
  oauth_transactions: { devmirror_api: ["DELETE", "INSERT", "SELECT"], devmirror_worker: [] },
  // Notes of users: the worker cannot even read them. The API's UPDATE is limited (below).
  personalizations: { devmirror_api: ["INSERT", "SELECT"], devmirror_worker: [] },
  pgmigrations: { devmirror_api: [], devmirror_worker: [] },
  relations: { devmirror_api: ["SELECT"], devmirror_worker: ["DELETE", "INSERT", "SELECT"] },
  // The API may only mark a repository as deleted, or its texts as wanted (below).
  repositories: {
    devmirror_api: ["SELECT"],
    devmirror_worker: ["DELETE", "INSERT", "SELECT", "UPDATE"],
  },
  routes: { devmirror_api: ["SELECT"], devmirror_worker: ["INSERT"] },
  sessions: { devmirror_api: ["DELETE", "INSERT", "SELECT", "UPDATE"], devmirror_worker: [] },
  symbol_uses: { devmirror_api: ["SELECT"], devmirror_worker: ["DELETE", "INSERT", "SELECT"] },
  symbols: { devmirror_api: ["SELECT"], devmirror_worker: ["INSERT", "SELECT"] },
  // "This is wrong": private, like the notes. INSERT and UPDATE are limited (below).
  text_reports: { devmirror_api: ["DELETE", "SELECT"], devmirror_worker: [] },
  usage_records: { devmirror_api: ["INSERT", "SELECT"], devmirror_worker: ["INSERT"] },
  users: { devmirror_api: ["INSERT", "SELECT", "UPDATE"], devmirror_worker: [] },
  worker_probe_results: { devmirror_api: [], devmirror_worker: ["INSERT", "SELECT"] },
};

/** Rights on single columns, as "table.column role privilege"; nothing else may exist. */
export const EXPECTED_COLUMN_PRIVILEGES = [
  "ai_requests.input_tokens devmirror_worker UPDATE",
  "ai_requests.model devmirror_worker INSERT",
  "ai_requests.outcome devmirror_worker UPDATE",
  "ai_requests.output_tokens devmirror_worker UPDATE",
  "ai_status.is_on devmirror_worker INSERT",
  "ai_status.is_on devmirror_worker UPDATE",
  "ai_status.on_since devmirror_worker UPDATE",
  "ai_status.updated_at devmirror_worker UPDATE",
  "ai_status.writing devmirror_worker INSERT",
  "ai_status.writing devmirror_worker UPDATE",
  "analysis_runs.cancel_requested_at devmirror_api UPDATE",
  "analysis_runs.replaces_run_id devmirror_api INSERT",
  "analysis_runs.requested_name devmirror_api INSERT",
  "analysis_runs.user_id devmirror_api INSERT",
  "explanations.about devmirror_worker UPDATE",
  "explanations.analyzed_at devmirror_worker INSERT",
  "explanations.analyzed_at devmirror_worker UPDATE",
  "explanations.cancel_requested_at devmirror_api UPDATE",
  "explanations.cancel_requested_at devmirror_worker UPDATE",
  "explanations.claims devmirror_worker UPDATE",
  "explanations.commit_sha devmirror_worker INSERT",
  "explanations.completed_at devmirror_worker UPDATE",
  "explanations.continues_at devmirror_worker UPDATE",
  "explanations.created_at devmirror_worker UPDATE",
  "explanations.engine_version devmirror_worker INSERT",
  "explanations.error_code devmirror_worker UPDATE",
  "explanations.failures devmirror_worker UPDATE",
  "explanations.groups devmirror_worker UPDATE",
  "explanations.instructions_version devmirror_worker INSERT",
  "explanations.model devmirror_worker INSERT",
  "explanations.replaced_at devmirror_worker UPDATE",
  "explanations.repository_id devmirror_worker INSERT",
  "explanations.requests devmirror_worker UPDATE",
  "explanations.starts devmirror_worker UPDATE",
  "explanations.status devmirror_worker UPDATE",
  "explanations.updated_at devmirror_worker UPDATE",
  "explanations.user_id devmirror_worker INSERT",
  "explanations.waits_for devmirror_worker UPDATE",
  "personalizations.items devmirror_api UPDATE",
  "personalizations.updated_at devmirror_api UPDATE",
  "personalizations.version devmirror_api UPDATE",
  "repositories.delete_requested_at devmirror_api UPDATE",
  "repositories.texts_wanted_at devmirror_api UPDATE",
  "text_reports.commit_sha devmirror_api INSERT",
  "text_reports.fingerprint devmirror_api INSERT",
  "text_reports.instructions_version devmirror_api INSERT",
  "text_reports.model devmirror_api INSERT",
  "text_reports.note devmirror_api UPDATE",
  "text_reports.repository_id devmirror_api INSERT",
  "text_reports.texts devmirror_api INSERT",
  "text_reports.user_id devmirror_api INSERT",
  "usage_records.created_at devmirror_worker SELECT",
  "usage_records.operation_type devmirror_worker SELECT",
  "usage_records.user_id devmirror_worker SELECT",
];
/** The only sequence (pgmigrations.id); no runtime role may use it. */
export const EXPECTED_SEQUENCES = ["pgmigrations_id_seq"];

const MIGRATOR = DATABASE_ROLES.migrator;

/** What the catalogs must contain, in the form readPrivileges returns. */
export function expectedPrivileges(database: string) {
  return {
    relations: [
      ...Object.keys(EXPECTED_PRIVILEGES).map((name) => `r ${name} owner=${MIGRATOR}`),
      ...EXPECTED_SEQUENCES.map((name) => `S ${name} owner=${MIGRATOR}`),
    ].sort(),
    grants: Object.entries(EXPECTED_PRIVILEGES)
      .flatMap(([table, roles]) =>
        Object.entries(roles).flatMap(([role, privileges]) =>
          privileges.map((privilege) => `${table} ${role} ${privilege}`),
        ),
      )
      .sort(),
    effective: Object.entries(EXPECTED_PRIVILEGES)
      .flatMap(([table, roles]) =>
        Object.entries(roles).flatMap(([role, privileges]) =>
          privileges.map((privilege) => `${table} ${role} ${privilege}`),
        ),
      )
      .sort(),
    columnGrants: EXPECTED_COLUMN_PRIVILEGES,
    effectiveColumns: EXPECTED_COLUMN_PRIVILEGES,
    schemas: ["public"],
    types: [],
    functions: [],
    schema: [
      "PUBLIC USAGE",
      "devmirror_api USAGE",
      `${MIGRATOR} CREATE`,
      `${MIGRATOR} USAGE`,
      "devmirror_worker USAGE",
    ].sort(),
    databases: [
      `${database} devmirror_api CONNECT`,
      `${database} ${MIGRATOR} CONNECT`,
      `${database} devmirror_worker CONNECT`,
    ].sort(),
    // Global (all schemas), only for the migrator: PUBLIC lost its built-in
    // rights on functions and types, and nobody was given anything.
    defaults: [`f ${MIGRATOR}: ${MIGRATOR} EXECUTE`, `T ${MIGRATOR}: ${MIGRATOR} USAGE`].sort(),
    roles: ["devmirror_api", MIGRATOR, "devmirror_worker"].sort(),
    memberships: [],
  };
}

/** Every right in the connected database, read from the catalogs. */
export async function readPrivileges(client: ClientBase) {
  const list = async (sql: string) =>
    (await client.query<{ line: string }>(sql)).rows.map((row) => row.line).sort();
  const grantee = (acl: string) =>
    `CASE ${acl}.grantee WHEN 0 THEN 'PUBLIC' ELSE pg_get_userbyid(${acl}.grantee)::text END`;
  const option = (acl: string) =>
    `CASE WHEN ${acl}.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END`;

  return {
    relations: await list(
      `SELECT c.relkind::text || ' ' || c.relname || ' owner=' || pg_get_userbyid(c.relowner) AS line
       FROM pg_class c
       WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')`,
    ),
    grants: await list(
      `SELECT c.relname || ' ' || ${grantee("a")} || ' ' || a.privilege_type || ${option("a")} AS line
       FROM pg_class c, aclexplode(c.relacl) a
       WHERE c.relnamespace = 'public'::regnamespace AND a.grantee <> c.relowner`,
    ),
    // The same through the server's own check, which also sees rights from
    // PUBLIC, ownership and role membership.
    effective: await list(
      `SELECT c.relname || ' ' || r.rolname || ' ' || p.privilege AS line
       FROM pg_class c
       CROSS JOIN pg_roles r
       CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES',
                               'TRIGGER', 'MAINTAIN']) AS p(privilege)
       WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
         AND r.rolname IN ('devmirror_api', 'devmirror_worker')
         AND has_table_privilege(r.oid, c.oid, p.privilege)
       UNION ALL
       SELECT c.relname || ' ' || r.rolname || ' ' || p.privilege
       FROM (SELECT * FROM pg_class WHERE relkind = 'S') c
       CROSS JOIN pg_roles r
       CROSS JOIN unnest(ARRAY['USAGE', 'SELECT', 'UPDATE']) AS p(privilege)
       WHERE c.relnamespace = 'public'::regnamespace
         AND r.rolname IN ('devmirror_api', 'devmirror_worker')
         AND has_sequence_privilege(r.oid, c.oid, p.privilege)`,
    ),
    columnGrants: await list(
      `SELECT t.attrelid::regclass || '.' || t.attname || ' ' || ${grantee("a")} || ' '
              || a.privilege_type || ${option("a")} AS line
       FROM pg_attribute t, aclexplode(t.attacl) a
       WHERE t.attrelid IN (SELECT oid FROM pg_class WHERE relnamespace = 'public'::regnamespace)`,
    ),
    // Through the server's own check: columns a role may use although it has
    // no right on the whole table.
    effectiveColumns: await list(
      `SELECT c.relname || '.' || t.attname || ' ' || r.rolname || ' ' || p.privilege AS line
       FROM pg_class c
       JOIN pg_attribute t ON t.attrelid = c.oid AND t.attnum > 0 AND NOT t.attisdropped
       CROSS JOIN pg_roles r
       CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) AS p(privilege)
       WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
         AND r.rolname IN ('devmirror_api', 'devmirror_worker')
         AND has_column_privilege(r.oid, c.oid, t.attnum, p.privilege)
         AND NOT has_table_privilege(r.oid, c.oid, p.privilege)`,
    ),
    // Rights are read from schema public only, so there may be no other one.
    schemas: await list(
      "SELECT nspname::text AS line FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema'",
    ),
    // Standalone types (enums, domains, ranges, composites), not row types.
    types: await list(
      `SELECT t.typname::text AS line FROM pg_type t LEFT JOIN pg_class c ON c.oid = t.typrelid
       WHERE t.typnamespace = 'public'::regnamespace AND t.typelem = 0
         AND (t.typrelid = 0 OR c.relkind = 'c')`,
    ),
    functions: await list(
      "SELECT proname::text AS line FROM pg_proc WHERE pronamespace = 'public'::regnamespace",
    ),
    schema: await list(
      `SELECT ${grantee("a")} || ' ' || a.privilege_type || ${option("a")} AS line
       FROM pg_namespace n, aclexplode(n.nspacl) a
       WHERE n.nspname = 'public' AND a.grantee <> n.nspowner`,
    ),
    // Every database that accepts connections, so a right in postgres or
    // template1 shows up as well.
    databases: await list(
      `SELECT d.datname || ' ' || ${grantee("a")} || ' ' || a.privilege_type || ${option("a")} AS line
       FROM pg_database d, aclexplode(COALESCE(d.datacl, acldefault('d', d.datdba))) a
       WHERE d.datallowconn AND a.grantee <> d.datdba AND d.datname !~ '^devmirror_migtest_'`,
    ),
    defaults: await list(
      `SELECT d.defaclobjtype::text || ' ' || pg_get_userbyid(d.defaclrole)
              || CASE d.defaclnamespace WHEN 0 THEN '' ELSE ' in ' || d.defaclnamespace::regnamespace END
              || ': ' || ${grantee("a")} || ' ' || a.privilege_type || ${option("a")} AS line
       FROM pg_default_acl d, aclexplode(d.defaclacl) a`,
    ),
    // Roles with exactly the restricted attributes.
    roles: await list(
      `SELECT rolname::text AS line FROM pg_roles
       WHERE rolname LIKE 'devmirror\\_%' AND NOT (rolsuper OR rolcreatedb OR rolcreaterole
         OR rolreplication OR rolbypassrls OR rolinherit)`,
    ),
    memberships: await list(
      `SELECT pg_get_userbyid(member) || ' in ' || pg_get_userbyid(roleid) AS line
       FROM pg_auth_members
       WHERE pg_get_userbyid(member) LIKE 'devmirror%' OR pg_get_userbyid(roleid) LIKE 'devmirror%'`,
    ),
  };
}

/** Connection settings of the bootstrap superuser (tests' admin path). */
export function adminClientConfig(): ClientConfig {
  return toClientConfig(loadDatabaseConfig());
}

/**
 * A superuser pool for what no runtime role may do: test rows in tables the
 * role cannot write, and cleanup. Never used for the code under test.
 */
export function createAdminPool(): Pool {
  return new Pool({ ...loadDatabaseConfig(), max: 2 });
}

/** The same server and database, logged in as one of the roles. */
export function roleDatabaseConfig(key: DatabaseRoleKey): DatabaseConfig {
  const url = new URL(process.env.DATABASE_URL ?? "");
  url.username = DATABASE_ROLES[key];

  return loadDatabaseConfig({
    DATABASE_URL: url.toString(),
    DATABASE_PASSWORD_FILE: process.env[ROLE_PASSWORD_VARIABLES[key]],
  });
}

export function roleClientConfig(key: DatabaseRoleKey): ClientConfig {
  return toClientConfig(roleDatabaseConfig(key));
}

/** A pool built like the API's and the worker's own (src/db/pool.ts), as the given role. */
export function createRolePool(key: DatabaseRoleKey, limits?: QueryLimits): Pool {
  return new Pool({ ...roleDatabaseConfig(key), ...limits, stream: createPostgresSocketFactory() });
}
