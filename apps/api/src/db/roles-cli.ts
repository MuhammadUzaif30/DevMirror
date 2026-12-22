// One-shot role setup (Compose service db-roles). Connects as the bootstrap
// superuser (DATABASE_URL, DATABASE_PASSWORD_FILE) and creates or repairs the
// least-privilege roles (roles.ts). Prints what it changed, never a password,
// a verifier or a server error text. Exit codes: 0 done, 1 failed.
import { loadDatabaseConfig } from "../config/database.js";
import {
  bootstrapDatabaseRoles,
  connectForRoleSetup,
  describeRoleSetupFailure,
  loadRolePasswords,
} from "./roles.js";

async function main(): Promise<number> {
  let config;
  let passwords;

  try {
    config = loadDatabaseConfig();
    passwords = loadRolePasswords(process.env, config.password);
  } catch (error) {
    // Configuration messages name variables only.
    console.error(
      `Database role setup failed: ${error instanceof Error ? error.message : "invalid configuration."}`,
    );
    return 1;
  }

  let client;

  try {
    client = await connectForRoleSetup(config);
    let changes = 0;
    await bootstrapDatabaseRoles(client, {
      passwords,
      log: (line) => {
        changes += 1;
        console.info(`Database roles: ${line}.`);
      },
    });
    console.info(
      `Database roles: ready (${changes} change(s); role logins ${passwords ? "enabled" : "disabled: no password files configured"}).`,
    );
    return 0;
  } catch (error) {
    console.error(`Database role setup failed: ${describeRoleSetupFailure(error)}`);
    return 1;
  } finally {
    await client?.end().catch(() => undefined);
  }
}

process.exitCode = await main();
