# DevMirror

DevMirror is a code-intelligence platform for understanding how a GitHub repository is structured and how its parts connect.

## Phase 1a.2: PostgreSQL, migrations, and Redis

Phase 1a.2a adds a local PostgreSQL 18.7 service, a persistent Docker volume, an API connection pool, and a dependency-aware readiness endpoint. Phase 1a.2b adds database migration infrastructure ([node-pg-migrate](https://github.com/salsita/node-pg-migrate) with plain SQL files), run only as an explicit one-off command. No application tables exist yet; each table arrives with the feature that uses it. The API remains an Express process in the modular monolith.

Phase 1a.2c adds a local Redis 8.2 service with password authentication and AOF persistence. The API connects to Redis and reports it in `/api/v1/ready`; nothing stores data in Redis yet. BullMQ and the worker arrive in a later phase.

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

Redis needs its own, separate password file. Create it the same way (this never touches the PostgreSQL file):

```sh
if [ ! -f "$HOME/.config/devmirror/redis_password" ]; then
  ( umask 077; openssl rand -hex 32 > "$HOME/.config/devmirror/redis_password" )
  chmod 644 "$HOME/.config/devmirror/redis_password"
fi
export DEVMIRROR_REDIS_PASSWORD_FILE="$HOME/.config/devmirror/redis_password"
```

The parentheses run `umask 077` in a subshell, so the file is created private before `chmod` relaxes it, and your terminal's own umask is not changed. If you used an earlier version of this snippet that ran `umask 077` directly, open a new terminal (or run `umask 022`) so later files are not created owner-only.

Why `644` inside a `700` directory: Compose shares the file with the containers as a bind mount that keeps its host permissions. PostgreSQL (container user `postgres`), Redis (container user `redis`), and the API (container user `node`) have different user IDs, so each needs read access to the file itself. On the host, the `700` directory keeps other users out.

Export both `DEVMIRROR_POSTGRES_PASSWORD_FILE` and `DEVMIRROR_REDIS_PASSWORD_FILE` in your shell (for example in `~/.bashrc`). Docker Compose would also read them from `.env`, but the wrapper below checks only exported variables and stops with an explanation if the value is only in `.env`.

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

- Each secret path (`DEVMIRROR_POSTGRES_PASSWORD_FILE` and `DEVMIRROR_REDIS_PASSWORD_FILE`) is absolute, exists, is a regular file, and resolves outside the workspace, including through symlinks in either direction.
- Each secret file has no hard links (a hard link could be a second name for it inside the workspace).
- The PostgreSQL and Redis secrets are two different files: the same path, a symlink to the other file, or a hard link to it is refused. Only file metadata is compared; the contents are never read.
- `.gitignore` and `.dockerignore` still ignore `.env`, `postgres_password` and `redis_password`, as defense in depth. `.dockerignore` must also contain the nested forms `**/.env`, `**/.env.*`, `**/postgres_password` and `**/redis_password`, because Docker matches plain patterns only at the root of the build context. `.env.example` files stay included.
- The global options `-f`/`--file`, `--env-file` and `--project-directory` are refused, because they could make Compose read a secret path that was not checked. Subcommand options such as `logs -f` still work.
- The variables `COMPOSE_FILE` and `COMPOSE_ENV_FILES` are refused for the same reason, whether they are exported in your shell or set in the project's `.env` file.

The preflight never reads or prints the passwords. Running plain `docker compose` directly skips these checks; Compose then only requires that the variable is set. Use the wrapper.

## Run with Docker Compose

From the repository root in Ubuntu:

```sh
node scripts/dev-compose.mjs up --build
```

Open [http://localhost:5173](http://localhost:5173). The page continues to call the liveness endpoint through Vite. The API readiness endpoint is available at `http://localhost:4000/api/v1/ready` and through Vite at `http://localhost:5173/api/v1/ready`.

The API container connects to PostgreSQL using the Compose service name `postgres`. PostgreSQL is also published only on `127.0.0.1:5432` so the API can be run directly in WSL for development. Redis is published only on `127.0.0.1:6379` for the same reason, and always requires its password (see [Redis](#redis)).

Useful commands:

```sh
node scripts/dev-compose.mjs logs -f
node scripts/dev-compose.mjs ps
node scripts/dev-compose.mjs down
node scripts/dev-compose.mjs build
```

`node scripts/dev-compose.mjs down` preserves the `postgres_data` and `redis_data` volumes. To intentionally **delete the local database, all Redis data, and the dependency volumes**, use `node scripts/dev-compose.mjs down --volumes`.

### Refresh dependency volumes after dependency changes

The project uses five named volumes across two categories: three dependency volumes that are safe to remove, and two data volumes that are not:

| Volume                           | Contents                                                                              | Safe to remove?                                    |
| -------------------------------- | ------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `devmirror_api_node_modules`     | npm packages for the API container                                                    | Yes. Refilled from the rebuilt image               |
| `devmirror_web_node_modules`     | npm packages for the frontend container                                               | Yes. Refilled from the rebuilt image               |
| `devmirror_web_app_node_modules` | the frontend workspace's nested packages plus Vite's caches (`apps/web/node_modules`) | Yes. Refilled from the rebuilt image               |
| `devmirror_postgres_data`        | **the local PostgreSQL database**                                                     | **No**, unless you intend to delete all local data |
| `devmirror_redis_data`           | **Redis data (AOF files)**                                                            | **No**, unless you intend to delete all Redis data |

Docker fills a named volume from the image only when the volume is empty, so after `package.json` or `package-lock.json` changes (for example, when this slice added `pg`), an existing dependency volume keeps the old packages even after `up --build`. The API then fails with an error such as `Cannot find package 'pg'`.

Refresh only the three dependency volumes:

```sh
node scripts/dev-compose.mjs down
docker volume rm devmirror_api_node_modules devmirror_web_node_modules devmirror_web_app_node_modules
node scripts/dev-compose.mjs up --build
```

These three volumes contain only installed npm packages and Vite caches, which are recreated from the rebuilt images. Removing them **does not remove PostgreSQL or Redis data**: those live in the separate `devmirror_postgres_data` and `devmirror_redis_data` volumes, which this command leaves alone. (`docker volume rm` reports an error for a volume that does not exist yet; that is harmless.)

This is different from `node scripts/dev-compose.mjs down --volumes`, which removes **every** volume of the project, including `devmirror_postgres_data` and `devmirror_redis_data`, and therefore deletes the local database and all Redis data. Use `down --volumes` only when you intend to reset both.

The volume names above assume the default Compose project name `devmirror` (the repository folder name). With `--project-name <name>`, the volumes are named `<name>_api_node_modules`, `<name>_web_node_modules`, `<name>_web_app_node_modules`, `<name>_postgres_data`, and `<name>_redis_data`.

### Restart policy

Every service uses `restart: "on-failure:3"`:

- A container that exits with an error is restarted at most three times, with increasing delays. After that it stays `Exited`, so a crash loop shows up in `ps` and `logs` instead of hiding behind endless restarts. (`unless-stopped` would restart forever, which can mask a loop.)
- A clean exit, `stop`, or `down` is never undone by a restart.
- Docker does not restart a container because its health check fails. An unhealthy API stays running and is reported as `unhealthy` in `ps`.
- In the development image, `tsx watch` usually keeps the API container running after an application crash and waits for a file change, so check the logs if the API is unhealthy.

On `stop`, the API stops accepting connections, gives in-flight requests up to 5 seconds, then closes the PostgreSQL pool and the Redis client in parallel (up to 3 seconds together). It logs `DevMirror API shutdown complete in <N> ms` (measured with the monotonic clock from the signal) and exits with code 0 as soon as that cleanup has finished, or with code 1 if cleanup fails. A deadline at 9 seconds exits with code 1 if shutdown hangs; Compose's `stop_grace_period` for the API is 10 seconds, after which Docker sends `SIGKILL`.

A stopped PostgreSQL does not delay the API's exit. The API resolves the PostgreSQL host name with Node's cancellable DNS client (using the DNS servers in `/etc/resolv.conf`) instead of the operating system's resolver, which Node cannot cancel and which would keep the process alive after cleanup: while PostgreSQL is stopped, Docker's DNS can take about 8 seconds to answer for its name. Every new connection asks DNS again (a changed container IP address is followed), and a pending lookup is cancelled when its connection times out or the pool closes. Two separate timeouts apply: the connection timeout (2 seconds, `POSTGRES_CONNECT_TIMEOUT_MS`) covers DNS, TCP, TLS and authentication together, and the DNS resolver's own query timeout (3 seconds, `POSTGRES_DNS_TIMEOUT_MS`) is only a backstop. Because the DNS timeout is longer, a stalled lookup is always ended by the 2-second connection timeout, which closes the socket and cancels the query. Each lookup is logged as `PostgreSQL DNS lookup started (connection N).`, and one that is cut off as `PostgreSQL DNS lookup cancelled (connection N): the connection closed before it finished.`; neither line contains the host name or an address. The API does not enable TLS for PostgreSQL yet. If it is enabled later, this lookup does not change certificate checking: `pg` still verifies the certificate against the host name in `DATABASE_URL`, not the resolved IP address (tested in `apps/api/tests/postgres-tls.integration.test.ts`). As for Redis, this lookup does **not** consult `/etc/hosts`: only `localhost` is answered directly, and an IP address or Unix-socket path in `DATABASE_URL` connects without any lookup. A host name in `DATABASE_URL` must be resolvable through DNS, as Compose service names such as `postgres` are.

### Troubleshooting: port 5432 is already in use

Compose publishes PostgreSQL on `127.0.0.1:5432`. If PostgreSQL is also installed and running directly in WSL, it already holds that port, and `up` fails with an error such as `address already in use` for port 5432. Check what is listening with:

```sh
ss -ltnp | grep ':5432'
```

If it is a WSL PostgreSQL service you do not need while developing DevMirror, stop it (for example `sudo service postgresql stop`) and run `up` again. Ports 4000 (API) and 5173 (frontend) can conflict in the same way with other local servers.

### Troubleshooting: port 6379 is already in use

If `up` reports that `127.0.0.1:6379` is already allocated, another Redis is usually running: a Redis server installed directly in WSL, a container from another project, or Redis on Windows reachable through WSL. Find it with:

```sh
ss -ltnp 'sport = :6379'
docker ps --filter publish=6379
```

For a WSL Redis service you do not need while developing DevMirror, run `sudo service redis-server stop` and run `up` again. Do not change DevMirror's port binding to `0.0.0.0`; it must stay on `127.0.0.1`.

## Redis

The `redis` service runs the official image `redis:8.2.12-bookworm` (Redis 8.2, a release line with long-term support). It will hold BullMQ job queues and short-lived coordination data in later phases. In this phase the API only connects to it and checks it for readiness; nothing is stored in it yet.

### Authentication

Redis always requires a password; connections without one, or with a wrong one, are refused (`NOAUTH` / `WRONGPASS`).

- At container start, a small script running as the unprivileged `redis` user (uid 999) reads `/run/secrets/redis_password`, writes only its **SHA-256 hash** into an access-control (ACL) file in a memory-only filesystem (`/run/redis`, 64 KB), and starts Redis with that file.
- The plaintext password is never placed in environment variables, process arguments, logs, `docker inspect` output, the image, or the data volume. The health check runs `redis-cli --askpass`, which reads the password from the secret file on standard input.
- `protected-mode yes` is also set, as defense in depth: if the access rules were ever misconfigured as passwordless, Redis would refuse connections from other hosts.
- Only the `redis` and `api` containers receive the Redis password file; `postgres` and `frontend` do not. The API reads it from `REDIS_PASSWORD_FILE` and never puts it in a URL: `REDIS_URL` (`redis://redis:6379/0`) must not contain a username, password, or query parameters.

To run a command with `redis-cli` without putting the password in its arguments or environment (`--askpass` reads it from standard input, here the secret file):

```sh
node scripts/dev-compose.mjs exec -T redis sh -c 'redis-cli --askpass ping < /run/secrets/redis_password'
```

Because standard input carries the password, this form runs single commands, not an interactive `redis-cli` session.

### Durability and memory

| Setting                      | Value                    | Effect                                                                                                                                                                                                            |
| ---------------------------- | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `appendonly` / `appendfsync` | `yes` / `everysec`       | Every write is appended to the AOF in the `redis_data` volume and flushed to disk once per second. A normal stop loses nothing, but a crash, kill, or power loss can lose **about the last second** of writes.    |
| `save`                       | `""` (RDB snapshots off) | The AOF is the only persistence mechanism, which avoids a second kind of background save.                                                                                                                         |
| `maxmemory`                  | `128mb`                  | The upper limit for Redis data.                                                                                                                                                                                   |
| `maxmemory-policy`           | `noeviction`             | When the limit is reached, **new writes are rejected** with an `OOM command not allowed` error instead of silently deleting existing keys (deleting keys would lose queued jobs). Reads and deletes keep working. |
| Container memory limit       | `256m`                   | Leaves room above `maxmemory` for the AOF rewrite and buffers, so the kernel does not kill Redis.                                                                                                                 |

Redis data survives `down`, `up --force-recreate`, and container crashes (apart from the last second of writes described above). It is deleted only by removing the `devmirror_redis_data` volume.

**`node scripts/dev-compose.mjs down --volumes` deletes all Redis data** together with the PostgreSQL database and the dependency volumes.

`everysec` is a deliberate trade-off: `appendfsync always` would lose nothing but makes every write wait for the disk. Later phases must therefore treat Redis as recoverable: anything that must never be lost (for example the record of an analysis request) belongs in PostgreSQL, and a job lost from Redis must be safe to enqueue again.

When Redis reaches `maxmemory`, writes fail with an `OOM command not allowed` error until keys are deleted or expire; nothing is evicted automatically. Code that writes to Redis (from later phases) must handle this error. `/api/v1/ready` still reports Redis as `ok` in that situation, because Redis is reachable and answers `PING`.

### How the API uses Redis

- The API connects in the background at startup and does not wait for Redis. Under Compose, `api` also waits for the `redis` health check (`depends_on: condition: service_healthy`) before it starts.
- If Redis becomes unavailable, `/api/v1/ready` returns 503 with `"redis":"unavailable"` while `/api/v1/health` keeps returning 200. The API reconnects on its own (first retry after 100 ms, then up to every 2 seconds) and becomes ready again without a restart.
- While Redis is disconnected, Redis commands fail at once instead of waiting; connect and command timeouts are 2 seconds.
- The API resolves the Redis host name with Node's cancellable DNS client (using the DNS servers in `/etc/resolv.conf`) instead of the operating system's resolver, and asks again on every connection attempt. A stopped Redis therefore never delays shutdown, and a changed container IP address is picked up on the next reconnect. This lookup does **not** consult `/etc/hosts`: only `localhost` is answered directly, and an IP address in `REDIS_URL` connects without any lookup. A host name in `REDIS_URL` must be resolvable through DNS, as Compose service names such as `redis` are.
- Connection errors are logged as a short code only (for example `ECONNREFUSED` or `WRONGPASS`), at most once every 30 seconds, followed by `Redis connection restored.`; no address, URL, or password is logged.
- On shutdown the API closes PostgreSQL and Redis in parallel within the same 3-second budget, sending `QUIT` to Redis and disconnecting if it does not answer.

### Changing the Redis password

Unlike PostgreSQL, Redis reads its password file **at every start**, so rotating the password does not require deleting data:

```sh
new_file="$HOME/.config/devmirror/redis_password.new"
( umask 077; openssl rand -hex 32 > "$new_file" )
chmod 644 "$new_file"
mv "$new_file" "$HOME/.config/devmirror/redis_password"
node scripts/dev-compose.mjs up --detach --force-recreate redis
```

Then recreate the API so it reads the new file as well: `node scripts/dev-compose.mjs up --detach --force-recreate api`. Until it is recreated, the API keeps trying the old password, logs `WRONGPASS`, and reports Redis as unavailable. Redis data in the volume is kept. The new password must be a single line without spaces; Redis refuses to start with an empty password file or one that contains whitespace.

### Resetting Redis data

To delete **only** the Redis data and keep the PostgreSQL database:

```sh
node scripts/dev-compose.mjs rm --stop --force redis
docker volume rm devmirror_redis_data
node scripts/dev-compose.mjs up --detach --wait redis
```

This permanently deletes everything stored in Redis (in later phases: queued and in-progress jobs). The API stays running, reports Redis as unavailable while it is gone, and reconnects to the new, empty Redis by itself. Do not use `FLUSHALL` or `FLUSHDB` for this; removing the volume is explicit and leaves no partial state.

## Run the applications directly in WSL

Install the locked workspace dependencies once:

```sh
source "$HOME/.nvm/nvm.sh"
nvm use
npm ci
```

Start PostgreSQL and Redis with Compose and keep them running:

```sh
node scripts/dev-compose.mjs up -d --wait postgres redis
```

Then run the API and frontend in two Ubuntu terminals:

```sh
export DATABASE_URL="postgresql://devmirror@127.0.0.1:5432/devmirror"
export DATABASE_PASSWORD_FILE="$HOME/.config/devmirror/postgres_password"
export REDIS_URL="redis://127.0.0.1:6379/0"
export REDIS_PASSWORD_FILE="$HOME/.config/devmirror/redis_password"
npm run dev:api
```

```sh
npm run dev:web
```

The passwords are read from the external files at process startup. Neither `DATABASE_URL` nor `REDIS_URL` contains a password. Inside Compose, the API receives container-local URLs that use `postgres` and `redis` as the hosts.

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
- `/api/v1/ready` is readiness: it runs `SELECT 1` on PostgreSQL and an authenticated `PING` on Redis in parallel (2-second timeout each, 2.5-second overall deadline). It returns HTTP 200 only if both answer, otherwise HTTP 503 with each dependency's status, for example `{"status":"unavailable","service":"api","dependencies":{"postgres":"ok","redis":"unavailable"}}`. Error details are never returned.
- `/api/v1/health` does not check PostgreSQL or Redis, so an outage of either one never makes the API look dead.

Do not expose the database, Redis, or the secret files to the frontend. Keep the PostgreSQL and Redis host ports bound to `127.0.0.1`.

## Quality checks

```sh
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
```

CI additionally creates throwaway PostgreSQL and Redis password files and starts an isolated Compose project. It tests:

- PostgreSQL connectivity, migrations (apply, status check, and the migration integration tests), readiness failure and recovery, and volume persistence;
- the Redis integration tests (authenticated `PING`, `WRONGPASS` and `NOAUTH` rejection, hashed access rules, and the `noeviction`, AOF, and memory settings), the `127.0.0.1:6379` binding, and that each container receives only the secrets it needs;
- that neither password appears in `docker inspect` output, process command lines or environment variables, or service logs;
- a Redis outage (`/ready` 503, `/health` 200), recovery without restarting the API, and Redis data surviving container recreation;
- graceful API shutdown with Redis available, with Redis stopped, and with PostgreSQL stopped while a PostgreSQL DNS lookup is pending (controlled slow DNS in the temporary API container). Each stop must log its own `received SIGTERM` and `shutdown complete in <N> ms` lines with N below 7 seconds, and `docker wait` must see exit code 0 within 7 seconds; all durations use the monotonic clock.

`bash tests/ci/graceful-stop.test.sh` runs that per-stop verification, taken verbatim from the workflow, against a throwaway container in passing and failing cases. It needs Docker, takes about two minutes, and is run manually; CI does not run it.

It also checks that the API production image contains the compiled migration runner and its SQL directory. The CI cleanup removes only that project's services and volumes.

The Redis integration test runs only when `DEVMIRROR_RUN_REDIS_INTEGRATION=1` is set, inside the Compose `api` container, and writes only keys under its own random prefix, which it deletes afterwards; it never flushes a database.
