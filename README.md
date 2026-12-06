# DevMirror

DevMirror is a code-intelligence platform for understanding how a GitHub repository is structured and how its parts connect.

## Phase 1a.2: PostgreSQL readiness and migrations

Phase 1a.2a adds a local PostgreSQL 18.7 service, a persistent Docker volume, an API connection pool, and a dependency-aware readiness endpoint. Phase 1a.2b adds database migration infrastructure ([node-pg-migrate](https://github.com/salsita/node-pg-migrate) with plain SQL files), run only as an explicit one-off command. No application tables exist yet; each table arrives with the feature that uses it. The API remains an Express process in the modular monolith; Redis, BullMQ, and the worker are not included yet.

The database image is pinned to the official Debian Bookworm tag `postgres:18.7-bookworm`. PostgreSQL 18 uses `/var/lib/postgresql` as its volume mount, which is important for data to survive container recreation.

## Requirements

- WSL2 Ubuntu with Node.js `24.23.0` and npm `11.21.3`
- Docker Engine and Docker Compose
- OpenSSL for generating a local database password file

The repository stays inside the WSL Linux filesystem at `/home/masab/projects/DevMirror`. Run the following in Ubuntu. If NVM is not loaded automatically in that terminal, source its initialization script first:

```sh
source "$HOME/.nvm/nvm.sh"
nvm use
node --version
npm --version
```

The output should be `v24.23.0` and `11.21.3`.

## Create the local database credential

The password file must be outside the repository because Compose bind-mounts the workspace into the frontend and API development containers. Compose mounts this file only into PostgreSQL and the API. The password contents are never placed in environment variables or copied into the Docker build context.

```sh
mkdir -p "$HOME/.config/devmirror"
chmod 700 "$HOME/.config/devmirror"
if [ ! -f "$HOME/.config/devmirror/postgres_password" ]; then
  ( umask 077; openssl rand -hex 32 > "$HOME/.config/devmirror/postgres_password" )
  chmod 644 "$HOME/.config/devmirror/postgres_password"
fi
export DEVMIRROR_POSTGRES_PASSWORD_FILE="$HOME/.config/devmirror/postgres_password"
```

The parentheses run `umask 077` in a subshell, so the file is created private before `chmod` relaxes it, and your terminal's own umask is not changed. If you used an earlier version of this snippet that ran `umask 077` directly, open a new terminal (or run `umask 022`) so later files are not created owner-only.

Why `644` inside a `700` directory: Compose shares the file with the containers as a bind mount that keeps its host permissions. PostgreSQL (container user `postgres`) and the API (container user `node`) have different user IDs, so both need read access to the file itself. On the host, the `700` directory keeps other users out.

Export `DEVMIRROR_POSTGRES_PASSWORD_FILE` in your shell (for example in `~/.bashrc`). Docker Compose would also read it from `.env`, but the wrapper below checks only exported variables and stops with an explanation if the value is only in `.env`.

### The password is set only when the database is first created

The PostgreSQL image reads `POSTGRES_PASSWORD_FILE` only when it initializes an **empty** data volume. After that, the password is stored inside the database in the `devmirror_postgres_data` volume, and editing or regenerating the password file does **not** change it. If the file and the database disagree, the API cannot log in: `/api/v1/ready` returns 503 and the API container is reported as `unhealthy`. Do not delete or regenerate the password file while you still want to keep the existing database.

To change the password and keep your data, with the stack running, update the role inside PostgreSQL first, then swap in the new file and recreate the API so it reads the new password:

```sh
new_file="$HOME/.config/devmirror/postgres_password.new"
( umask 077; openssl rand -hex 32 > "$new_file" )
chmod 644 "$new_file"
{
  printf "\\\\set new_password '%s'\n" "$(cat "$new_file")"
  printf "ALTER ROLE devmirror PASSWORD :'new_password';\n"
} | node scripts/dev-compose.mjs exec -T postgres psql -U devmirror -d devmirror -v ON_ERROR_STOP=1 --quiet
mv "$new_file" "$HOME/.config/devmirror/postgres_password"
node scripts/dev-compose.mjs up --detach --force-recreate api
```

The new password is sent to `psql` through standard input, so it is not printed or placed in command-line arguments. `psql` inside the PostgreSQL container connects through the local socket, which does not need the old password. Only move the new file into place if the `ALTER ROLE` command succeeded.

The other way to change the password is to reset the database: `node scripts/dev-compose.mjs down --volumes`, then regenerate the file and start again. **`down --volumes` permanently deletes all local database data**, together with the dependency volumes; use it only when you intend to start with an empty database.

### Host-side preflight

Every documented Compose command goes through `node scripts/dev-compose.mjs`, which runs these checks before calling `docker compose`:

- The secret path is absolute, exists, is a regular file, and resolves outside the workspace, including through symlinks in either direction.
- The secret file has no hard links (a hard link could be a second name for it inside the workspace).
- `.gitignore` and `.dockerignore` still ignore `.env` and `postgres_password`, as defense in depth. `.dockerignore` must also contain the nested forms `**/.env`, `**/.env.*` and `**/postgres_password`, because Docker matches plain patterns only at the root of the build context. `.env.example` files stay included.
- The global options `-f`/`--file`, `--env-file` and `--project-directory` are refused, because they could make Compose read a secret path that was not checked. Subcommand options such as `logs -f` still work.
- The variables `COMPOSE_FILE` and `COMPOSE_ENV_FILES` are refused for the same reason, whether they are exported in your shell or set in the project's `.env` file.

The preflight never prints the password. Running plain `docker compose` directly skips these checks; Compose then only requires that the variable is set. Use the wrapper.

## Run with Docker Compose

From the repository root in Ubuntu:

```sh
node scripts/dev-compose.mjs up --build
```

Open [http://localhost:5173](http://localhost:5173). The page continues to call the liveness endpoint through Vite. The API readiness endpoint is available at `http://localhost:4000/api/v1/ready` and through Vite at `http://localhost:5173/api/v1/ready`.

The API container connects to PostgreSQL using the Compose service name `postgres`. PostgreSQL is also published only on `127.0.0.1:5432` so the API can be run directly in WSL for development.

Useful commands:

```sh
node scripts/dev-compose.mjs logs -f
node scripts/dev-compose.mjs ps
node scripts/dev-compose.mjs down
node scripts/dev-compose.mjs build
```

`node scripts/dev-compose.mjs down` preserves the `postgres_data` volume. To intentionally **delete the local database and all its data**, use `node scripts/dev-compose.mjs down --volumes`.

### Refresh dependency volumes after dependency changes

The project uses four named volumes across two categories:

| Volume                           | Contents                                                                              | Safe to remove?                                    |
| -------------------------------- | ------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `devmirror_api_node_modules`     | npm packages for the API container                                                    | Yes. Refilled from the rebuilt image               |
| `devmirror_web_node_modules`     | npm packages for the frontend container                                               | Yes. Refilled from the rebuilt image               |
| `devmirror_web_app_node_modules` | the frontend workspace's nested packages plus Vite's caches (`apps/web/node_modules`) | Yes. Refilled from the rebuilt image               |
| `devmirror_postgres_data`        | **the local PostgreSQL database**                                                     | **No**, unless you intend to delete all local data |

Docker fills a named volume from the image only when the volume is empty, so after `package.json` or `package-lock.json` changes (for example, when this slice added `pg`), an existing dependency volume keeps the old packages even after `up --build`. The API then fails with an error such as `Cannot find package 'pg'`.

Refresh only the three dependency volumes:

```sh
node scripts/dev-compose.mjs down
docker volume rm devmirror_api_node_modules devmirror_web_node_modules devmirror_web_app_node_modules
node scripts/dev-compose.mjs up --build
```

These three volumes contain only installed npm packages and Vite caches, which are recreated from the rebuilt images. Removing them **does not remove PostgreSQL data**: the database lives in the separate `devmirror_postgres_data` volume, which this command leaves alone. (`docker volume rm` reports an error for a volume that does not exist yet; that is harmless.)

This is different from `node scripts/dev-compose.mjs down --volumes`, which removes **every** volume of the project, including `devmirror_postgres_data`, and therefore deletes the local database. Use `down --volumes` only when you intend to reset the database.

The volume names above assume the default Compose project name `devmirror` (the repository folder name). With `--project-name <name>`, the volumes are named `<name>_api_node_modules`, `<name>_web_node_modules`, `<name>_web_app_node_modules`, and `<name>_postgres_data`.

### Restart policy

Every service uses `restart: "on-failure:3"`:

- A container that exits with an error is restarted at most three times, with increasing delays. After that it stays `Exited`, so a crash loop shows up in `ps` and `logs` instead of hiding behind endless restarts. (`unless-stopped` would restart forever, which can mask a loop.)
- A clean exit, `stop`, or `down` is never undone by a restart.
- Docker does not restart a container because its health check fails. An unhealthy API stays running and is reported as `unhealthy` in `ps`.
- In the development image, `tsx watch` usually keeps the API container running after an application crash and waits for a file change, so check the logs if the API is unhealthy.

On `stop`, the API stops accepting connections, gives in-flight requests up to 5 seconds, closes the database pool (up to 3 seconds), and exits by 9 seconds at the latest. Compose's `stop_grace_period` for the API is 10 seconds.

### Troubleshooting: port 5432 is already in use

Compose publishes PostgreSQL on `127.0.0.1:5432`. If PostgreSQL is also installed and running directly in WSL, it already holds that port, and `up` fails with an error such as `address already in use` for port 5432. Check what is listening with:

```sh
ss -ltnp | grep ':5432'
```

If it is a WSL PostgreSQL service you do not need while developing DevMirror, stop it (for example `sudo service postgresql stop`) and run `up` again. Ports 4000 (API) and 5173 (frontend) can conflict in the same way with other local servers.

## Run the applications directly in WSL

Install the locked workspace dependencies once:

```sh
source "$HOME/.nvm/nvm.sh"
nvm use
npm ci
```

Start PostgreSQL with Compose and keep it running:

```sh
node scripts/dev-compose.mjs up -d postgres
```

Then run the API and frontend in two Ubuntu terminals:

```sh
export DATABASE_URL="postgresql://devmirror@127.0.0.1:5432/devmirror"
export DATABASE_PASSWORD_FILE="$HOME/.config/devmirror/postgres_password"
npm run dev:api
```

```sh
npm run dev:web
```

The password is read from the external file at process startup. `DATABASE_URL` contains no password. Inside Compose, the API receives a container-local `DATABASE_URL` that uses `postgres` as the host.

When Vite runs directly in Ubuntu, its default `/api` proxy target is `http://127.0.0.1:4000`. When Vite runs in Compose, Compose sets the target to `http://api:4000`; the name `api` is resolved on the private Compose network.

## Database migrations

Migrations are plain SQL files in `apps/api/src/db/migrations/`. They **never run automatically**: the API does not migrate on start. Run them as a one-off command after PostgreSQL is up.

With Docker Compose (a temporary API container is started and removed; PostgreSQL must be running or will be started):

```sh
node scripts/dev-compose.mjs run --rm api npm run migrate         # apply all pending migrations
node scripts/dev-compose.mjs run --rm api npm run migrate:status  # list applied and pending migrations
node scripts/dev-compose.mjs run --rm api npm run migrate:check   # exit 1 if anything is pending
node scripts/dev-compose.mjs run --rm api npm run migrate:down    # roll back exactly one migration
```

Directly in WSL, export `DATABASE_URL` and `DATABASE_PASSWORD_FILE` as shown above and run `npm run migrate`, `npm run migrate:status`, `npm run migrate:check`, or `npm run migrate:down` from the repository root.

| Command          | Effect                                                                                                         | Exit code                                                                                                               |
| ---------------- | -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `migrate`        | Applies every pending migration in **one transaction**: if any migration fails, none of them is applied.       | 0 on success, 1 on failure                                                                                              |
| `migrate:down`   | Rolls back the most recently applied migration only. There is intentionally no "roll back everything" command. | 0 on success, 1 on failure                                                                                              |
| `migrate:status` | Prints the applied and pending migrations. Informational only.                                                 | 0 whenever the status could be read, even with pending migrations; 1 if the database is unreachable                     |
| `migrate:check`  | Same output as `migrate:status`, for scripts and CI.                                                           | 1 if migrations are pending, the migrations table does not exist yet, or an applied migration's file is missing; else 0 |

**`migrate:down` can delete data.** It runs the migration's `Down Migration` section, which typically drops tables or columns together with their contents. Use it only when you intend to undo that change.

The commands read the same credentials as the API (`DATABASE_URL` without a password plus the external `DATABASE_PASSWORD_FILE`); the password is never placed in a URL, argument, or log line. Applied migrations are recorded in the `public.pgmigrations` table. A second migration run started while one is in progress fails immediately instead of running twice.

### Writing a migration

Create a new, timestamped file:

```sh
npm run migrate:create -- add_example_table
```

Every migration file must contain both sections. A file without a `Down Migration` section cannot be rolled back:

```sql
-- Up Migration
CREATE TABLE example (id uuid PRIMARY KEY);

-- Down Migration
DROP TABLE example;
```

Only `.sql` files whose names start with a number are migrations; files starting with `.` (such as `.gitkeep`) and other file types are ignored. Never edit or rename a migration that has already been applied anywhere; add a new migration instead. Migrations must apply in file-name order: a new file that sorts before an already applied one is rejected.

## API health endpoints

- `/api/v1/health` is liveness: it confirms that the API process can answer requests.
- `/api/v1/ready` is readiness: it executes `SELECT 1` (2-second query timeout, 2.5-second overall deadline) and returns HTTP 503 if PostgreSQL is unavailable or slow. Error details are never returned.

Do not expose the database or secret file to the frontend. Keep the PostgreSQL host port bound to `127.0.0.1`.

## Quality checks

```sh
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
```

CI additionally starts an isolated Compose project to test PostgreSQL connectivity, migrations (apply, status check, and the migration integration tests), readiness failure and recovery, and named-volume persistence, and checks that the API production image contains the compiled migration runner and its SQL directory. The CI cleanup removes only that project's services and volumes.
