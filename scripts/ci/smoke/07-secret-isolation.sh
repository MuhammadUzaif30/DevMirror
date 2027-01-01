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
"${compose[@]}" exec -T api sh -c 'test -e /run/secrets/postgres_api_password && test -e /run/secrets/redis_api_password && test ! -e /run/secrets/redis_ops_password && test ! -e /run/secrets/redis_password'
# The worker password is present in redis (which hashes it) and the
# worker, and absent from every other container. Each container answers
# "present" or "absent", so a failed exec can never pass as absent.
worker_secret_state() {
  "${compose[@]}" exec -T "$1" sh -c 'if test -e /run/secrets/redis_worker_password; then echo present; else echo absent; fi'
}
for service_and_state in redis:present worker:present scanner:absent frontend:absent postgres:absent api:absent; do
  service="${service_and_state%%:*}"
  expected_state="${service_and_state#*:}"
  actual_state="$(worker_secret_state "$service")"
  if [ "$actual_state" != "$expected_state" ]; then
    echo "::error::redis_worker_password: expected ${expected_state} in the ${service} container; got: ${actual_state:-no answer}." >&2
    exit 1
  fi
done
echo "redis_worker_password: present in redis and worker; absent from scanner, frontend, postgres and api."
# The worker service itself (not only the test runs, which get it from
# vitest.config.ts) keeps msgpackr's native addon off.
"${compose[@]}" exec -T worker node --input-type=module -e 'const m = await import("msgpackr"); if (process.env.MSGPACKR_NATIVE_ACCELERATION_DISABLED !== "true" || m.isNativeAccelerationEnabled) { console.error("msgpackr native acceleration is not disabled on the worker service."); process.exit(1); }'
# The worker gets only its own Redis and PostgreSQL passwords.
"${compose[@]}" exec -T worker sh -c 'test -e /run/secrets/postgres_worker_password && test -e /run/secrets/redis_worker_password && for s in redis_password redis_api_password redis_ops_password; do test ! -e "/run/secrets/$s" || exit 1; done'

# The exact content of /run/secrets everywhere: each PostgreSQL role password
# only where it is used, and the superuser's (postgres_password) only in
# postgres and the one-shot db-roles service.
expect_secrets() {
  local service="$1" expected="$2" actual
  shift 2
  actual="$("$@" sh -c 'if [ -d /run/secrets ]; then ls -A /run/secrets || exit 1; fi; echo end' | sort | tr '\n' ' ')"
  if [ "$actual" != "$(printf '%s\n' $expected end | sort | tr '\n' ' ')" ]; then
    echo "::error::Secret isolation: ${service}: expected exactly '${expected:-none}' in /run/secrets; got '${actual:-no answer}' (\"end\" marks a complete answer)." >&2
    return 1
  fi
  echo "Secret isolation: ${service}: ${expected:-none}."
}
expect_secrets postgres "postgres_password" "${compose[@]}" exec -T postgres
expect_secrets redis "redis_api_password redis_ops_password redis_worker_password" "${compose[@]}" exec -T redis
expect_secrets api "postgres_api_password redis_api_password" "${compose[@]}" exec -T api
expect_secrets worker "postgres_worker_password redis_worker_password" "${compose[@]}" exec -T worker
expect_secrets scanner "" "${compose[@]}" exec -T scanner
expect_secrets frontend "" "${compose[@]}" exec -T frontend
expect_secrets migrate "postgres_migrator_password" "${compose[@]}" run --rm --no-deps -T migrate
expect_secrets db-roles "postgres_api_password postgres_migrator_password postgres_password postgres_worker_password" \
  "${compose[@]}" run --rm --no-deps -T db-roles

# Who is connected, as PostgreSQL sees it. The readiness request makes the
# API use its pool; a probe makes the worker process record a row (the probe
# command's own connection is closed when it returns).
wait_for_ready
expect_postgres_role "the API" "$("${compose[@]}" ps --quiet api)" devmirror_api
"${compose[@]}" exec -T worker node_modules/.bin/tsx apps/api/src/jobs/probe-cli.ts --probe-id "ci-role-$(openssl rand -hex 4)"
expect_postgres_role "the worker" "$("${compose[@]}" ps --quiet worker)" devmirror_worker

