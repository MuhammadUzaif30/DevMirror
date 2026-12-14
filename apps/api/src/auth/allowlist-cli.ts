// Allowlist command (run inside the api container; README "Sign-in allowlist").
// Usage: allowlist <add | remove> <email | github-id> <value>
//        allowlist list
// Under the owner-only gate (ADR 0002) `add` accepts only the configured
// owner's own identifiers (DEVMIRROR_OWNER_EMAIL, DEVMIRROR_OWNER_GITHUB_ID)
// and refuses everything when they are missing or invalid. `remove` is always
// allowed. Exit codes: 0 done, 1 refused or failed, 2 usage.
import { pathToFileURL } from "node:url";
import { createDatabasePool } from "../db/pool.js";
import {
  type AllowlistStore,
  createPostgresAllowlistStore,
  isAllowlistType,
  isOwnerIdentifier,
  isValidAllowlistValue,
} from "./allowlist.js";
import { type OwnerConfig, loadOwnerConfig } from "./config.js";

const USAGE =
  "Usage: npm run allowlist -- <add | remove> <email | github-id> <value>\n       npm run allowlist -- list";

export interface AllowlistCliDependencies {
  owner: OwnerConfig;
  store: () => AllowlistStore;
  out: (line: string) => void;
  err: (line: string) => void;
}

export async function runAllowlistCommand(
  argv: string[],
  { owner, store, out, err }: AllowlistCliDependencies,
): Promise<number> {
  const [command, type, value, ...rest] = argv;

  if (command === "list" && type === undefined) {
    const entries = await store().list();

    if (entries.length === 0) {
      out("The allowlist is empty.");
    }

    for (const entry of entries) {
      const effective =
        owner.ok && isOwnerIdentifier(owner.owner, entry.type, entry.identifier)
          ? "effective"
          : "ignored (not the configured owner)";
      out(`${entry.type} ${entry.identifier} (added by ${entry.addedBy}): ${effective}`);
    }

    return 0;
  }

  if (
    (command !== "add" && command !== "remove") ||
    type === undefined ||
    !isAllowlistType(type) ||
    value === undefined ||
    rest.length > 0
  ) {
    err(USAGE);
    return 2;
  }

  if (!isValidAllowlistValue(type, value)) {
    err(
      type === "email"
        ? "Refused: the email must be a valid address in lowercase."
        : "Refused: the GitHub ID must be a positive whole number (digits only).",
    );
    return 1;
  }

  if (command === "remove") {
    const removed = await store().remove(type, value);
    out(removed ? `Removed ${type} ${value}.` : `Not on the allowlist: ${type} ${value}.`);
    return 0;
  }

  if (!owner.ok) {
    err(
      `Refused: the owner-only gate is not configured. ${owner.problems.join(" ")} Nothing was added.`,
    );
    return 1;
  }

  if (!isOwnerIdentifier(owner.owner, type, value)) {
    err(
      "Refused: until the PostgreSQL least-privilege role is in place, only the configured owner's own identifier may be added (ADR 0002). Nothing was added.",
    );
    return 1;
  }

  const added = await store().add(type, value, "allowlist-cli");
  out(added ? `Added ${type} ${value}.` : `Already on the allowlist: ${type} ${value}.`);
  return 0;
}

async function main(): Promise<number> {
  let pool: ReturnType<typeof createDatabasePool> | undefined;

  try {
    return await runAllowlistCommand(process.argv.slice(2), {
      owner: loadOwnerConfig(),
      store: () => {
        pool ??= createDatabasePool();
        return createPostgresAllowlistStore(pool);
      },
      out: (line) => console.log(line),
      err: (line) => console.error(line),
    });
  } catch (error) {
    console.error(
      `The allowlist command failed (${error instanceof Error ? error.name : "unknown error"}).`,
    );
    return 1;
  } finally {
    await pool?.end();
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
