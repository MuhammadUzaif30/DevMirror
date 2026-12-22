#!/usr/bin/env bash
# The PostgreSQL role setup on a throwaway server (run by step 02): upgrade of
# a database from before the roles, repeat runs, rotation and the server log
# (apps/api/tests/db-roles.integration.test.ts). The server is not part of the
# Compose project: it has its own network, no published port and no volume that
# outlives it, and logs every statement so that the test can prove that no
# password or verifier reaches the log.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

scratch_name=devmirror-ci-db-roles-scratch
scratch_image="${1:?Usage: db-roles-scratch.sh <db-roles image>}"
cleanup_scratch() {
  local exit_code=$?
  trap - EXIT
  docker rm --force --volumes "${scratch_name}-test" > /dev/null 2>&1 || true
  docker rm --force --volumes "$scratch_name" > /dev/null 2>&1 || true
  docker network rm "$scratch_name" > /dev/null 2>&1 || true
  if [[ -n "${scratch_dir:-}" && "$scratch_dir" == "$RUNNER_TEMP"/devmirror-db-roles.* ]]; then
    rm -rf -- "$scratch_dir"
  fi
  exit "$exit_code"
}
trap cleanup_scratch EXIT

scratch_dir="$(mktemp -d "$RUNNER_TEMP/devmirror-db-roles.XXXXXX")"
( umask 077; openssl rand -hex 32 > "$scratch_dir/superuser" )
chmod 644 "$scratch_dir/superuser"
docker network create "$scratch_name" > /dev/null
docker run --detach --name "$scratch_name" --network "$scratch_name" --network-alias postgres-scratch \
  -e POSTGRES_USER=devmirror -e POSTGRES_DB=devmirror -e POSTGRES_PASSWORD_FILE=/run/secrets/superuser \
  --mount "type=bind,source=$scratch_dir/superuser,target=/run/secrets/superuser,readonly" \
  postgres:18.7-bookworm postgres \
  -c logging_collector=on -c log_directory=/tmp/pglog -c log_filename=all.log \
  -c log_rotation_age=0 -c log_rotation_size=0 \
  -c log_statement=all -c log_min_duration_statement=0 -c log_min_error_statement=debug5 \
  -c log_transaction_sample_rate=1 -c debug_print_parse=on > /dev/null
# -h: the image's initialization server listens on the Unix socket only.
for _ in $(seq 1 120); do
  if docker exec "$scratch_name" pg_isready -U devmirror -h 127.0.0.1 > /dev/null 2>&1; then break; fi
  sleep 0.5
done

expect_gated_tests "database role setup (scratch server)" 12 \
  docker run --rm --name "${scratch_name}-test" --network "$scratch_name" \
  -e NO_COLOR=1 -e XDG_DATA_HOME=/tmp/vitest-data -e DEVMIRROR_RUN_DB_ROLES_SCRATCH=1 \
  -e DATABASE_URL=postgresql://devmirror@postgres-scratch:5432/devmirror \
  -e DATABASE_PASSWORD_FILE=/run/secrets/superuser \
  --mount "type=bind,source=$scratch_dir/superuser,target=/run/secrets/superuser,readonly" \
  --mount "type=bind,source=$PWD/apps,target=/workspace/apps,readonly" \
  --mount "type=bind,source=$PWD/packages,target=/workspace/packages,readonly" \
  "$scratch_image" node_modules/.bin/vitest run --configLoader runner apps/api/tests/db-roles.integration.test.ts
