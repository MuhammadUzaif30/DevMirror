import { Client, DatabaseError, escapeIdentifier, escapeLiteral, type ClientBase } from "pg";
import type { DatabaseConfig } from "../config/database.js";
import { readExternalSecretFile } from "../config/secret-file.js";
import { createScramVerifier, matchesScramVerifier } from "./scram.js";

/**
 * The PostgreSQL least-privilege login roles (one-shot `db-roles` service,
 * run as the bootstrap superuser before anything that uses the database):
 *
 * - migrator: owns the objects in schema public and may create there; used
 *   only by the migration and admin commands.
 * - api, worker: the runtime roles. They own nothing; their table rights come
 *   only from GRANT lines in the migrations (never from default privileges).
 */
export const DATABASE_ROLES = {
  migrator: "devmirror_migrator",
  api: "devmirror_api",
  worker: "devmirror_worker",
} as const;

export type DatabaseRoleKey = keyof typeof DATABASE_ROLES;
export type DatabaseRolePasswords = Record<DatabaseRoleKey, string>;

export const DATABASE_ROLE_KEYS = Object.keys(DATABASE_ROLES) as DatabaseRoleKey[];

export const ROLE_PASSWORD_VARIABLES: Record<DatabaseRoleKey, string> = {
  migrator: "POSTGRES_MIGRATOR_PASSWORD_FILE",
  api: "POSTGRES_API_PASSWORD_FILE",
  worker: "POSTGRES_WORKER_PASSWORD_FILE",
};

const RESTRICTED_ATTRIBUTES =
  "NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT";

// PUBLIC may connect to and create temporary tables in these databases by
// default too, so the runtime roles would get both there.
const MAINTENANCE_DATABASES = ["postgres", "template1"];

/** Any fixed number: serializes role setups (not the migration runner's lock). */
const ROLE_SETUP_LOCK_ID = 7_260_144_201;

/** Printable ASCII without spaces: SASLprep leaves it unchanged (scram.ts). */
const PASSWORD_FORM = /^[\x21-\x7e]{1,1024}$/;

/** An error whose message is safe to print: it never holds a secret. */
export class RoleSetupError extends Error {}

/**
 * Reads the three role passwords, or returns undefined when none of the
 * variables is set: the roles then exist but cannot log in. Setting only some
 * of them is refused, and so is a password shared by two roles or with the
 * superuser. Messages name variables only.
 */
export function loadRolePasswords(
  environment: NodeJS.ProcessEnv,
  superuserPassword: string,
  workspaceRoot?: string,
): DatabaseRolePasswords | undefined {
  const missing = DATABASE_ROLE_KEYS.filter(
    (key) => !environment[ROLE_PASSWORD_VARIABLES[key]]?.trim(),
  ).map((key) => ROLE_PASSWORD_VARIABLES[key]);

  if (missing.length === DATABASE_ROLE_KEYS.length) {
    return undefined;
  }

  if (missing.length > 0) {
    throw new RoleSetupError(
      `The role password files must be configured together (missing: ${missing.join(", ")}).`,
    );
  }

  const read = (key: DatabaseRoleKey) => {
    const variable = ROLE_PASSWORD_VARIABLES[key];
    const password = readExternalSecretFile(variable, environment[variable], workspaceRoot);

    if (!PASSWORD_FORM.test(password)) {
      throw new RoleSetupError(
        `${variable} must hold one password of printable ASCII characters without spaces.`,
      );
    }

    return password;
  };
  const passwords: DatabaseRolePasswords = {
    migrator: read("migrator"),
    api: read("api"),
    worker: read("worker"),
  };

  if (new Set([superuserPassword, ...Object.values(passwords)]).size !== 4) {
    throw new RoleSetupError(
      "The PostgreSQL superuser and the three roles must all have different passwords.",
    );
  }

  return passwords;
}

/**
 * Session settings that keep statement text out of the server log whatever
 * the server's configuration says: normal statement logging, duration-based
 * and sampled logging, the STATEMENT line of a failed statement, and parse
 * tree dumps. track_activities also hides the text from pg_stat_activity and
 * from the "Failed process was running" line after a backend crash.
 */
const QUIET_SESSION: Record<string, string> = {
  log_statement: "none",
  log_min_duration_statement: "-1",
  log_min_duration_sample: "-1",
  log_transaction_sample_rate: "0",
  log_min_error_statement: "panic",
  log_parameter_max_length: "0",
  log_parameter_max_length_on_error: "0",
  debug_print_parse: "off",
  debug_print_rewritten: "off",
  debug_print_plan: "off",
  track_activities: "off",
};

async function silenceStatementLogging(client: ClientBase): Promise<void> {
  for (const [name, value] of Object.entries(QUIET_SESSION)) {
    const result = await client.query<{ value: string }>(
      "SELECT set_config($1, $2, false) AS value",
      [name, value],
    );

    // Fail closed: no verifier is sent unless every setting took effect.
    if (result.rows[0]?.value !== value) {
      throw new RoleSetupError(`The session setting ${name} could not be applied.`);
    }
  }
}

