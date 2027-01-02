# DevMirror

DevMirror helps you understand a project that you don't know: what each part is for, how a request travels, and what depends on what.

What is built:

- A [homepage](#homepage) with a real project to try, and a [login page](#sign-in-web-page-phase-1c-pr3) with Google and GitHub.
- For public projects with React, Express and Mongoose: a map, every request step by step, who needs a login, and what could break ([Flows of a MERN project](#flows-of-a-mern-project-phase-6b)). For all other JavaScript and TypeScript: [the folder map](#the-folder-map).
- **Quiz me**: three to five questions about the project.
- [Texts by an AI](#ai-texts-optional), **off unless you turn them on**. Everything else works without them.

Only the owner can sign in so far. Private repositories, questions to an AI and generated documentation are not built.

## Phase 1a.2: PostgreSQL, migrations, and Redis

Phase 1a.2a adds a local PostgreSQL 18.7 service, a persistent Docker volume, an API connection pool, and a dependency-aware readiness endpoint. Phase 1a.2b adds database migration infrastructure ([node-pg-migrate](https://github.com/salsita/node-pg-migrate) with plain SQL files), run only as an explicit one-off command. Each table arrives with the feature that uses it. The API remains an Express process in the modular monolith.

Phase 1a.2c adds a local Redis 8.2 service with password authentication and AOF persistence. The API connects to Redis and reports it in `/api/v1/ready`. Phase 1a.3 adds least-privilege Redis users and the BullMQ background worker (see [Background worker](#background-worker)).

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

The password file must be outside the repository because Compose bind-mounts source folders of the checkout into the development containers and builds images from it. This is the password of the bootstrap superuser `devmirror`; Compose mounts it only into PostgreSQL and the one-shot `db-roles` service. The API, the worker and the migrations log in as their own roles, each with its own file (next block). The password contents are never placed in environment variables or copied into the Docker build context.

```sh
mkdir -p "$HOME/.config/devmirror"
chmod 700 "$HOME/.config/devmirror"
if [ ! -f "$HOME/.config/devmirror/postgres_password" ]; then
  ( umask 077; openssl rand -hex 32 > "$HOME/.config/devmirror/postgres_password" )
  chmod 644 "$HOME/.config/devmirror/postgres_password"
fi
export DEVMIRROR_POSTGRES_PASSWORD_FILE="$HOME/.config/devmirror/postgres_password"
```

Each [PostgreSQL role](#postgresql-roles) has its own password file, created the same way. All three are required. If you set DevMirror up before they existed, follow [Switch an existing setup to the PostgreSQL roles](#switch-an-existing-setup-to-the-postgresql-roles).

```sh
for name in postgres_migrator_password postgres_api_password postgres_worker_password; do
  if [ ! -f "$HOME/.config/devmirror/$name" ]; then
    ( umask 077; openssl rand -hex 32 > "$HOME/.config/devmirror/$name" )
    chmod 644 "$HOME/.config/devmirror/$name"
  fi
done
export DEVMIRROR_POSTGRES_MIGRATOR_PASSWORD_FILE="$HOME/.config/devmirror/postgres_migrator_password"
export DEVMIRROR_POSTGRES_API_PASSWORD_FILE="$HOME/.config/devmirror/postgres_api_password"
export DEVMIRROR_POSTGRES_WORKER_PASSWORD_FILE="$HOME/.config/devmirror/postgres_worker_password"
```

Redis has one password file per access-control user (see [Redis access-control users](#redis-access-control-users)): `redis_api_password` for the API, `redis_ops_password` for the health check and operator commands, and `redis_worker_password` for the BullMQ worker. Create all three the same way (this never touches the PostgreSQL file). If you set DevMirror up before these files existed, follow [Migrate from the single Redis password](#migrate-from-the-single-redis-password) or, if you have already migrated, [Add the Redis worker password](#add-the-redis-worker-password) instead.

Ubuntu (WSL):

```sh
for name in redis_api_password redis_ops_password redis_worker_password; do
  if [ ! -f "$HOME/.config/devmirror/$name" ]; then
    ( umask 077; openssl rand -hex 32 > "$HOME/.config/devmirror/$name" )
    chmod 644 "$HOME/.config/devmirror/$name"
  fi
done
export DEVMIRROR_REDIS_API_PASSWORD_FILE="$HOME/.config/devmirror/redis_api_password"
export DEVMIRROR_REDIS_OPS_PASSWORD_FILE="$HOME/.config/devmirror/redis_ops_password"
export DEVMIRROR_REDIS_WORKER_PASSWORD_FILE="$HOME/.config/devmirror/redis_worker_password"
```

The parentheses run `umask 077` in a subshell, so the file is created private before `chmod` relaxes it, and your terminal's own umask is not changed. If you used an earlier version of this snippet that ran `umask 077` directly, open a new terminal (or run `umask 022`) so later files are not created owner-only.

Why `644` inside a `700` directory: Compose shares the file with the containers as a bind mount that keeps its host permissions. PostgreSQL (container user `postgres`), Redis (container user `redis`), and the API (container user `node`) have different user IDs, so each needs read access to the file itself. On the host, the `700` directory keeps other users out.

Export `DEVMIRROR_POSTGRES_PASSWORD_FILE`, `DEVMIRROR_POSTGRES_MIGRATOR_PASSWORD_FILE`, `DEVMIRROR_POSTGRES_API_PASSWORD_FILE`, `DEVMIRROR_POSTGRES_WORKER_PASSWORD_FILE`, `DEVMIRROR_REDIS_API_PASSWORD_FILE`, `DEVMIRROR_REDIS_OPS_PASSWORD_FILE` and `DEVMIRROR_REDIS_WORKER_PASSWORD_FILE` in your shell (for example in `~/.bashrc`). Docker Compose would also read them from `.env`, but the wrapper below checks only exported variables and stops with an explanation if the value is only in `.env`.

### The superuser password is set only when the database is first created

The PostgreSQL image reads `POSTGRES_PASSWORD_FILE` only when it initializes an **empty** data volume. After that, the password is stored inside the database in the `devmirror_postgres_data` volume, and editing or regenerating the password file does **not** change it. If the file and the database disagree, the `db-roles` service cannot log in: it exits with `the superuser password was refused (SQLSTATE 28P01)` and nothing that needs the database starts. Do not delete or regenerate the password file while you still want to keep the existing database.

To change the password and keep your data, with the stack running, update the role inside PostgreSQL first, then swap in the new file and run the role setup again, which logs in with it:

```sh
new_file="$HOME/.config/devmirror/postgres_password.new"
( umask 077; openssl rand -hex 32 > "$new_file" )
chmod 644 "$new_file"
{
  printf "\\\\set new_password '%s'\n" "$(cat "$new_file")"
  printf "ALTER ROLE devmirror PASSWORD :'new_password';\n"
} | node scripts/dev-compose.mjs exec -T postgres psql -U devmirror -d devmirror -v ON_ERROR_STOP=1 --quiet
mv "$new_file" "$HOME/.config/devmirror/postgres_password"
node scripts/dev-compose.mjs run --rm db-roles
```

The new password is sent to `psql` through standard input, so it is not printed or placed in command-line arguments. `psql` inside the PostgreSQL container connects through the local socket, which does not need the old password. Only move the new file into place if the `ALTER ROLE` command succeeded.

The other way to change the password is to reset the database: `node scripts/dev-compose.mjs down --volumes`, then regenerate the file and start again. **`down --volumes` permanently deletes all local database data**, together with the dependency volumes; use it only when you intend to start with an empty database.

### Host-side preflight

Every documented Compose command goes through `node scripts/dev-compose.mjs`, which runs these checks before calling `docker compose`:

- Each secret path (`DEVMIRROR_POSTGRES_PASSWORD_FILE`, `DEVMIRROR_POSTGRES_MIGRATOR_PASSWORD_FILE`, `DEVMIRROR_POSTGRES_API_PASSWORD_FILE`, `DEVMIRROR_POSTGRES_WORKER_PASSWORD_FILE`, `DEVMIRROR_REDIS_API_PASSWORD_FILE`, `DEVMIRROR_REDIS_OPS_PASSWORD_FILE` and `DEVMIRROR_REDIS_WORKER_PASSWORD_FILE`) is absolute, exists, is a regular file, and resolves outside the workspace, including through symlinks in either direction.
- Each secret file has no hard links (a hard link could be a second name for it inside the workspace).
- All seven secrets are different files: the same path, a symlink to another secret, or a hard link to it is refused for every pair (21 pairs). Only file metadata is compared; the contents are never read.
- The retired variable `DEVMIRROR_REDIS_PASSWORD_FILE` must not be set, neither exported (even empty) nor in `.env`. The wrapper stops with migration instructions if it is.
- `.gitignore` and `.dockerignore` still ignore `.env`, `postgres_password`, `postgres_migrator_password`, `postgres_api_password`, `postgres_worker_password`, `redis_password` (the retired name), `redis_api_password`, `redis_ops_password` and `redis_worker_password`, as defense in depth. `.dockerignore` must also contain the nested `**/` form of each, plus `**/.env.*`, because Docker matches plain patterns only at the root of the build context. `.env.example` files stay included.
- The global options `-f`/`--file`, `--env-file` and `--project-directory` are refused, because they could make Compose read a secret path that was not checked. Subcommand options such as `logs -f` still work.
- The variables `COMPOSE_FILE` and `COMPOSE_ENV_FILES` are refused for the same reason, whether they are exported in your shell or set in the project's `.env` file.

The preflight never reads or prints the passwords. Running plain `docker compose` directly skips these checks; Compose then only requires that the variable is set. Use the wrapper.

## Run with Docker Compose

From the repository root in Ubuntu:

```sh
node scripts/dev-compose.mjs up --build
```

This starts `postgres`, `redis`, the one-shot role setup `db-roles` (it exits when done), `api`, `worker` (see [Background worker](#background-worker)) and `frontend`. Open [http://localhost:5173](http://localhost:5173). The page first asks `GET /api/v1/auth/me` through Vite: without a session it shows the homepage with its example project, and at `/sign-in` the sign-in page; without the owner settings, that says "Sign-in is not configured" (see [Sign-in sessions and the owner-only gate](#sign-in-sessions-and-the-owner-only-gate-phase-1c)). Once signed in, the page calls the liveness endpoint through Vite. The API readiness endpoint is available at `http://localhost:4000/api/v1/ready` and through Vite at `http://localhost:5173/api/v1/ready`.

The API container connects to PostgreSQL using the Compose service name `postgres`. PostgreSQL is also published only on `127.0.0.1:5432` so the API can be run directly in WSL for development. Redis is published only on `127.0.0.1:6379` for the same reason, and always requires its password (see [Redis](#redis)).

Useful commands:

```sh
node scripts/dev-compose.mjs logs -f
node scripts/dev-compose.mjs ps
node scripts/dev-compose.mjs down
node scripts/dev-compose.mjs build
```

**Stop the stack before switching Git branches in this checkout** (`node scripts/dev-compose.mjs down`, which keeps all data). The `api` and `worker` containers run your source tree with `tsx watch`, so a branch switch hot-reloads the running API and worker with the other branch's code: half-switched files, or code that expects different settings, can leave them failing (for example `WRONGPASS` from Redis) until they are recreated.

`node scripts/dev-compose.mjs down` preserves the `postgres_data` and `redis_data` volumes. To intentionally **delete the local database and all Redis data**, use `node scripts/dev-compose.mjs down --volumes`.

### Source mounts, dependencies and volumes

The development containers see only source folders of your checkout, **read-only**: `api`, `worker` and `scanner` get `apps/` and `packages/`; `frontend` gets `apps/web/src/` and `packages/`. No container can change the checkout, and none sees `.git` or the `.env` in the repository root. Keep `.env` files out of `apps/` and `packages/`: everything in those folders is visible to the containers that mount them. Everything else (`node_modules`, `package.json`, `tsconfig.base.json`, `vitest.config.ts`, `apps/web/index.html`, `apps/web/vite.config.ts`) comes from the image.

- An edit to mounted source reloads `api`, `worker` and `frontend` by itself. The `scanner` does not watch: after an edit to `apps/api/src/scanner/`, run `node scripts/dev-compose.mjs restart scanner`.
- After a dependency change, or an edit to a file that comes from the image, rebuild: `node scripts/dev-compose.mjs up --build`.

| Volume                     | Contents                                                                 | Safe to remove?                                    |
| -------------------------- | ------------------------------------------------------------------------ | -------------------------------------------------- |
| `devmirror_postgres_data`  | **the local PostgreSQL database**                                        | **No**, unless you intend to delete all local data |
| `devmirror_redis_data`     | **Redis data (AOF files)**                                               | **No**, unless you intend to delete all Redis data |
| `devmirror_scanner_socket` | the Unix socket between `worker` and `scanner`, in memory (tmpfs), 64 KB | Yes, while the stack is down                       |
| `devmirror_source_socket`  | the Unix socket between `api` and `worker`, in memory (tmpfs), 64 KB     | Yes, while the stack is down                       |

`node scripts/dev-compose.mjs down --volumes` removes **every** volume of the project and therefore deletes the local database and all Redis data.

Older checkouts also had `devmirror_api_node_modules`, `devmirror_web_node_modules` and `devmirror_web_app_node_modules`. Nothing uses them any more; with the stack down you can remove them with `docker volume rm devmirror_api_node_modules devmirror_web_node_modules devmirror_web_app_node_modules`.

The volume names assume the default Compose project name `devmirror` (the repository folder name). With `--project-name <name>` they start with `<name>_`.

### The scanner container

`scanner` parses downloaded repository archives, which are untrusted. It has no network, no secrets, no database and no Redis access. The `worker` streams each archive to it through a Unix socket and gets back file facts (path, language, hash, size, line count) and the names, kinds and lines of symbols, never contents. Nothing is written to disk, and each scan runs in a fresh child process that is killed at its deadline. The limits can be lowered, not raised, with the `DEVMIRROR_SCAN_*` settings in `.env.example`. ADR 0004 explains the design.

JavaScript and TypeScript files are also parsed there, to find their symbols (functions, classes and so on, with their lines). Parsing runs in one more process, which is killed if a file takes longer than 2 seconds or needs too much memory; that file is marked and the next one gets a new process. The code of a repository is never executed. ADR 0005 lists the limits and what counts as a symbol.

At the end of a scan, the same process works out which file or symbol each import, call and route leads to, from the files and the `package.json` and `tsconfig.json` files of the repository only. The worker checks these relations again and stores them. ADR 0006 explains the rules.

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

Redis always requires a user name and password; connections without them, or with a wrong password, are refused (`NOAUTH` / `WRONGPASS`). The built-in `default` user is switched off, so even a valid password sent without a user name is refused.

- At container start, a small script running as the unprivileged `redis` user (uid 999) reads `/run/secrets/redis_api_password`, `/run/secrets/redis_ops_password` and `/run/secrets/redis_worker_password`, writes only their **SHA-256 hashes** into an access-control (ACL) file in a memory-only filesystem (`/run/redis`, 64 KB, file mode `600`), and starts Redis with that file. It refuses to start if a password is empty, contains whitespace, or is the same for any two users.
- The plaintext passwords are never placed in environment variables, process arguments, logs, `docker inspect` output, the image, or the data volume. The health check runs `redis-cli --user ops --askpass`, which reads the ops password from its secret file on standard input.
- `protected-mode yes` is also set, as defense in depth: if the access rules were ever misconfigured as passwordless, Redis would refuse connections from other hosts.
- The `redis` container receives all three Redis password files; `api` receives only `redis_api_password`; `postgres` and `frontend` receive none. `redis_worker_password` is mounted only into `redis` and `worker`; `worker` receives only `postgres_worker_password` and `redis_worker_password`. The API authenticates as `REDIS_USERNAME` (`api`) with the password from `REDIS_PASSWORD_FILE`, and never puts credentials in a URL: `REDIS_URL` (`redis://redis:6379/0`) must not contain a username, password, or query parameters. The API refuses `REDIS_USERNAME=default`.

### Redis access-control users

Each process uses its own least-privilege user; no user has `+@all`. These are the exact rules in the ACL file (`<hash>` is the SHA-256 hash of that user's password):

```text
user default off resetpass resetkeys resetchannels -@all
user api on #<hash> resetkeys resetchannels -@all +ping +info +client|setinfo
user ops on #<hash> resetkeys resetchannels ~devmirror:ci:* -@all +ping +config|get +client|list +get +set +del
user worker on #<hash> resetkeys resetchannels ~devmirror:bull:* -@all +ping +info +client|setname +client|setinfo +evalsha +eval +bzpopmin +exists +zscore +xadd +hset +zrem +hget +zadd +del +set +lrem +llen +lrange +get +hmget +incr +zrange +srem +sadd +pttl +pexpire +hincrby +hdel +zrangebyscore +zcard +zrangebylex +scard +pexpireat +hmset +hgetall +zremrangebyscore +zcount +ltrim +lpush +lpos +xtrim +lindex +zrevrange +xrange +xlen +unlink +smembers +rpoplpush +rpop +hexists +zrevrangebyscore +type +time +sismember +rpush +hlen +zremrangebyrank +zpopmin +zlexcount +xread +xdel +rename +persist +lset +lpop +incrby
```

| User      | Used by                                                                      | Keys               | Commands                                                                                                                                                                                                                             |
| --------- | ---------------------------------------------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `default` | nobody                                                                       | none               | none: the user is off, so connecting without a user name fails                                                                                                                                                                       |
| `api`     | the API (`REDIS_USERNAME=api`)                                               | none               | `PING` (readiness), `INFO` (the client's ready check), `CLIENT SETINFO` (the client library reports its name)                                                                                                                        |
| `ops`     | the health check, CI, operator commands                                      | `devmirror:ci:*`   | `PING`, `CONFIG GET`, `CLIENT LIST`, and `GET`/`SET`/`DEL` on its own keys. No `ACL`, `INFO`, `KEYS`, `SCAN`, `FLUSH*` or `CONFIG SET`                                                                                               |
| `worker`  | the BullMQ worker (`worker` service, probe command, worker integration test) | `devmirror:bull:*` | `PING`, `INFO` and `CLIENT SETNAME`/`SETINFO` (BullMQ's connection checks), `EVAL`/`EVALSHA` (BullMQ's Lua scripts), `BZPOPMIN`, and the 60 data commands those scripts run. No `KEYS`, `SCAN`, `CONFIG`, `ACL`, `FLUSH*` or pub/sub |

The connection commands (`HELLO`, `AUTH`, `QUIT`) are always allowed by Redis and need no rule. The rules were derived from the commands the API and BullMQ actually send, observed live on an isolated Redis. Inside Lua scripts Redis checks each command against the same user, so the worker's script commands are listed one by one. Any change to these rules needs the owner's approval. CI checks the ACL file against exactly these lines (with the hashes masked) and asks the running Redis to refuse `SET` as `api`; a write to `devmirror:bull:*` and `ACL LIST` as `ops`; a write to `devmirror:ci:*`, `KEYS`, `SCAN` and `ACL LIST` as `worker`; the `default` user; and connections without credentials.

To run a command with `redis-cli` as the ops user without putting the password in its arguments or environment (`--askpass` reads it from standard input, here the secret file):

Ubuntu (WSL):

```sh
node scripts/dev-compose.mjs exec -T redis sh -c 'redis-cli --user ops --askpass ping < /run/secrets/redis_ops_password'
```

Because standard input carries the password, this form runs single commands, not an interactive `redis-cli` session. The ops user can only read configuration and connections and use `devmirror:ci:*` keys; it cannot change the server, list the ACL, or read application data.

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
- Connection errors are logged as a short code only (for example `ECONNREFUSED`, `WRONGPASS` or `NOPERM`), at most once every 30 seconds, followed by `Redis connection restored.`; no address, URL, or password is logged.
- On shutdown the API closes PostgreSQL and Redis in parallel within the same 3-second budget, sending `QUIT` to Redis and disconnecting if it does not answer.

### Changing a Redis password

Unlike PostgreSQL, Redis reads its password files **at every start**, so rotating a password does not require deleting data. Set `name` to `redis_api_password`, `redis_ops_password` or `redis_worker_password`:

Ubuntu (WSL):

```sh
name=redis_api_password
new_file="$HOME/.config/devmirror/$name.new"
( umask 077; openssl rand -hex 32 > "$new_file" )
chmod 644 "$new_file"
mv "$new_file" "$HOME/.config/devmirror/$name"
node scripts/dev-compose.mjs up --detach --wait --force-recreate redis api
```

Recreating `api` together with `redis` makes the API read the new file as well. If only Redis is recreated after changing the api password, the API keeps trying the old one, logs `WRONGPASS`, and reports Redis as unavailable. Redis data in the volume is kept. Each password must be a single line without spaces, and all three must differ; Redis refuses to start otherwise.

### Migrate from the single Redis password

Earlier versions used one Redis password file, `redis_password`, for the built-in `default` user (`DEVMIRROR_REDIS_PASSWORD_FILE`). That user is now switched off, and the wrapper refuses to run while the old variable is set. Run these steps once, in order. Redis data is kept: only the password files and the containers change.

1. Create the three new password files.

   Ubuntu (WSL):

   ```sh
   for name in redis_api_password redis_ops_password redis_worker_password; do
     if [ ! -f "$HOME/.config/devmirror/$name" ]; then
       ( umask 077; openssl rand -hex 32 > "$HOME/.config/devmirror/$name" )
       chmod 644 "$HOME/.config/devmirror/$name"
     fi
   done
   ls -l "$HOME/.config/devmirror"
   ```

   All three new files should be listed with `-rw-r--r--`.

2. Stop using the old variable in this terminal and set the new ones.

   Ubuntu (WSL):

   ```sh
   unset DEVMIRROR_REDIS_PASSWORD_FILE
   export DEVMIRROR_REDIS_API_PASSWORD_FILE="$HOME/.config/devmirror/redis_api_password"
   export DEVMIRROR_REDIS_OPS_PASSWORD_FILE="$HOME/.config/devmirror/redis_ops_password"
   export DEVMIRROR_REDIS_WORKER_PASSWORD_FILE="$HOME/.config/devmirror/redis_worker_password"
   ```

3. Make the change permanent. Find the old line in your shell startup file (and in the project's `.env`, if you created one):

   Ubuntu (WSL):

   ```sh
   grep -n "DEVMIRROR_REDIS_PASSWORD_FILE" "$HOME/.bashrc" .env 2>/dev/null
   ```

   Delete each line it prints with your editor, then add the three new exports to `~/.bashrc`:

   Ubuntu (WSL):

   ```sh
   printf '%s\n' \
     'export DEVMIRROR_REDIS_API_PASSWORD_FILE="$HOME/.config/devmirror/redis_api_password"' \
     'export DEVMIRROR_REDIS_OPS_PASSWORD_FILE="$HOME/.config/devmirror/redis_ops_password"' \
     'export DEVMIRROR_REDIS_WORKER_PASSWORD_FILE="$HOME/.config/devmirror/redis_worker_password"' \
     >> "$HOME/.bashrc"
   ```

4. Recreate Redis and the API, so Redis loads the new users and the API logs in as `api`.

   Ubuntu (WSL):

   ```sh
   node scripts/dev-compose.mjs up --detach --wait --force-recreate redis api
   ```

5. Check the result: the first command prints `PONG`, the second `{"status":"ok","service":"api","dependencies":{"postgres":"ok","redis":"ok"}}`, and the third (the old way of logging in) is refused with `WRONGPASS`.

   Ubuntu (WSL):

   ```sh
   node scripts/dev-compose.mjs exec -T redis sh -c 'redis-cli --user ops --askpass ping < /run/secrets/redis_ops_password'
   curl --silent http://127.0.0.1:4000/api/v1/ready; echo
   node scripts/dev-compose.mjs exec -T redis sh -c 'redis-cli --askpass ping < /run/secrets/redis_api_password'
   ```

6. Only after step 5 succeeded, delete the old password file. Nothing uses it any more.

   Ubuntu (WSL):

   ```sh
   rm -- "$HOME/.config/devmirror/redis_password"
   ```

### Add the Redis worker password

If you already have `redis_api_password` and `redis_ops_password` (you migrated before the `worker` user existed), the wrapper now stops with `Set DEVMIRROR_REDIS_WORKER_PASSWORD_FILE ...`. Add the third file once:

1. Create the file. This never changes an existing file.

   Ubuntu (WSL):

   ```sh
   if [ ! -f "$HOME/.config/devmirror/redis_worker_password" ]; then
     ( umask 077; openssl rand -hex 32 > "$HOME/.config/devmirror/redis_worker_password" )
     chmod 644 "$HOME/.config/devmirror/redis_worker_password"
   fi
   ls -l "$HOME/.config/devmirror/redis_worker_password"
   ```

   The file should be listed with `-rw-r--r--`.

2. Export the variable now and in `~/.bashrc`.

   Ubuntu (WSL):

   ```sh
   export DEVMIRROR_REDIS_WORKER_PASSWORD_FILE="$HOME/.config/devmirror/redis_worker_password"
   printf '%s\n' 'export DEVMIRROR_REDIS_WORKER_PASSWORD_FILE="$HOME/.config/devmirror/redis_worker_password"' >> "$HOME/.bashrc"
   ```

3. Recreate Redis so it loads the `worker` user, and check that the worker can log in (prints `PONG`). The API keeps its own user and password.

   Ubuntu (WSL):

   ```sh
   node scripts/dev-compose.mjs up --detach --wait --force-recreate redis api
   node scripts/dev-compose.mjs exec -T redis sh -c 'redis-cli --user worker --askpass ping < /run/secrets/redis_worker_password'
   ```

If a step fails, the wrapper or Redis prints which file or variable is wrong; no password is ever printed.

### Resetting Redis data

To delete **only** the Redis data and keep the PostgreSQL database:

```sh
node scripts/dev-compose.mjs rm --stop --force redis
docker volume rm devmirror_redis_data
node scripts/dev-compose.mjs up --detach --wait redis
```

This permanently deletes everything stored in Redis (in later phases: queued and in-progress jobs). The API stays running, reports Redis as unavailable while it is gone, and reconnects to the new, empty Redis by itself. Do not use `FLUSHALL` or `FLUSHDB` for this; removing the volume is explicit and leaves no partial state.

## Dependency install scripts

No dependency install script (`preinstall`, `install`, `postinstall`) runs unless the project explicitly allows it: in CI, in every Docker image build, and in a local `npm ci` (npm 11.21.3).

- The root `package.json` field `allowScripts` is the policy. `false` skips a package's install scripts (its binaries are still linked). An approval (`true`) must be pinned to the exact reviewed version, for example `"pkg@1.2.3": true`, so an upgrade needs a new review. npm reads this field only from the root `package.json`.
- `.npmrc` sets `strict-allow-scripts=true`: a dependency with an install script that `allowScripts` does not cover makes `npm ci` and `npm install` fail with `ESTRICTALLOWSCRIPTS` before anything is installed, instead of running the script with a warning.
- Current policy: both locked packages with install scripts are denied. `esbuild` (its postinstall only swaps in the native binary; without it esbuild loads the binary from its `@esbuild/<platform>` package) and `msgpackr-extract` (its install script only builds the native addon from source when no prebuilt one loads). Denying `msgpackr-extract`'s script does **not** remove msgpackr's prebuilt native addon; `MSGPACKR_NATIVE_ACCELERATION_DISABLED=true` is what keeps it off (see [Background worker](#background-worker)).
- Each Dockerfile refuses to run `npm ci` if the policy did not reach the build (`strict-allow-scripts` not `true`, or `dangerously-allow-all-scripts` set).
- CI runs `node scripts/ci/check-install-script-policy.mjs` before `npm ci`. It fails if `npm --version` is not exactly 11.21.3 (the root `engines.npm`), if `.npmrc` loses the strict line or sets a bypass, if the effective npm configuration (including `npm_config_*` environment variables) is weakened, if a workspace declares `allowScripts`, or if the root `allowScripts` map differs in any way from the approved map written in that script. Any policy change therefore edits the guard in the same diff, and needs the owner's approval.

If `npm ci` fails with `ESTRICTALLOWSCRIPTS` after a dependency change, do not bypass it (`--dangerously-allow-all-scripts`, `--ignore-scripts` or `npm_config_*` overrides). Read what the listed script does, check whether the package works without it, and propose either a deny (`npm install-scripts deny <pkg>`) or a pinned approval (`npm install-scripts approve <pkg>`) together with the matching guard change, for the owner to approve. Run `npm install-scripts ls` to list packages whose install scripts are not yet covered.

Existing dependency volumes keep packages installed before this policy (for example esbuild's swapped-in native binary). They work either way. To get policy-installed packages, refresh them as described in [Refresh dependency volumes](#refresh-dependency-volumes-after-dependency-changes).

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
node scripts/dev-compose.mjs run --rm db-roles   # creates the PostgreSQL roles; migrations need them
```

Then run the API and frontend in two Ubuntu terminals:

```sh
export DATABASE_URL="postgresql://devmirror_api@127.0.0.1:5432/devmirror"
export DATABASE_PASSWORD_FILE="$HOME/.config/devmirror/postgres_api_password"
export REDIS_URL="redis://127.0.0.1:6379/0"
export REDIS_USERNAME="api"
export REDIS_PASSWORD_FILE="$HOME/.config/devmirror/redis_api_password"
npm run dev:api
```

```sh
npm run dev:web
```

The passwords are read from the external files at process startup. Neither `DATABASE_URL` nor `REDIS_URL` contains a password. Inside Compose, the API receives container-local URLs that use `postgres` and `redis` as the hosts.

When Vite runs directly in Ubuntu, its default `/api` proxy target is `http://127.0.0.1:4000`. When Vite runs in Compose, Compose sets the target to `http://api:4000`; the name `api` is resolved on the private Compose network.

## PostgreSQL roles

Every `up` first runs the one-shot `db-roles` service (`apps/api/src/db/roles.ts`): it connects as the bootstrap superuser `devmirror`, creates or repairs three least-privilege roles, prints what it changed and exits. The API, the worker and `migrate` wait until it has succeeded. Repeating it changes nothing.

The table names the rights of the first tables. Every later migration grants its own, and `db-privileges.integration.test.ts` checks the complete list.

| Role                 | Used by                    | Rights                                                                                                                                                                        |
| -------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `devmirror_migrator` | migrations, admin commands | owns every table and sequence in schema `public` (as of the latest `db-roles` run); may create there                                                                          |
| `devmirror_api`      | the API                    | `users`, `auth_identities`: select, insert, update; `sessions`: select, insert, update, delete; `oauth_transactions`: select, insert, delete; `access_allowlist`: select only |
| `devmirror_worker`   | the background worker      | `worker_probe_results`: select, insert                                                                                                                                        |

The analysis tables have the rights that their migrations grant: the API reads results and may only ask for a cancel or a delete; the worker writes them and deletes what the API marked.

None of them is a superuser or may create databases, roles, schemas or temporary tables; the API and worker roles cannot create tables or read the migration history. The exact table x role x privilege matrix is pinned by `apps/api/tests/db-privileges.integration.test.ts`: **a migration that creates a table must contain its own `GRANT` lines** and add its row to the matrix in `apps/api/tests/db-privileges-helpers.ts`, or CI fails.

The role password files follow the same rules as `postgres_password`, and all four must be different files with different passwords. Each is mounted into `db-roles` and into the one service that logs in with it (`migrate`, `api`, `worker`). `db-roles` sends PostgreSQL a SCRAM-SHA-256 verifier computed in Node, never the password, with statement logging switched off for its session. The superuser `devmirror` is only for `db-roles`, backups and `psql` inside the `postgres` container.

To change a role's password, replace the contents of its file, then recreate the containers that read it: `node scripts/dev-compose.mjs up --detach --force-recreate db-roles api worker`.

### Switch an existing setup to the PostgreSQL roles

Once, for a checkout that ran before the roles existed. Your data stays: the role setup only changes who owns the tables, and the migration only adds rights. Ubuntu (WSL):

1. Stop the stack and update the checkout. `down` without `--volumes` keeps all data.

   ```sh
   cd /home/masab/projects/DevMirror
   node scripts/dev-compose.mjs down
   git checkout main && git pull --ff-only
   ```

2. Create the three password files (existing files are kept):

   ```sh
   for name in postgres_migrator_password postgres_api_password postgres_worker_password; do
     if [ ! -f "$HOME/.config/devmirror/$name" ]; then
       ( umask 077; openssl rand -hex 32 > "$HOME/.config/devmirror/$name" )
       chmod 644 "$HOME/.config/devmirror/$name"
     fi
   done
   ```

3. Export their paths, and add the same three lines to `~/.bashrc`, next to `DEVMIRROR_POSTGRES_PASSWORD_FILE`:

   ```sh
   export DEVMIRROR_POSTGRES_MIGRATOR_PASSWORD_FILE="$HOME/.config/devmirror/postgres_migrator_password"
   export DEVMIRROR_POSTGRES_API_PASSWORD_FILE="$HOME/.config/devmirror/postgres_api_password"
   export DEVMIRROR_POSTGRES_WORKER_PASSWORD_FILE="$HOME/.config/devmirror/postgres_worker_password"
   ```

4. Start the stack, then apply the grants migration. Until it has run, the API starts but sign-in fails, because its role has no rights on the tables yet:

   ```sh
   node scripts/dev-compose.mjs up --build --detach --wait
   node scripts/dev-compose.mjs run --rm migrate
   ```

5. Check it. The first command must end with `Migration check passed`; the second must list `devmirror_api` with `f` (not a superuser), and no row for `devmirror` other than this `psql` itself:

   ```sh
   node scripts/dev-compose.mjs run --rm migrate npm run migrate:check
   node scripts/dev-compose.mjs exec -T postgres psql -U devmirror -d devmirror -c "SELECT DISTINCT a.usename, r.rolsuper FROM pg_stat_activity a JOIN pg_roles r ON r.rolname = a.usename WHERE a.datname = 'devmirror'"
   ```

## Database migrations

Migrations are plain SQL files in `apps/api/src/db/migrations/`. They **never run automatically**: the API does not migrate on start. Run them as a one-off command after PostgreSQL is up, and after every update that brings new ones: until then analyses fail.

With Docker Compose (the `migrate` service: a temporary container that is removed afterwards; PostgreSQL is started if needed, and the role setup runs first):

```sh
node scripts/dev-compose.mjs run --rm migrate                         # apply all pending migrations
node scripts/dev-compose.mjs run --rm migrate npm run migrate:status  # list applied and pending migrations
node scripts/dev-compose.mjs run --rm migrate npm run migrate:check   # exit 1 if anything is pending
node scripts/dev-compose.mjs run --rm migrate npm run migrate:down    # roll back exactly one migration
```

Directly in WSL, export `DATABASE_URL` as shown above but with the user `devmirror_migrator`, and `DATABASE_PASSWORD_FILE` as `$HOME/.config/devmirror/postgres_migrator_password`, and run `npm run migrate`, `npm run migrate:status`, `npm run migrate:check`, or `npm run migrate:down` from the repository root. Use a separate terminal for this: an API started with these settings would run as the migrator. The PostgreSQL roles must exist first (`node scripts/dev-compose.mjs run --rm db-roles`), otherwise the migrations fail and nothing is applied.

| Command          | Effect                                                                                                         | Exit code                                                                                                               |
| ---------------- | -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `migrate`        | Applies every pending migration in **one transaction**: if any migration fails, none of them is applied.       | 0 on success, 1 on failure                                                                                              |
| `migrate:down`   | Rolls back the most recently applied migration only. There is intentionally no "roll back everything" command. | 0 on success, 1 on failure                                                                                              |
| `migrate:status` | Prints the applied and pending migrations. Informational only.                                                 | 0 whenever the status could be read, even with pending migrations; 1 if the database is unreachable                     |
| `migrate:check`  | Same output as `migrate:status`, for scripts and CI.                                                           | 1 if migrations are pending, the migrations table does not exist yet, or an applied migration's file is missing; else 0 |

**`migrate:down` can delete data.** It runs the migration's `Down Migration` section, which typically drops tables or columns together with their contents. Use it only when you intend to undo that change.

The commands log in as `devmirror_migrator` (`DATABASE_URL` without a password plus the external `DATABASE_PASSWORD_FILE`); the API's role cannot run them; the password is never placed in a URL, argument, or log line. Applied migrations are recorded in the `public.pgmigrations` table. A second migration run started while one is in progress fails immediately instead of running twice.

### Writing a migration

Create a new, timestamped file:

```sh
npm run migrate:create -- add_example_table
```

Every migration file must contain both sections. A file without a `Down Migration` section cannot be rolled back:

```sql
-- Up Migration
CREATE TABLE example (id uuid PRIMARY KEY);
GRANT SELECT, INSERT ON example TO devmirror_api;

-- Down Migration
DROP TABLE example;
```

The first migration, `1796671288817_create_worker_probe_results.sql`, creates the temporary `worker_probe_results` table used by the worker probe (see [Background worker](#background-worker)). Run `migrate` once after pulling it; the probe fails and retries until the table exists.

Only `.sql` files whose names start with a number are migrations; files starting with `.` (such as `.gitkeep`) and other file types are ignored. Never edit or rename a migration that has already been applied anywhere; add a new migration instead. Migrations must apply in file-name order: a new file that sorts before an already applied one is rejected.

## Background worker

The `worker` service runs `apps/api/src/worker.ts` from the same image as `api`, with a different command. It consumes the BullMQ queues `analysis` and `cleanup`, and `ai` if AI is on, one job at a time each, with keys under `devmirror:bull:*`, logged in to Redis as the least-privilege `worker` user (see [Redis access-control users](#redis-access-control-users)). It connects to PostgreSQL as `devmirror_worker`, which has only the rights that its work needs (see [PostgreSQL roles](#postgresql-roles)).

What it does today:

- `analysis` queue: the analyses of repositories, and a temporary **probe job** that checks the worker. A probe records one row in `worker_probe_results` and can be told to fail its first one or two attempts to exercise retries. Any other job fails at once without retries.
- `ai` queue: writes the texts of one analysis (`explain` jobs). The database decides whose turn it is; the job only says "go on". It pauses while the AI is busy, waits until the next day when the requests of today are used up, and goes on where it was after a restart (ADR 0009).
- `cleanup` queue: a labelled stub; every job fails at once without retries ("Cleanup jobs are not implemented yet (stub).").
- Jobs retry up to 3 attempts with exponential backoff (1 s, 2 s); the last 1000 completed and 5000 failed jobs are kept in Redis, older ones are removed.
- It **never runs migrations** (a unit test checks that no worker code imports the migration runner) and never executes code from analyzed repositories.
- It **refuses to start** (exit 1) unless `MSGPACKR_NATIVE_ACCELERATION_DISABLED` is exactly `true`, so that msgpackr (BullMQ's serializer) never loads its prebuilt native add-on. The `worker` service in `compose.yaml` and the API production image (`apps/api/Dockerfile`, `prod` stage) set it; running the worker any other way, for example on the host, needs it too.

Hardening (`compose.yaml`): no published ports, read-only root file system, `/tmp` as a 512 MB in-memory filesystem (`nosuid,nodev`), the source mounted read-only, user `1000:1000`, all Linux capabilities dropped, `no-new-privileges`, 1 GB memory, 1 CPU and 256 processes. `MSGPACKR_NATIVE_ACCELERATION_DISABLED=true` keeps BullMQ's msgpackr dependency on its JavaScript code instead of the optional native addon.

Health: every 5 seconds the worker writes `/tmp/devmirror-worker/heartbeat`, but only while Redis answers `PING` within 2 seconds, both queue workers are running, and no worker or connection error was reported since the last check. The container health check is healthy while that file is younger than 20 seconds. When Redis stops, the worker becomes `unhealthy` within about 30 seconds but keeps running, and becomes healthy again on its own after Redis returns (no restart).

Shutdown: on `SIGTERM` (for example `node scripts/dev-compose.mjs stop worker`) it stops taking jobs and lets the active job finish for up to 5 seconds, then closes PostgreSQL and Redis within 3 seconds, and logs `DevMirror worker shutdown complete in <N> ms`. A job still running after 5 seconds is abandoned: the process exits while it runs (exit code 0 if PostgreSQL and Redis then close in time), its lock expires, and it is picked up again as a stalled job after the worker restarts (jobs are written to be safe to repeat). If a query of that job still holds a database connection after 8 seconds, the shutdown is reported as failed and the 9-second hard deadline ends the process with exit code 1, below Docker's 10-second stop grace period.

### Run a probe

After `migrate`, with the stack running, enqueue a probe and wait (up to 30 seconds) until the worker has recorded it. The command runs inside the worker container, as the `worker` Redis user, without npm:

Ubuntu (WSL):

```sh
node scripts/dev-compose.mjs exec -T worker node_modules/.bin/tsx apps/api/src/jobs/probe-cli.ts --probe-id my-first-probe
node scripts/dev-compose.mjs exec -T worker node_modules/.bin/tsx apps/api/src/jobs/probe-cli.ts --probe-id my-retry-probe --fail-attempts 2
```

It prints `Probe <id> recorded after attempt <n>.` and exits 0, or exits 1 if nothing was recorded in time (is the worker running and the database migrated?) and 2 for invalid arguments. A probe ID is 1 to 64 lowercase letters, digits or hyphens; sending the same ID again does not add a second job or row. `--probe-id` is optional (a random `cli-…` ID is used).

### Worker integration test

`apps/api/tests/worker.integration.test.ts` runs real BullMQ queues and workers against the Compose Redis as the `worker` user, so every BullMQ command and Lua script runs under the real access rules. It is skipped unless `DEVMIRROR_RUN_WORKER_INTEGRATION=1`, uses its own `devmirror:bull:test-*` keys, which it cleans up, and probe IDs starting with `it-`, whose rows the superuser removes afterwards (the worker role may not delete). Run it inside the worker container after `migrate` (vitest needs a writable data directory, which is on `/tmp` there):

Ubuntu (WSL):

```sh
node scripts/dev-compose.mjs exec -T -e DEVMIRROR_RUN_WORKER_INTEGRATION=1 -e XDG_DATA_HOME=/tmp/vitest-data worker node_modules/.bin/vitest run --configLoader runner apps/api/tests/worker.integration.test.ts
node scripts/dev-compose.mjs exec -T postgres psql -U devmirror -d devmirror -c "DELETE FROM worker_probe_results WHERE probe_id LIKE 'it-%'"
```

## GitHub App (optional)

DevMirror reads GitHub only through a GitHub App (read-only Contents and Metadata, webhooks off), never with a personal token and never without authentication. GitHub is optional: with nothing configured the stack starts as usual and the worker logs `DevMirror worker: GitHub App not configured; analyses will fail with GITHUB_NOT_CONFIGURED.` Only the `worker` has the key and calls GitHub (ADR 0004): it runs the repository scans and reads single files for the source view, which the `api` asks for over a Unix socket (`/run/devmirror-source`, shared by these two only; the `api` sends IDs, never gets the key or a token, and cannot write to the folder). `github:resolve` (below) is a hand-run check.

To connect your own development App, you need three things from GitHub: the **App ID** (the App's settings page), the **installation ID** (the number at the end of the installation's settings URL, `.../installations/<ID>`), and a **private key** file (`.pem`, generated on the App's settings page). Store the key outside the repository, readable only by you (mode 600 works because the worker container runs as uid 1000, the default WSL user; check with `id -u`), and never paste it anywhere:

```sh
mkdir -p "$HOME/.config/devmirror"
mv ~/Downloads/<your-app>.*.private-key.pem "$HOME/.config/devmirror/github_app_private_key.pem"
chmod 600 "$HOME/.config/devmirror/github_app_private_key.pem"
```

Then export all three in the same Ubuntu (WSL) shell before using the Compose wrapper:

```sh
export DEVMIRROR_GITHUB_APP_PRIVATE_KEY_FILE="$HOME/.config/devmirror/github_app_private_key.pem"
export GITHUB_APP_ID="<App ID>"
export GITHUB_APP_INSTALLATION_ID="<installation ID>"
node scripts/dev-compose.mjs up --build --detach --wait
```

When `DEVMIRROR_GITHUB_APP_PRIVATE_KEY_FILE` is exported, `scripts/dev-compose.mjs` checks it like the password files (absolute path, a regular file outside the repository, also through symlinks, no hard links, at most 16 KiB; the key itself is never opened) and then names the Compose files itself: `compose.yaml`, `compose.override.yaml` (only if you have one) and `compose.github.yaml`, in that order, so the stack is your usual stack plus the key (`compose.override.yml` is refused in this mode: rename it to `.yaml`). `compose.github.yaml` mounts the key into the **worker** service only, at `/run/secrets/github_app_private_key`. Exporting only some of the three settings, or a non-numeric ID, stops the wrapper with a message naming what is wrong; so does the worker, which also refuses a key that is not an unencrypted RSA private key of at least 2048 bits. Unset all three to run without GitHub again. Running the worker directly in WSL instead, export `GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID` and `GITHUB_APP_PRIVATE_KEY_FILE` (the key's absolute path).

## AI texts (optional)

DevMirror traces a project without any AI. Texts by an AI ("what is this for?") are extra. They are written after an analysis, one project after the other, and the analysis never waits for them. The newest analysis goes first. Projects that were analyzed before AI was turned on get their texts after somebody opens them.

**The texts are not good enough yet to be turned on for everybody.** The goal is at most 3 wrong or misleading texts out of 100, and none about what a page or a button does. No version of the instructions has met it so far. Version `v6` is the best one and the default: of 92 texts that it wrote, 3 were misleading and 0 were wrong, so it just missed the goal. 2 of the 3 were about a page or a button. (`v4` had 11 wrong or misleading texts of 300, `v5` 10 of 71.) That is why AI stays off by default, why every such text is marked "Written by AI", and why nothing that DevMirror traced is ever changed by one.

We also tried a second AI that checks the texts of the first. It found none of the ten bad texts in the test, so it was dropped. What is left is a check by plain code (`plain-check.ts`): it drops texts about logins, rights, payment and security, and what the traced facts contradict.

**"This is wrong"** stands at every AI text that you open. One click hides that text for you and shows what DevMirror traced from the code. "Undo" brings it back, and you can add a short note about what is wrong. Nobody else sees this on the page. It is saved with your account, stays after a reload, and is deleted with the repository. When a new text takes the place of the old one, you see the new one.

The owner can list their own reports in the terminal: project, item, text, note and the version of the instructions. Ubuntu (WSL):

```sh
node scripts/dev-compose.mjs run --rm migrate npm run -s reports
```

It reads `DEVMIRROR_OWNER_EMAIL` and `DEVMIRROR_OWNER_GITHUB_ID` like the allowlist command, and shows only what was reported with the owner's account: reports of anybody else are private. Exit codes: 0 done, 1 refused or failed, 2 usage.

**AI is off unless you turn it on.** That takes a key and `DEVMIRROR_AI=on`. The worker then sends facts and source code of the **public** repositories that were analyzed to Google, without what looks like a secret or an email address. The free tier of Google may use what it is sent to improve its products.

To give the worker the key, store the key of the Google AI project outside the repository (mode 600) and export its path in the Ubuntu (WSL) shell in which you use the Compose wrapper:

```sh
chmod 600 "$HOME/.config/devmirror/ai_provider_key"
export DEVMIRROR_AI_PROVIDER_KEY_FILE="$HOME/.config/devmirror/ai_provider_key"
export DEVMIRROR_AI=on
node scripts/dev-compose.mjs up --build --detach --wait
```

The wrapper checks the file like the other secrets, never opens it, and adds `compose.ai.yaml`, which mounts it into the **worker** only (`/run/secrets/ai_provider_key`). The worker says at its start if AI is on or off, never the key.

| Setting                            | Default         | Meaning                                                                                                                                                                                                                                                                                                                               |
| ---------------------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DEVMIRROR_AI`                     |                 | Only `on` turns AI on. `off`, exported in the shell: the key is not even mounted                                                                                                                                                                                                                                                      |
| `DEVMIRROR_AI_MODEL`               | `gemini-helium` | The model                                                                                                                                                                                                                                                                                                                             |
| `DEVMIRROR_AI_INSTRUCTIONS`        | `v6`            | Which instructions the AI gets: the files `<version>.txt` and `<version>.project.txt` in `apps/api/src/explanations/instructions`. With another version, new analyses get the new texts, and older projects after somebody opens them; the old ones are shown until the new ones are finished. Never change a file, add a new version |
| `DEVMIRROR_AI_REQUESTS_PER_DAY`    | 18              | For the whole app, from midnight in California. Refused and failed ones count                                                                                                                                                                                                                                                         |
| `DEVMIRROR_AI_REQUESTS_PER_MINUTE` | 5               | For the whole app                                                                                                                                                                                                                                                                                                                     |

## Analyzing a public repository

Sign in, type `owner/name` under **Your projects** and press **Analyze**. The page follows the analysis of the default branch's current commit and then shows a card for the project: its name, its owner, and how many pages and routes were found (or files, if there are none). **Open project** opens the project page. File contents are never stored.

There is one card for each repository, the newest first. The three dots of a card have everything else: **Folder map**, **All files**, **Details**, **Analyze again** and **Delete**.

- One analysis at a time per user, and at most 10 in 24 hours. Deleting a repository does not give an analysis back.
- The same commit is not downloaded twice: the earlier result is shown.
- **All files** lists the files of a result, with path, language, size and line count. Click a file to see the symbols detected in it, with their kinds and lines (JavaScript and TypeScript only). **Details** has the numbers of the analysis, and says how many files could not be parsed completely, and why. Time limits depend on the load of your computer, so two analyses can differ there. An earlier result is reused as it is.
- A click on a file also shows what it imports, which files use it, and what could not be resolved. Every relationship is marked as _detected_ (the name leads to exactly one place), _inferred_ (a rule was needed) or _uncertain_ (one of several candidates). **Details** counts calls as resolved, ambiguous, external or built-in, and unresolved.
- **Analyze again** analyzes the default branch's current commit. Where a limit or time-out left something out, it scans the same commit again. That counts toward the 10 analyses in 24 hours. The earlier result stays until the new one is complete.
- A result from before symbols or relationships were supported stays readable, with a notice. Press **Analyze again** to get them.
- **Cancel** stops a running analysis within a few seconds. **Delete** asks first, then removes the project from the page at once, with all its analyses; the worker then deletes the data in the background, which can take some minutes for a very large one with several results. Until that is done, submitting it again is refused with a message.
- Limits: 50 MB compressed, 200 MB uncompressed, 100,000 entries, 5,000 files, 1 MB per file, 5 minutes. A repository over a limit is refused as a whole; a file over 1 MB is skipped and counted.
- Files marked `export-ignore` in the repository's `.gitattributes` are missing from GitHub's archives, so they are missing from the result too.
- Without a GitHub App (above) the stack runs, and every analysis fails with "GitHub access is not configured on this server."

After pulling this version, rebuild and run the migrations once, in an Ubuntu (WSL) shell: `node scripts/dev-compose.mjs build`, then `node scripts/dev-compose.mjs run --rm migrate`, then `up --detach --wait`.

### The folder map

Choose **Folder map** behind the three dots of a card or of the project page. The first view shows the top folders as rings with their files in them, and a line from the code that uses something to the code it uses. If a file next to them connects them, it stands in the middle.

- Point at anything to see what it is connected with. Click a folder to look inside. Click a file to open it in its place: its functions stand around it, and a card says what it imports, what uses it, its routes and symbols, and what could not be resolved.
- **See what a change reaches** (or press R) follows the imports backwards, step by step. **Show neighbors** draws the files around it, 1 to 5 steps away.
- **Find a file** (Ctrl K) looks for a path. **Tree** and **About this folder**, behind the three dots, open the panels at the sides. **?** explains how to read the map. With the keyboard, Tab goes to the map and the arrow keys go from box to box.
- Click a line (for example "line 27") to see it marked in the source. **Open on GitHub** leads to the same commit and line. Escape closes what was opened last.
- A solid arrow is _detected_, a dashed one _inferred_, a dotted one with "?" _uncertain_. The filters hide kinds of relationships, or how sure they are.
- **List** shows the same as text. Narrow windows always show the list.
- Not everything can be found without running the code: calls and routes can be missing. At most 120 boxes and 300 arrows are drawn; the page says when something is left out. Colors help to tell folders apart (with more than eight they repeat) and mean nothing else; a larger file is more connected.
- The source comes from GitHub at the analyzed commit, through the worker, which keeps it in memory for at most 15 minutes. It is never written to the database or a disk. Each time you open a file, DevMirror checks that it is yours and that the repository is still public. "Source unavailable" means that the repository was renamed, deleted, replaced or made private. If the worker is restarting, try again after a moment; the map works without it.
- The pages after signing in are always dark.

ADR 0007 (`docs/adr/0007-interactive-map-and-source.md`) has the decisions and measurements.

### Flows of a MERN project (Phase 6B)

For projects with React, Express and Mongoose, an analysis also finds the pages, the requests that a page can start, the routes that answer them, and every way in which that can end. The format of the answers, with two complete examples, is in `docs/contract/README.md`; ADR 0008 (`docs/adr/0008-flows-of-a-mern-project.md`) has the decisions, and says which texts of the source are stored. An analysis from before answers `409 FLOWS_NOT_SUPPORTED`; press **Analyze again** for a new one.

**Open project** shows this on the project page:

- **Overview** draws the project as groups: pages, API, checks, controllers, services and models, with lines between the parts that a traced request goes through. Click a group or a part to read what it does. **Give me a tour**, behind the three dots, explains the groups one after the other.
- **Break this** shows what could stop working if a part fails. Nothing is run or changed.
- **Quiz me** asks three to five questions about the project, for example which check stops a request. Each answer is explained, and the thing it is about can be opened. Only what was traced without a gap is asked, so some projects have no quiz, and the page says why. Nothing is saved.
- **Who may open it**: "Needs a login" means that nobody gets through without one. "Some requests get through without a login" means that the check lets some people pass. If a route sends people away and DevMirror can't tell whom, it says so instead of "Open to everyone". What it can't recognize is in ADR 0008, point 5. Results from before keep their old words until you press **Analyze again**.
- **Request flow** lists what people can do in the app. Choose an action and press **Watch it happen** to follow its request from the page to the answer, also for the ways in which it can fail.
- You can move, color and hide parts and add notes. They are saved for you and the repository.
- What cannot be traced is shown as a gap, never guessed. If the server is written in something that DevMirror can't read, for example Java, one closed group stands for it, and API shows the addresses that the pages ask for.
- Narrow windows show the Overview as a list.

### Measure the analysis

`npm run measure -- <label>` scans 69 public MERN projects and counts what DevMirror can't say about them: requests without a page, requests without a route, "possible", "could not see", and also time, memory and failed scans. Run it before and after every change of the analysis, in Ubuntu (WSL):

```sh
npm run measure -- scan-10 --against scan-9 --archives ~/devmirror-measure-archives
```

- It needs Docker, the GitHub command line (`gh`, signed in) and about ten minutes. It is no part of CI.
- Each project is read by the real scanner with the limits of the app, in a container of its own without network, secrets or write access. Its code is never run and nothing of it is installed.
- `apps/api/tests/projects/projects.json` has the names and commits, `results/<label>.json` the numbers. Their code is never stored in the repository, and `--archives` must point to a folder outside of it.
- The group `studied` is used to find out what goes wrong, `slow` for time and memory. Never look into the projects of `untouched` to repair something: if only `studied` gets better, a change fits those projects and no others.
- `npm run measure -- --help` lists the other options.

### GitHub App spike: live run

`github:resolve` checks, against the real GitHub, what Phase 2 relies on (ADR `docs/adr/0001-github-app-public-repository-access-spike.md`). It runs by hand inside the worker container, the only one with the key, and prints identifiers, counts, statuses, hosts and rate-limit headers only: never a token, the key, an Authorization header or a signed URL.

1. Pick a **public repository that is not selected** in your App's installation (the case the spike must prove), and, as a control, one that is selected.
2. In an Ubuntu (WSL) shell, export the three settings from the section above and start the stack:

   ```sh
   export DEVMIRROR_GITHUB_APP_PRIVATE_KEY_FILE="$HOME/.config/devmirror/github_app_private_key.pem"
   export GITHUB_APP_ID="<App ID>"
   export GITHUB_APP_INSTALLATION_ID="<installation ID>"
   node scripts/dev-compose.mjs up --build --detach --wait
   ```

3. Resolve the repository, then repeat with the archive spike:

   ```sh
   node scripts/dev-compose.mjs exec -T worker node_modules/.bin/tsx apps/api/src/github/resolve-cli.ts <owner>/<repo>
   node scripts/dev-compose.mjs exec -T worker node_modules/.bin/tsx apps/api/src/github/resolve-cli.ts <owner>/<repo> --archive
   ```

   The first prints the repository id, visibility, default branch, its commit SHA, one recursive tree request (entry count, whether GitHub truncated it) and the rate-limit headers of each request. `--archive` then requests the tarball at that SHA, follows at most one redirect, only over HTTPS to an allowlisted host (`codeload.github.com`) and without the Authorization header, and prints the redirect host (never its path or query), the statuses, content-type, byte count, elapsed time and rate-limit headers. The archive is counted and discarded (capped at 50,000,000 bytes), never saved or extracted. Every failure exits non-zero with one line `github:resolve failed [CODE]: ...`; without the three settings it says `GitHub not configured`.

4. Paste back only the lines the command printed (both commands, both repositories), including any `github:resolve failed` line. If minting the installation access token fails, that line names the failed check (`status`, `token-shape`, `expiry` or `granted-permissions`). For a non-2xx answer it also gives the HTTP status and GitHub's own top-level `message`, redacted and cut to 200 characters; a 401 adds a hint about the App ID, the key and the system clock. From a successful (2xx) answer it prints only permission names and levels, and, for a `token-shape` failure, safe metadata (status, content type, byte count, top-level key names, and the type and length of the token value, never any of its characters). The results of the first live run are in ADR 0001. Do not paste the key, environment variables, `docker inspect` output or anything from GitHub's settings pages. Then unset the three settings to run without GitHub again.

## Sign-in sessions and the owner-only gate (Phase 1c)

Phase 1c PR1 adds server-side sessions and the access allowlist; PR2 adds Google and GitHub sign-in (below; ADR `docs/adr/0002-sign-in-sessions-and-owner-only-gate.md`). The routes are `GET /api/v1/auth/me`, `POST /api/v1/auth/logout` and `POST /api/v1/auth/sessions/revoke-all`. Sessions live in PostgreSQL (`sessions` table, SHA-256 of the session ID only) and the browser holds one cookie, `__Host-dm_session` (`HttpOnly; Secure; Path=/; SameSite=Strict`, no Domain). A session ends after 2 hours without a request or 24 hours after sign-in. Open the app at **http://localhost:5173** (the `WEB_ORIGIN`), not `127.0.0.1`: cookies belong to one host, and state-changing requests must come from exactly that origin.

**Owner-only gate.** Only you, the owner, may be on the allowlist or hold a session. You identify yourself with one or both settings, exported in your Ubuntu (WSL) shell before starting the stack. They are not secrets, but they are yours: never commit them, and never put them in an issue or PR.

- `DEVMIRROR_OWNER_EMAIL`: the Google account email you will sign in with, in lowercase. It matches only a Google identity whose email Google reports as verified.
- `DEVMIRROR_OWNER_GITHUB_ID`: your GitHub **numeric** user ID (not your login). Find it with `gh api user --jq .id` (an authenticated request as you). It matches only a GitHub identity.

If neither is set, or one is invalid, the API still starts (`/health` and `/ready` are unaffected) but logs `authentication not configured` and every `/api/v1/auth` route answers 503 `AUTH_NOT_CONFIGURED`: no session can be created or accepted. There is no switch to turn the gate off; the PostgreSQL roles do not lift it (that needs an amendment to ADR 0002).

Ubuntu (WSL):

```sh
export DEVMIRROR_OWNER_EMAIL="<your Google email, lowercase>"
export DEVMIRROR_OWNER_GITHUB_ID="<your GitHub numeric user ID>"
node scripts/dev-compose.mjs up --build --detach --wait
node scripts/dev-compose.mjs run --rm migrate
```

Then add yourself to the allowlist, with the `migrate` service (it reads the same two settings and refuses any other value):

```sh
node scripts/dev-compose.mjs run --rm migrate npm run -s allowlist -- add email "$DEVMIRROR_OWNER_EMAIL"
node scripts/dev-compose.mjs run --rm migrate npm run -s allowlist -- add github-id "$DEVMIRROR_OWNER_GITHUB_ID"
node scripts/dev-compose.mjs run --rm migrate npm run -s allowlist -- list
```

`list` marks each row `effective` or `ignored (not the configured owner)`: the API ignores every row that does not match the owner settings, even one inserted directly in SQL. `remove <email | github-id> <value>` deletes a row and is always allowed; removing your entry ends your sessions on their next request. Exit codes: 0 done, 1 refused or failed, 2 usage.

### Google and GitHub sign-in (Phase 1c PR2)

Sign-in routes: `GET /api/v1/auth/google` and `GET /api/v1/auth/github` start a sign-in; the providers come back to `/api/v1/auth/google/callback` and `/api/v1/auth/github/callback`. Success lands on `/`; a refusal lands on `/sign-in?error=not_allowed`, `sign_in_failed` or `provider_unavailable`, which the sign-in page shows as fixed messages. Each provider is optional and all-or-nothing: without its settings the stack starts as usual and its routes answer 503 `PROVIDER_NOT_CONFIGURED`. Signing in with GitHub never grants repository access; that comes only from the App installation.

**Provider-side setup (you do this in the providers' consoles):**

- Google: an OAuth client of type "Web application" with the authorized redirect URI `http://localhost:5173/api/v1/auth/google/callback`. DevMirror asks only for `openid email`.
- GitHub: in your existing development GitHub App, set the callback URL to `http://localhost:5173/api/v1/auth/github/callback` and generate a client secret. Sign-in works by your numeric user ID; the optional account permission "Email addresses: read-only" lets DevMirror also record your verified email (not needed for the owner gate). If you change the App's permissions, re-check `github:resolve` (live-proof step 6 below).

**Secret files.** You create them yourself; the secret is read from the keyboard, so it never appears in shell history, a command line or the screen. Ubuntu (WSL):

```sh
mkdir -p "$HOME/.config/devmirror"
umask 177
read -rs -p "Paste secret: " S; printf '%s' "$S" > "$HOME/.config/devmirror/google_oauth_client_secret"; unset S; echo
read -rs -p "Paste secret: " S; printf '%s' "$S" > "$HOME/.config/devmirror/github_app_client_secret"; unset S; echo
chmod 600 "$HOME/.config/devmirror/google_oauth_client_secret" "$HOME/.config/devmirror/github_app_client_secret"
umask 022
```

**Settings**, exported in the same Ubuntu (WSL) shell before using the Compose wrapper (the client IDs are identifiers, not secrets, but keep them out of commits, issues and PRs):

```sh
export GOOGLE_OAUTH_CLIENT_ID="<Google OAuth client ID>"
export DEVMIRROR_GOOGLE_OAUTH_CLIENT_SECRET_FILE="$HOME/.config/devmirror/google_oauth_client_secret"
export GITHUB_APP_CLIENT_ID="<GitHub App client ID>"
export DEVMIRROR_GITHUB_APP_CLIENT_SECRET_FILE="$HOME/.config/devmirror/github_app_client_secret"
export DEVMIRROR_OWNER_EMAIL="<your Google email, lowercase>"
export DEVMIRROR_OWNER_GITHUB_ID="<your GitHub numeric user ID>"
export WEB_ORIGIN=http://localhost:5173
node scripts/dev-compose.mjs up --build --detach --wait
node scripts/dev-compose.mjs run --rm migrate
node scripts/dev-compose.mjs run --rm migrate npm run -s allowlist -- add email "$DEVMIRROR_OWNER_EMAIL"
node scripts/dev-compose.mjs run --rm migrate npm run -s allowlist -- add github-id "$DEVMIRROR_OWNER_GITHUB_ID"
```

(`WEB_ORIGIN` is already `http://localhost:5173` in `compose.yaml`; the export matters when you run the API directly in WSL.) When a provider's two settings are exported, `scripts/dev-compose.mjs` checks its secret file (absolute path outside the repository, also through symlinks; a regular file without hard links; **mode 600**; at most 1 KiB; never opened) and adds `compose.auth-google.yaml` or `compose.auth-github.yaml`, which mount the secret into the **api** service only. One setting without the other, a client ID of the wrong form, or another mode stops the wrapper with a message naming the problem. The API logs `Google sign-in configured.` / `GitHub sign-in configured.` (never the IDs or secrets).

**Live proof (backend only; owner-run; results: passed (owner-run), 2026-12-15).** Use Chrome or Firefox at `localhost`, not `127.0.0.1`:

1. Open `http://localhost:5173/api/v1/auth/google`, sign in with the owner Google account, then open `http://localhost:5173/api/v1/auth/me`: expect JSON with `user` and `csrfToken`. Repeat with `http://localhost:5173/api/v1/auth/github` (after signing out, step 4).
2. Sign in with an account that is not the owner (or before adding the allowlist row): expect the redirect to `/sign-in?error=not_allowed`, and `allowlist -- list` plus `/auth/me` (401) show nothing was created for it.
3. DevTools, Application/Storage, Cookies: `__Host-dm_session` is `HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/`, no Domain; `__Host-dm_oauth` is gone after the callback.
4. After a GitHub sign-in, `node scripts/dev-compose.mjs logs api | grep github-revoke` shows `auth provider call github-revoke answered 204.`
5. Open `/api/v1/auth/me` in two tabs, then sign out in tab A from the DevTools console (`fetch("/api/v1/auth/me").then(r => r.json()).then(({csrfToken}) => fetch("/api/v1/auth/logout", {method: "POST", headers: {"Content-Type": "application/json", "X-CSRF-Token": csrfToken}, body: "{}"}))`); reloading tab B gives 401.
6. `github:resolve` (section "GitHub App spike: live run") still mints a token with exactly `contents: read` and `metadata: read`.

Paste back only statuses, the log lines named above and yes/no answers: never a cookie value, a code, a token, a secret or a client ID.

### Sign-in web page (Phase 1c PR3)

The web app at `http://localhost:5173` asks `GET /api/v1/auth/me` after the page loads. With a session it shows the app, with your display name and a **Sign out** button; without one, `/` is the [homepage](#homepage), and every other address goes to `/sign-in`, which has two plain links, "Sign in with Google" and "Sign in with GitHub" (full-page navigations to the start routes above). If the owner settings are missing (503), `/sign-in` shows "Sign-in is not configured". The `?error=` value on `/sign-in` only selects one of three fixed messages (any other value gets a generic one); the page never shows text from the address. The page never reads the session cookie (it is `HttpOnly`); the CSRF value from `/auth/me` is kept in memory only and is sent as `X-CSRF-Token` on non-GET requests, such as the sign-out `POST /api/v1/auth/logout`.

The owner tested signing in with Google and GitHub, signing out and the homepage in a private window on 2027-01-01. **Steps of the live proof**, in Chrome or Firefox at `localhost` (3 and 4 are not reported as tested):

1. Open `http://localhost:5173/`: you see the homepage. Click "Sign in", then "Sign in with Google": after the provider you land on `/` and see your display name, without reloading (this is the live-proof item "the first load after sign-in stays signed in"). Repeat with GitHub after signing out.
2. Click **Sign out**: you land on `/sign-in`; `/` is the homepage again, and the address of a project leads to `/sign-in`.
3. With a not-allowed account: you land on `/sign-in` with "This account is not allowed to use DevMirror."
4. Open `http://localhost:5173/sign-in?error=%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E`: the page shows the generic message and no alert.

### Homepage

Who is not signed in sees at `/` what DevMirror does, with a real project to try: the project page itself, with the public example `apps/web/src/home/example.json` instead of an analysis. It needs no session, database or AI. It asks the API only `GET /api/v1/auth/me`, does not wait for the answer, and keeps nothing, not in the browser either. The example has the map of the project, one request step by step and reviewed AI texts; no code, commit, address or person.

The file is made from `docs/contract/thumbify.sample.json` and `apps/web/samples/explanations.sample.json`. After a change of one of them (Ubuntu (WSL)):

```sh
cd apps/web && node make-example.ts && npx prettier --write src/home/example.json
```

Read the whole file before you commit it: everything in it is public. A production build still fails if a text of the samples is anywhere else than in this file (`check-build.ts`), and a test fails if the file is not what the script makes.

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

CI (`.github/workflows/ci.yml`) runs on every pull request and on pushes to `main`; a newer push to a pull request cancels its older run. A first job, `scope` (`scripts/ci/classify-ci-scope.mjs`), lists the pull request's changed files: if every one is under `docs/` or is a root-level `*.md` (paths that no image contains, see `.dockerignore`), only `docs-check` runs (`npm ci` and `npm run format:check`); anything else, and every push to `main`, runs the full `quality-and-images` job described here. Evidence for a change is its pull request run, then `main`'s run after the merge.

CI additionally creates throwaway PostgreSQL (one per role) and Redis password files and starts an isolated Compose project. It tests:

- the PostgreSQL roles: the exact privilege matrix, every granted right and every refusal, the role setup on a scratch server (upgrade with data, repeat runs, rotation, nothing secret in the server log), and `pg_stat_activity` showing the API and the workers as their own roles;
- PostgreSQL connectivity, migrations (apply, status check, and the migration integration tests), readiness failure and recovery, and volume persistence;
- the Redis integration tests (authenticated `PING`, `WRONGPASS` and `NOAUTH` rejection, hashed access rules, and the `noeviction`, AOF, and memory settings), the `127.0.0.1:6379` binding, and that each container receives only the secrets it needs;
- that none of the seven passwords appears in `docker inspect` output, process command lines or environment variables, or service logs;
- a Redis outage (`/ready` 503, `/health` 200), recovery without restarting the API, and Redis data surviving container recreation;
- graceful API shutdown with Redis available, with Redis stopped, and with PostgreSQL stopped while a PostgreSQL DNS lookup is pending (controlled slow DNS in the temporary API container). Each stop must log its own `received SIGTERM` and `shutdown complete in <N> ms` lines with N below 7 seconds, and `docker wait` must see exit code 0 within 7 seconds; all durations use the monotonic clock.
- the worker (Docker acceptance criteria 5, 7 and 13): on the running worker, its hardening (read-only root file system, the `/tmp` tmpfs options, no capabilities, `no-new-privileges`, user `1000:1000`, 1 GB, 1 CPU, 256 processes, a 10-second stop timeout) from `docker inspect` and, through `docker exec`, what the kernel enforces (every process's user, capabilities and `no_new_privs`, the cgroup limits, the mounts, and a write outside `/tmp` that must fail with `EROFS` while one to `/tmp` succeeds); no published port; exactly five Redis connections from the worker, all as the `worker` user (two named after the queues, three unnamed); the retry probe (two logged failures, recorded after attempt 3), the duplicate probe (processed once) and invalid probe arguments (exit 2); and the heartbeat: unhealthy within 75 seconds of Redis stopping (the heartbeat file is no longer rewritten) and healthy again within 40 seconds of Redis returning, without a restart.

These checks run as twenty-three workflow steps named `Smoke: …`, one per script in `scripts/ci/smoke/` (`01-start.sh` to `23-auth.sh`, in that order; the worker steps 13-18 start by bringing back PostgreSQL and a fresh API container, which steps 10-12 leave stopped), each sourcing `scripts/ci/smoke/lib.sh` for the shell options, the Compose command and the shared helpers. A failed step skips the rest; the `Smoke diagnostics` step then prints the Compose status, each service's state and health-check results and the last 200 log lines, before `Clean up integration services` removes the project.

Step 19 (`19-production-worker.sh`) stops the Compose worker and runs the worker from the API production image (`node apps/api/dist/worker.js`, built just before it) with the Compose worker's hardening, secrets and environment, and repeats the hardening, identity, health-check and probe checks on it; it also proves the msgpackr start guard on that image in one-off containers with no network (R11: the image sets `MSGPACKR_NATIVE_ACCELERATION_DISABLED=true`, the worker refuses to start without it or with `false`, and a refused worker never evaluated msgpackr). The cleanup step removes that container before the project. `DEVMIRROR_CI_PRODUCTION_IMAGE` is a local-only override of the image it uses (default `devmirror-api:ci`), so a local run need not retag an existing `devmirror-api:ci`; it must name an image built from the same commit's `apps/api/Dockerfile`, because the worker gets the variable only from the image. CI never sets it.

Steps 20, 21 and 22 (`20-production-worker-stop-3.sh`, `21-production-worker-stop-5.sh`, `22-production-worker-stop-4.sh`) stop that production worker with a plain `docker stop`, so its 10-second stop timeout is what is tested, in the order 3, 5, 4, with the limits in `scripts/ci/smoke/production-worker-stop.sh` (the same profiles the stop simulation tests). Each starts from a running, healthy worker with no restarts, the Compose worker stopped and an empty probe queue, and judges the time from Docker's own times (the SIGTERM line's `docker logs --timestamps` time to `.State.FinishedAt`). Stop 3 holds a probe job behind a PostgreSQL table lock past the worker's 5-second close and releases it 6.5 seconds after the SIGTERM line: exit 0, one abandonment line, `shutdown complete in <N> ms` with N from 6 to 8 seconds, the probe recorded after attempt 1 and the queue empty. Stop 5 stops Redis first: exit 0 within 5 seconds, N below 3 seconds. Stop 4 never releases the job: exit 1 at the worker's 9-second hard deadline (at least 8.5 and below 9.7 seconds, before Docker's 10-second kill), with the abandonment, `shutdown failed` and `exceeded its deadline` lines in that order and no `shutdown complete` line; 5 seconds later the container must still be stopped with no restart. Steps 20 and 21 start the worker again and wait for it to be healthy; step 22 runs last and leaves it stopped with the job active in Redis, which the cleanup step removes with the project.

`bash tests/ci/graceful-stop.test.sh` runs that per-stop verification by sourcing `scripts/ci/smoke/graceful-stop.sh`, the same file the three graceful-stop steps source (it fails if any of them stops sourcing it), against a throwaway container in passing and failing cases. It needs Docker, takes about two minutes, and is run manually; CI does not run it.

CI also runs three negative-control and simulation tests for the worker checks. `bash tests/ci/worker-graceful-stop.test.sh <worker image>` runs the stop check of steps 17 and 18 (`scripts/ci/smoke/worker-graceful-stop.sh`, dev worker stops under `tsx watch`) against simulated workers on the worker image, including one that hangs until the real `tsx watch` force-kills it, and requires each bad shutdown to fail with the expected message; it also checks the arithmetic of the 5 s window, which is judged from Docker's own times (the SIGTERM line's `docker logs --timestamps` time to `.State.FinishedAt`). `bash tests/ci/worker-graceful-stop.test.sh <production image> production` (CI: `devmirror-api:ci`) does the same for the production worker's stops 3, 4 and 5 (their limits in `scripts/ci/smoke/production-worker-stop.sh`), with plain `node` stopped by plain `docker stop`, after checking that the image's compiled files still contain every shutdown text the simulation imitates. `bash tests/ci/worker-identity.test.sh` (no Docker) feeds the identity check of step 14 (`scripts/ci/smoke/worker-identity.sh`) wrong Redis connection lists and requires each to fail with the expected message, next to the measured list as a positive control. `bash tests/ci/worker-hardening.test.sh <worker image>` runs the hardening checks of step 13 (`scripts/ci/smoke/worker-hardening.sh`) against scratch copies of the worker service with one setting changed (created, never started) and against containers of the worker image with one hardening flag changed; the unchanged copy and the fully hardened container must pass. It uses its own throwaway password files and Compose project and removes them.

It also checks that the API production image contains the compiled migration runner and its SQL directory. The CI cleanup removes only that project's services and volumes.

CI also runs `bash tests/ci/install-script-policy.test.sh` after `npm ci`. It proves that the install-script guard fails for ten weakened copies of the policy or environments (including an npm that is not exactly 11.21.3, since an older npm echoes `.npmrc` keys it does not enforce), and that `npm ci` fails with `ESTRICTALLOWSCRIPTS` for a generated scratch dependency whose `postinstall` writes a marker file (the marker must not exist). A positive control installs the same package with `--dangerously-allow-all-scripts` and requires the marker. It needs Node.js and npm 11.21.3, uses a local tarball (no registry access), and removes its temporary directory.

The Redis integration test runs only when `DEVMIRROR_RUN_REDIS_INTEGRATION=1` is set, inside the Compose `api` container, and writes only keys under its own random prefix, which it deletes afterwards; it never flushes a database.
