#!/usr/bin/env bash
# CI smoke step 07: secret isolation.
# Run by .github/workflows/ci.yml (one workflow step per script, in
# number order); moved verbatim from the former single smoke step.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

# Secret isolation: each container receives only the secrets it needs.
# The ops password is only in redis; the retired redis_password nowhere.
"${compose[@]}" exec -T frontend sh -c 'for s in postgres_password redis_password redis_api_password redis_ops_password; do test ! -e "/run/secrets/$s" || exit 1; done'
"${compose[@]}" exec -T postgres sh -c 'test -e /run/secrets/postgres_password && for s in redis_password redis_api_password redis_ops_password; do test ! -e "/run/secrets/$s" || exit 1; done'
"${compose[@]}" exec -T redis sh -c 'test -e /run/secrets/redis_api_password && test -e /run/secrets/redis_ops_password && test ! -e /run/secrets/postgres_password && test ! -e /run/secrets/redis_password'
"${compose[@]}" exec -T api sh -c 'test -e /run/secrets/postgres_password && test -e /run/secrets/redis_api_password && test ! -e /run/secrets/redis_ops_password && test ! -e /run/secrets/redis_password'
# The worker password is present in redis (which hashes it) and the
# worker, and absent from every other container. Each container answers
# "present" or "absent", so a failed exec can never pass as absent.
worker_secret_state() {
  "${compose[@]}" exec -T "$1" sh -c 'if test -e /run/secrets/redis_worker_password; then echo present; else echo absent; fi'
}
for service_and_state in redis:present worker:present frontend:absent postgres:absent api:absent; do
  service="${service_and_state%%:*}"
  expected_state="${service_and_state#*:}"
  actual_state="$(worker_secret_state "$service")"
  if [ "$actual_state" != "$expected_state" ]; then
    echo "::error::redis_worker_password: expected ${expected_state} in the ${service} container; got: ${actual_state:-no answer}." >&2
    exit 1
  fi
done
echo "redis_worker_password: present in redis and worker; absent from frontend, postgres and api."
# The worker service itself (not only the test runs, which get it from
# vitest.config.ts) keeps msgpackr's native addon off.
"${compose[@]}" exec -T worker node --input-type=module -e 'const m = await import("msgpackr"); if (process.env.MSGPACKR_NATIVE_ACCELERATION_DISABLED !== "true" || m.isNativeAccelerationEnabled) { console.error("msgpackr native acceleration is not disabled on the worker service."); process.exit(1); }'
# The worker gets only its Redis password and the PostgreSQL password.
"${compose[@]}" exec -T worker sh -c 'test -e /run/secrets/postgres_password && test -e /run/secrets/redis_worker_password && for s in redis_password redis_api_password redis_ops_password; do test ! -e "/run/secrets/$s" || exit 1; done'

# The three PostgreSQL role passwords are mounted only into the one-shot
# db-roles service: into none of the running containers, and not into migrate.
for service in postgres redis api worker frontend; do
  role_secrets="$("${compose[@]}" exec -T "$service" sh -c 'for s in postgres_migrator_password postgres_api_password postgres_worker_password; do if test -e "/run/secrets/$s"; then echo present; else echo absent; fi; done' | tr '\n' ' ')"
  if [ "$role_secrets" != "absent absent absent " ]; then
    echo "::error::PostgreSQL role passwords: expected all absent in the ${service} container; got: ${role_secrets:-no answer}." >&2
    exit 1
  fi
done
one_shot_secrets() {
  "${compose[@]}" run --rm --no-deps -T "$1" ls /run/secrets | sort | tr '\n' ' '
}
test "$(one_shot_secrets db-roles)" = "postgres_api_password postgres_migrator_password postgres_password postgres_worker_password "
test "$(one_shot_secrets migrate)" = "postgres_password "

# The GitHub App is optional and CI configures none: the key secret is
# mounted nowhere (compose.github.yaml is not loaded), and the API started
# normally and logged that GitHub is not configured.
for service in postgres redis api worker frontend; do
  github_key_state="$("${compose[@]}" exec -T "$service" sh -c 'if test -e /run/secrets/github_app_private_key; then echo present; else echo absent; fi')"
  if [ "$github_key_state" != absent ]; then
    echo "::error::github_app_private_key: expected absent in the ${service} container; got: ${github_key_state:-no answer}." >&2
    exit 1
  fi
done
api_startup_log="$("${compose[@]}" logs --no-color api)"
if ! grep -qF "DevMirror API: GitHub App not configured; GitHub features are disabled." <<< "$api_startup_log" \
  || grep -qF "DevMirror API: GitHub App configured" <<< "$api_startup_log"; then
  echo "::error::The API did not log \"GitHub App not configured\" at startup (CI configures no GitHub App)." >&2
  exit 1
fi
echo "GitHub App: not configured; github_app_private_key absent from all five containers; the API logged it at startup."

# Neither password appears in docker inspect output or in any
# container's process command lines or environment variables.
assert_no_secrets "docker inspect" "$(docker inspect $("${compose[@]}" ps --all --quiet))"
# Processes that exit during the scan, or whose environment is not
# readable by the container user, are skipped.
for service in postgres redis api worker frontend; do
  process_text="$("${compose[@]}" exec -T "$service" sh -c 'for p in /proc/[0-9]*; do tr "\0" " " < "$p/cmdline" || true; echo; tr "\0" "\n" < "$p/environ" || true; done 2>/dev/null')"
  test -n "$process_text"
  assert_no_secrets "${service} processes" "$process_text"
done