interface RoleRow {
  rolname: string;
  restricted: boolean;
  rolcanlogin: boolean;
  rolpassword: string | null;
}

async function ensureRoles(
  client: ClientBase,
  passwords: DatabaseRolePasswords | undefined,
  log: (line: string) => void,
): Promise<void> {
  const existing = await client.query<RoleRow>(
    `SELECT rolname, rolcanlogin, rolpassword,
            NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication
                 OR rolbypassrls OR rolinherit
                 OR COALESCE(rolvaliduntil <> 'infinity', false)) AS restricted
     FROM pg_authid WHERE rolname = ANY($1::text[])`,
    [Object.values(DATABASE_ROLES)],
  );

  for (const key of DATABASE_ROLE_KEYS) {
    const name = DATABASE_ROLES[key];
    const role = escapeIdentifier(name);
    const row = existing.rows.find((candidate) => candidate.rolname === name);

    if (!row) {
      await client.query(`CREATE ROLE ${role} NOLOGIN ${RESTRICTED_ATTRIBUTES}`);
      log(`created role ${name}`);
    } else if (!row.restricted) {
      await client.query(`ALTER ROLE ${role} ${RESTRICTED_ATTRIBUTES} VALID UNTIL 'infinity'`);
      log(`restored the restricted attributes of ${name}`);
    }

    const password = passwords?.[key];

    if (password === undefined) {
      if (row && (row.rolcanlogin || row.rolpassword !== null)) {
        await client.query(`ALTER ROLE ${role} NOLOGIN PASSWORD NULL`);
        log(`${name} can no longer log in (no password file configured)`);
      }
    } else if (!matchesScramVerifier(password, row?.rolpassword ?? null)) {
      await client.query(
        `ALTER ROLE ${role} LOGIN PASSWORD ${escapeLiteral(createScramVerifier(password))}`,
      );
      log(`set the password of ${name}`);
    } else if (!row?.rolcanlogin) {
      await client.query(`ALTER ROLE ${role} LOGIN`);
      log(`${name} can log in again`);
    }
  }
}

/**
 * No role is a member of another, or has members: NOINHERIT alone would still
 * allow SET ROLE to the other role's rights.
 */
async function removeMemberships(client: ClientBase, log: (line: string) => void): Promise<void> {
  const memberships = await client.query<{ granted: string; member: string; grantor: string }>(
    `SELECT g.rolname AS granted, m.rolname AS member, o.rolname AS grantor
     FROM pg_auth_members a
     JOIN pg_roles g ON g.oid = a.roleid
     JOIN pg_roles m ON m.oid = a.member
     JOIN pg_roles o ON o.oid = a.grantor
     WHERE g.rolname = ANY($1::text[]) OR m.rolname = ANY($1::text[])`,
    [Object.values(DATABASE_ROLES)],
  );

  for (const { granted, member, grantor } of memberships.rows) {
    await client.query(
      `REVOKE ${escapeIdentifier(granted)} FROM ${escapeIdentifier(member)} GRANTED BY ${escapeIdentifier(grantor)} CASCADE`,
    );
    log(`removed ${member} from ${granted}`);
  }
}

/**
 * The part that belongs to one database (the connected one): schema and
 * database rights, the ownership of existing tables and sequences, and the
 * migrator's default privileges, which only take rights away from PUBLIC.
 */
