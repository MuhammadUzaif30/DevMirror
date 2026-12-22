#!/usr/bin/env bash
# CI smoke step 19: the production worker (proofs R1-R11). The production
# image (devmirror-api:ci, built by the "Build API production image" step
# just before this one) runs plain `node apps/api/dist/worker.js` with the
# hardening, secrets and environment of the Compose worker, on the Compose
# project's network, as the real `worker` Redis user.
# Run by .github/workflows/ci.yml (one workflow step per script, in
# number order).
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
source "$(dirname "${BASH_SOURCE[0]}")/worker-graceful-stop.sh"
source "$(dirname "${BASH_SOURCE[0]}")/worker-hardening.sh"
source "$(dirname "${BASH_SOURCE[0]}")/worker-identity.sh"
source "$(dirname "${BASH_SOURCE[0]}")/production-worker.sh"

# Only the one-off health-control container is removed on exit. The
# production worker itself is never removed here, not even when a check
# fails: the diagnostics step needs it, and the always-run cleanup step
# removes it.
cleanup_step_19() {
  docker rm --force "$production_worker_health_control_container" > /dev/null 2>&1 || true
}
trap cleanup_step_19 EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Preconditions: no production worker from an earlier run, and the image.
if docker container inspect "$production_worker_container" > /dev/null 2>&1; then
  echo "::error::Production worker: a container named ${production_worker_container} already exists before step 19; it must be started fresh." >&2
  exit 1
fi
if ! docker image inspect "$production_worker_image" > /dev/null 2>&1; then
  echo "::error::Production worker: the image ${production_worker_image} does not exist; the \"Build API production image\" step must run first." >&2
  exit 1
fi

# The Compose worker consumes the same queues as the same Redis user: it is
# stopped here and stays stopped to the end, so the production worker is the
# only consumer (R9: the identity check finds no worker connection from any
# other address).
compose_worker="$("${compose[@]}" ps --all --quiet worker)"
if [ -z "$compose_worker" ]; then
  echo "::error::Production worker: the Compose worker container does not exist; it must exist before step 19 stops it (steps 01-18 create it)." >&2
  exit 1
fi
"${compose[@]}" stop --timeout 10 worker
compose_worker_running="$(docker inspect --format '{{.State.Running}}' "$compose_worker")"
if [ "$compose_worker_running" != "false" ]; then
  echo "::error::Production worker: the Compose worker is running (Running=${compose_worker_running}); step 19 stops it so that the production worker is the only consumer of the queues." >&2
  exit 1
fi

started_ms="$(worker_monotonic_ms)"
# shellcheck disable=SC2119 # no extra docker run flags here
production_worker_start
production_worker_wait_healthy "$started_ms"

# Every check below reports all of its findings; the step fails at the end
# if any check failed.
failures=0
check() {
  local name="$1"
  shift
  if "$@"; then
    echo "Production worker: ${name}: ok."
  else
    failures=$((failures + 1))
  fi
}

# R1: the same settings as the Compose worker (an explicit field list).
check "R1 parity with the Compose worker" \
  production_worker_parity_failures "$(docker inspect "$compose_worker")" "$(docker inspect "$production_worker_container")"

# R2-R4: the worker hardening checks of step 13, unchanged (H1-H14, P1-P2).
# H14 writes into apps/api/dist, the only uid-1000 directory in the image.
check "R2 hardening configuration (H1-H10, P1)" \
  worker_hardening_config_failures "$(docker inspect "$production_worker_container")" "production worker"
check "R3 no published port (P2)" worker_ports_failures "$production_worker_container" "production worker"
worker_hardening_write_dir="$production_worker_write_dir"
check "R4 live hardening (H11-H14)" worker_hardening_live_failures "$production_worker_container" "production worker"
# R4 live control: in /workspace, which belongs to root in this image, H14
# must fail for its own reason (a refused write there would prove nothing).
expected_r4_control="::error::Worker hardening (production worker, live): /workspace belongs to uid 0, expected 1000 (a refused write would not prove a read-only file system)."
worker_hardening_write_dir=/workspace
r4_control_status=0
r4_control="$(worker_hardening_live_failures "$production_worker_container" "production worker")" || r4_control_status=$?
worker_hardening_write_dir="$production_worker_write_dir"
if [ "$r4_control_status" = 0 ] || ! grep -qxF -- "$expected_r4_control" <<< "$r4_control"; then
  echo "::error::Production worker: R4 live control: H14 in /workspace did not report \"${expected_r4_control}\" (exit ${r4_control_status})." >&2
  failures=$((failures + 1))
else
  echo "Production worker: R4 live control: H14 in /workspace fails as expected (it belongs to uid 0)."
fi

# R5 and R6: the processes and msgpackr.
check "R5/R6 processes (docker-init, node apps/api/dist/worker.js, no tsx, environment)" \
  production_worker_process_failures "$production_worker_container"
check "R6 msgpackr native acceleration off, on with the variable false (control)" \
  production_worker_msgpackr_failures "$production_worker_container"

# R7: the health command is worker_health_js (as in compose.yaml, stored as
# CMD-SHELL by docker run), and the stored command really refuses a missing
# or stale heartbeat file (one-off containers, each beside a positive control).
configured_health="$(docker inspect --format '{{json .Config.Healthcheck.Test}}' "$production_worker_container")"
expected_health="$(node -e 'process.stdout.write(JSON.stringify(["CMD-SHELL", "node -e \"" + process.argv[1] + "\""]))' "$worker_health_js")"
if [ "$configured_health" != "$expected_health" ]; then
  echo "::error::Production worker: the health-check command differs from worker_health_js in scripts/ci/smoke/worker-graceful-stop.sh; make them match." >&2
  failures=$((failures + 1))