# The GitHub App is optional and CI configures none: the key secret is
# mounted nowhere (compose.github.yaml is not loaded), and the worker started
# normally and logged that GitHub is not configured.
for service in postgres redis api worker scanner frontend; do
  github_key_state="$("${compose[@]}" exec -T "$service" sh -c 'if test -e /run/secrets/github_app_private_key; then echo present; else echo absent; fi')"
  if [ "$github_key_state" != absent ]; then
    echo "::error::github_app_private_key: expected absent in the ${service} container; got: ${github_key_state:-no answer}." >&2
    exit 1
  fi
done
worker_startup_log="$("${compose[@]}" logs --no-color worker)"
if ! grep -qF "DevMirror worker: GitHub App not configured; analyses will fail with GITHUB_NOT_CONFIGURED." <<< "$worker_startup_log" \
  || grep -qF "DevMirror worker: GitHub App configured" <<< "$worker_startup_log"; then
  echo "::error::The worker did not log \"GitHub App not configured\" at startup (CI configures no GitHub App)." >&2
  exit 1
fi
echo "GitHub App: not configured; github_app_private_key absent from all six containers; the worker logged it at startup."

# The AI key is optional as well and only ever mounted into the worker
# (compose.ai.yaml, not loaded here). Without it the worker says that AI is off.
for service in postgres redis api worker scanner frontend; do
  ai_key_state="$("${compose[@]}" exec -T "$service" sh -c 'if test -e /run/secrets/ai_provider_key; then echo present; else echo absent; fi')"
  if [ "$ai_key_state" != absent ]; then
    echo "::error::ai_provider_key: expected absent in the ${service} container; got: ${ai_key_state:-no answer}." >&2
    exit 1
  fi
done
if ! grep -qF "DevMirror worker: AI is off (DEVMIRROR_AI is not on)." <<< "$worker_startup_log"; then
  echo "::error::The worker did not log that AI is off (CI turns it on nowhere)." >&2
  exit 1
fi
echo "AI: no key; ai_provider_key absent from all six containers; the worker logged that AI is off."

# The api gets source files from the worker, which has the key, over a socket
# that only these two share (PROJECT_CONTEXT.md, Section 6A). The api cannot write to its folder.
for service_and_state in api:false worker:true scanner: frontend: postgres: redis:; do
  service="${service_and_state%%:*}"
  socket_mount="$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/run/devmirror-source"}}{{.RW}}{{end}}{{end}}' "$("${compose[@]}" ps --quiet "$service")")"
  if [ "$socket_mount" != "${service_and_state#*:}" ]; then
    echo "::error::Source socket: the writable state of its folder in ${service} is '${socket_mount:-not mounted}', expected '${service_and_state#*:}' (empty: not mounted)." >&2
    exit 1
  fi
done
# The answer NOT_FOUND comes from the worker's own query as devmirror_worker.
source_answer="$("${compose[@]}" exec -T api node --import tsx --input-type=module -e '
  import { writeFileSync } from "node:fs";
  const { requestSource } = await import("/workspace/apps/api/src/source/client.ts");
  const id = "00000000-0000-4000-8000-000000000000";
  const { kind, code } = await requestSource({ userId: id, runId: id, fileId: id }, new AbortController().signal);
  let write = "written";
  try { writeFileSync("/run/devmirror-source/x", "x"); } catch (error) { write = error.code; }
  console.log(kind, code, write);
')"
if [ "$source_answer" != "error NOT_FOUND EROFS" ]; then
  echo "::error::Source socket: expected the worker's NOT_FOUND and a refused write; got: ${source_answer:-no answer}." >&2
  exit 1
fi
echo "Source socket: shared by api (read-only) and worker only; the worker answered the api."

# Neither password appears in docker inspect output or in any
# container's process command lines or environment variables.
assert_no_secrets "docker inspect" "$(docker inspect $("${compose[@]}" ps --all --quiet))"
# Processes that exit during the scan, or whose environment is not
# readable by the container user, are skipped.
for service in postgres redis api worker scanner frontend; do
  process_text="$("${compose[@]}" exec -T "$service" sh -c 'for p in /proc/[0-9]*; do tr "\0" " " < "$p/cmdline" || true; echo; tr "\0" "\n" < "$p/environ" || true; done 2>/dev/null')"
  test -n "$process_text"
  assert_no_secrets "${service} processes" "$process_text"
done