export async function prepareDatabase(
  client: ClientBase,
  log: (line: string) => void = () => undefined,
): Promise<void> {
  const migrator = escapeIdentifier(DATABASE_ROLES.migrator);
  const runtime = [DATABASE_ROLES.api, DATABASE_ROLES.worker].map(escapeIdentifier).join(", ");
  const databases = await client.query<{ datname: string; current: boolean }>(
    `SELECT datname, datname = current_database() AS current FROM pg_database
     WHERE datname = current_database() OR datname = ANY($1::text[]) ORDER BY datname`,
    [MAINTENANCE_DATABASES],
  );

  await client.query("REVOKE CREATE ON SCHEMA public FROM PUBLIC");
  await client.query(`REVOKE CREATE ON SCHEMA public FROM ${runtime}`);
  await client.query(`GRANT USAGE ON SCHEMA public TO ${runtime}`);
  await client.query(`GRANT USAGE, CREATE ON SCHEMA public TO ${migrator}`);

  for (const { datname, current } of databases.rows) {
    const database = escapeIdentifier(datname);
    await client.query(`REVOKE CONNECT, TEMPORARY ON DATABASE ${database} FROM PUBLIC`);

    if (current) {
      await client.query(`REVOKE ALL ON DATABASE ${database} FROM ${migrator}, ${runtime}`);
      await client.query(`GRANT CONNECT ON DATABASE ${database} TO ${migrator}, ${runtime}`);
    }
  }

  // Ownership, one object at a time (REASSIGN OWNED would also move the
  // superuser's database itself). A sequence that belongs to a table column
  // moves with its table and cannot be moved on its own.
  const objects = await client.query<{ relname: string; relkind: string }>(
    `SELECT c.relname, c.relkind FROM pg_class c
     WHERE c.relnamespace = 'public'::regnamespace
       AND c.relkind IN ('r', 'p', 'S')
       AND c.relowner <> $1::regrole
       AND NOT (c.relkind = 'S' AND EXISTS (
         SELECT 1 FROM pg_depend d
         WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid
           AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i')))
     ORDER BY c.relkind = 'S', c.relname`,
    [DATABASE_ROLES.migrator],
  );

  for (const { relname, relkind } of objects.rows) {
    const kind = relkind === "S" ? "SEQUENCE" : "TABLE";
    await client.query(`ALTER ${kind} public.${escapeIdentifier(relname)} OWNER TO ${migrator}`);
    log(`moved ${kind.toLowerCase()} ${relname} to ${DATABASE_ROLES.migrator}`);
  }

  for (const kind of ["TABLES", "SEQUENCES", "FUNCTIONS", "TYPES"]) {
    await client.query(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${migrator} REVOKE ALL ON ${kind} FROM PUBLIC`,
    );
  }
}

export interface BootstrapOptions {
  passwords: DatabaseRolePasswords | undefined;
  log?: (line: string) => void;
}

/**
 * Brings the roles and the connected database to the state above, in one
 * transaction: everything applies or nothing does. Safe to repeat; a second
 * run with the same passwords changes nothing.
 */
export async function bootstrapDatabaseRoles(
  client: ClientBase,
  { passwords, log = () => undefined }: BootstrapOptions,
): Promise<void> {
  const superuser = await client.query<{ rolsuper: boolean }>(
    "SELECT rolsuper FROM pg_roles WHERE rolname = current_user",
  );

  if (superuser.rows[0]?.rolsuper !== true) {
    throw new RoleSetupError("The role setup must connect as the bootstrap superuser.");
  }

  await silenceStatementLogging(client);
  // Reported only after the commit, so no line claims a rolled-back change.
  const changes: string[] = [];
  const record = (line: string) => void changes.push(line);
  await client.query("BEGIN");

  try {
    // Never wait long behind the running application's table locks, and never
    // run twice at the same time (`up` and `run migrate` both start it).
    await client.query("SET LOCAL lock_timeout = '15s'");
    // Nothing in schema public can stand in for a built-in name.
    await client.query("SET LOCAL search_path = pg_catalog");
    await client.query("SELECT pg_advisory_xact_lock($1)", [ROLE_SETUP_LOCK_ID]);
    await ensureRoles(client, passwords, record);
    await removeMemberships(client, record);
    await prepareDatabase(client, record);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  }

  changes.forEach(log);
}

/**
 * Text for a failure that is safe to print. A server error is reduced to its
 * SQLSTATE: its other fields could quote the failed statement.
 */
export function describeRoleSetupFailure(error: unknown): string {
  if (error instanceof DatabaseError) {
    return error.code === "28P01"
      ? "the superuser password was refused (SQLSTATE 28P01): the password file does not match the one stored in the database volume."
      : `PostgreSQL refused a statement (SQLSTATE ${error.code ?? "unknown"}); nothing was changed.`;
  }

  if (error instanceof RoleSetupError) {
    return error.message;
  }

  const code = (error as { code?: unknown } | null)?.code;

  return `PostgreSQL could not be reached, or the connection was lost (${typeof code === "string" && /^[A-Z0-9_]{1,40}$/.test(code) ? code : "connection failed"}).`;
}

const CONNECT_ATTEMPTS = 15;
const CONNECT_RETRY_MS = 1_000;

/**
 * Connects, retrying while the server is still starting: on a new volume the
 * health check can already pass during the image's initialization, when
 * PostgreSQL does not accept network connections yet.
 */
export async function connectForRoleSetup(
  config: DatabaseConfig,
  { attempts = CONNECT_ATTEMPTS, retryMs = CONNECT_RETRY_MS } = {},
): Promise<Client> {
  for (let attempt = 1; ; attempt += 1) {
    const client = new Client({
      host: config.host,
      port: config.port,
      database: config.database,
      user: config.user,
      password: config.password,
      connectionTimeoutMillis: config.connectionTimeoutMillis,
    });
    client.on("error", () => undefined);

    try {
      await client.connect();
      return client;
    } catch (error) {
      await client.end().catch(() => undefined);
      // 57P03: the server is starting up. Any other server answer is final.
      const retry = !(error instanceof DatabaseError) || error.code === "57P03";

      if (!retry || attempt >= attempts) {
        throw error;
      }

      await new Promise((resolve) => setTimeout(resolve, retryMs));
    }
  }
}