else
  echo "Production worker: R7 health command: ok (worker_health_js, CMD-SHELL)."
fi
stored_health="$(docker inspect --format '{{index .Config.Healthcheck.Test 1}}' "$production_worker_container")"
check "R7 health control (stored command, one-off containers)" \
  production_worker_health_control_failures "$stored_health"

# R8 and R9: the Redis identity of step 14, unchanged: exactly 5 connections
# from the production worker (2 named, 3 unnamed; measured 2026-12-09, the
# same as the Compose worker), all user=worker, and none from elsewhere.
container_ip() {
  docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$1"
}
production_ip="$(container_ip "$production_worker_container")"
identity_failures=0
for sample in 1 2 3; do
  client_list="$(redis_cli client list)"
  assert_no_secrets "CLIENT LIST" "$client_list"
  if worker_identity_failures "$client_list" "$production_ip"; then
    echo "Production worker identity, sample ${sample}: ${worker_identity_expected_count} connections, all user=worker (2 named, 3 unnamed); none from elsewhere."
  else
    identity_failures=$((identity_failures + 1))
  fi
  [ "$sample" = 3 ] || sleep 1
done
[ "$identity_failures" = 0 ] || failures=$((failures + 1))
# Live controls through the same function, as in step 14.
expect_identity_refused() {
  local label="$1" ip="$2" expected="$3" output
  if output="$(worker_identity_failures "$(redis_cli client list)" "$ip")"; then
    echo "::error::Production worker identity: the check passed for ${label}; it must fail." >&2
    return 1
  fi
  if ! grep -qF -- "$expected" <<< "$output"; then
    echo "::error::Production worker identity: the check failed for ${label} for another reason than \"${expected}\": $(head -n 1 <<< "$output" | cut -c1-200)" >&2
    return 1
  fi
  echo "Production worker identity: the check fails for ${label} as expected (${expected})."
}
check "R8 identity control (frontend)" \
  expect_identity_refused "the frontend container" "$(container_ip "$("${compose[@]}" ps --quiet frontend)")" "found 0 (user=worker: 0"
check "R8 identity control (API)" \
  expect_identity_refused "the API container" "$(container_ip "$("${compose[@]}" ps --quiet api)")" "user=worker: 0; other users: api"

# R10: one probe through the compiled CLI, consumed by the production worker
# and recorded in PostgreSQL (probe-cli polls the row; it waits at most 30 s).
probe_id="ci-prod-$(openssl rand -hex 4)"
probe_status=0
probe_output="$(timeout 60 docker exec "$production_worker_container" node apps/api/dist/jobs/probe-cli.js --probe-id "$probe_id" 2>&1)" || probe_status=$?
assert_no_secrets "the production probe output" "$probe_output"
if [ "$probe_status" != "0" ] || ! grep -qxF "Probe ${probe_id} recorded after attempt 1." <<< "$probe_output"; then
  echo "::error::Production worker: probe-cli exited ${probe_status} without \"Probe ${probe_id} recorded after attempt 1.\"; last line: $(tail -n 1 <<< "$probe_output")" >&2
  failures=$((failures + 1))
else
  attempts="$("${compose[@]}" exec -T postgres psql -U devmirror -d devmirror -v ON_ERROR_STOP=1 -tA -c "SELECT attempts_made FROM worker_probe_results WHERE probe_id = '${probe_id}';")"
  if [ "$attempts" != "1" ]; then
    echo "::error::Production worker: expected the probe row ${probe_id} with attempts_made 1; got ${attempts:-no row}." >&2
    failures=$((failures + 1))
  else
    echo "Production worker: R10 probe ${probe_id} recorded after attempt 1 (row attempts_made 1)."
  fi
fi

# R12: the probe's connection stays open for 30 s; PostgreSQL sees the
# production worker as its least-privilege role only.
check "R12 PostgreSQL role" \
  expect_postgres_role "the production worker" "$production_worker_container" devmirror_worker

# R11 (C2c): the msgpackr start guard on the production image, in one-off
# containers with no network (production_worker_guard_failures): R11a the
# image sets MSGPACKR_NATIVE_ACCELERATION_DISABLED=true, R11b the worker
# refuses to start without it or with "false" (beside a control that passes),
# R11c the refused worker never evaluated msgpackr (beside a control that
# imports bullmq and shows it does).
check "R11 msgpackr start guard (image value, refusals, ordering)" production_worker_guard_failures

# The worker started once, was never restarted and is still healthy.
read -r restarts health <<< "$(docker inspect --format '{{.RestartCount}} {{.State.Health.Status}}' "$production_worker_container")"
started_lines="$(docker logs "$production_worker_container" 2>&1 | grep -c '^DevMirror worker started ' || true)"
if [ "$restarts" != "0" ] || [ "$health" != "healthy" ] || [ "$started_lines" != "1" ]; then
  echo "::error::Production worker: expected 0 restarts, healthy and 1 start line at the end of step 19; got ${restarts} restarts, ${health}, ${started_lines} start lines." >&2
  failures=$((failures + 1))
fi
assert_no_secrets "the production worker log" "$(docker logs "$production_worker_container" 2>&1)"

if [ "$failures" != 0 ]; then
  echo "::error::Production worker: ${failures} check(s) failed (see above). The container is left for the diagnostics step." >&2
  exit 1
fi
echo "Production worker: all checks passed (R1-R11)."
