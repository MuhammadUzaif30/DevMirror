# Shared by the CI smoke steps (scripts/ci/smoke/NN-*.sh), each of which
# sources it first: shell options, the Compose command and the helpers,
# moved verbatim from the former single smoke step in
# .github/workflows/ci.yml.
set -euo pipefail

compose=(node scripts/dev-compose.mjs --project-name devmirror-ci)
ready_ok='{"status":"ok","service":"api","dependencies":{"postgres":"ok","redis":"ok"}}'

# Fails if a password file's contents appear in the given text. The
# passwords are only ever read from their files, never placed in
# this script's arguments or output.
assert_no_secrets() {
  local label="$1" text="$2"
  for secret_file in "$DEVMIRROR_POSTGRES_PASSWORD_FILE" "$DEVMIRROR_POSTGRES_MIGRATOR_PASSWORD_FILE" "$DEVMIRROR_POSTGRES_API_PASSWORD_FILE" "$DEVMIRROR_POSTGRES_WORKER_PASSWORD_FILE" "$DEVMIRROR_REDIS_API_PASSWORD_FILE" "$DEVMIRROR_REDIS_OPS_PASSWORD_FILE" "$DEVMIRROR_REDIS_WORKER_PASSWORD_FILE"; do
    if grep -qF -f "$secret_file" <<< "$text"; then
      echo "A password was found in ${label}" >&2
      return 1
    fi
  done
}

# Polls /ready until both dependencies are ok (up to 30 s).
wait_for_ready() {
  local body=""
  for _ in $(seq 1 60); do
    body="$(curl --silent http://127.0.0.1:5173/api/v1/ready || true)"
    if [ "$body" = "$ready_ok" ]; then return 0; fi
    sleep 0.5
  done
  echo "API did not become ready again; last body: ${body}" >&2
  return 1
}

# Runs redis-cli in the redis container as the given access-control
# user ($1), with the password from the named secret file ($2).
# --askpass reads it from standard input, never from an argument or
# an environment variable.
redis_cli_as() {
  "${compose[@]}" exec -T redis sh -c 'user="$1"; secret="$2"; shift 2; exec redis-cli --user "$user" --askpass "$@" < "/run/secrets/$secret"' redis-cli "$@"
}
# Operator commands run as the least-privilege ops user (never default).
redis_cli() {
  redis_cli_as ops redis_ops_password "$@"
}
# Runs a command that Redis must refuse, and checks the refusal ($2,
# an extended regex) in its output. On failure, prints only the first
# line, shortened and with any 64-digit hash masked, so neither a
# password nor an ACL hash is ever printed.
expect_redis_refused() {
  local label="$1" pattern="$2" output
  shift 2
  output="$("$@" 2>&1 || true)"
  assert_no_secrets "$label" "$output"
  if ! grep -qE -- "$pattern" <<< "$output"; then
    echo "::error::Redis ACL: expected ${label} to be refused (${pattern}); got: $(head -n 1 <<< "$output" | sed -E 's/[0-9a-f]{64}/<hash>/g' | cut -c1-120)" >&2
    return 1
  fi
  echo "Redis ACL: ${label} refused as expected (${pattern})."
}
# Positive control: runs a command that must succeed and compares its
# whole output with $2. Each refusal check below is paired with one
# in the same step, through the same path and as the same user, so a
# connection or login failure can never pass as a refusal.
expect_redis_reply() {
  local label="$1" expected="$2" output
  shift 2
  output="$("$@" 2>&1 || true)"
  assert_no_secrets "$label" "$output"
  if [ "$output" != "$expected" ]; then
    echo "::error::Redis: expected ${label} to answer ${expected}; got: $(head -n 1 <<< "$output" | sed -E 's/[0-9a-f]{64}/<hash>/g' | cut -c1-120)" >&2
    return 1
  fi
  echo "Redis: ${label} answered ${expected} (positive control)."
}
# Logs in as default with a random wrong password, sent on standard
# input (never in an argument or an environment variable).
redis_cli_wrong_password() {
  printf 'wrong-%s\n' "$(openssl rand -hex 16)" | "${compose[@]}" exec -T redis redis-cli --askpass ping
}
# expect_gated_tests <label> <minimum> <command...>: runs a gated vitest
# command that must pass, skip nothing and report at least <minimum> passed
# tests, so a test that did not run can never look like a pass.
expect_gated_tests() {
  local label="$1" minimum="$2" output passed
  shift 2
  if ! output="$("$@" 2>&1)"; then
    tail -n 60 <<< "$output" >&2
    echo "::error::${label}: the gated tests failed." >&2
    return 1
  fi
  output="$(sed -E 's/\x1b\[[0-9;]*m//g' <<< "$output")"
  passed="$(sed -nE 's/^ *Tests +([0-9]+) passed.*/\1/p' <<< "$output")"
  if grep -qiE "skipped|todo" <<< "$output" || [ "${passed:-0}" -lt "$minimum" ]; then
    tail -n 20 <<< "$output" >&2
    echo "::error::${label}: expected at least ${minimum} passed tests and none skipped; got ${passed:-0}." >&2
    return 1
  fi
  echo "${label}: ${passed} tests passed, none skipped."
}
# postgres_sessions <container>: how that container is logged in to PostgreSQL
# right now, one "<role> <is superuser>" line per distinct role.
postgres_sessions() {
  local ip
  ip="$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$1")"
  test -n "$ip"
  "${compose[@]}" exec -T postgres psql -U devmirror -d devmirror -v ON_ERROR_STOP=1 -tA \
    -c "SELECT DISTINCT a.usename || ' ' || r.rolsuper FROM pg_stat_activity a JOIN pg_roles r ON r.rolname = a.usename WHERE a.client_addr = '${ip}' ORDER BY 1;"
}
# expect_postgres_role <label> <container> <role>: the container has at least
# one connection, and every one is that role's, which is not a superuser.
expect_postgres_role() {
  local label="$1" container="$2" role="$3" sessions
  sessions="$(postgres_sessions "$container")"
  if [ "$sessions" != "${role} false" ]; then
    echo "::error::PostgreSQL role: expected ${label} to be connected only as ${role} (not a superuser); pg_stat_activity shows: $(tr '\n' ',' <<< "${sessions:-no connection}")" >&2
    return 1
  fi
  echo "PostgreSQL role: ${label} is connected only as ${role}, rolsuper=false."
}
