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

# Neither password appears in docker inspect output or in any
# container's process command lines or environment variables.
assert_no_secrets "docker inspect" "$(docker inspect $("${compose[@]}" ps --quiet))"
# Processes that exit during the scan, or whose environment is not
# readable by the container user, are skipped.
for service in postgres redis api worker frontend; do
  process_text="$("${compose[@]}" exec -T "$service" sh -c 'for p in /proc/[0-9]*; do tr "\0" " " < "$p/cmdline" || true; echo; tr "\0" "\n" < "$p/environ" || true; done 2>/dev/null')"
  test -n "$process_text"
  assert_no_secrets "${service} processes" "$process_text"
done
