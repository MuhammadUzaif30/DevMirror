#!/usr/bin/env bash
# CI smoke step 18: worker graceful stop 2 (the dev worker, with an active
# job that finishes inside the worker's 5 s close window).
# Run by .github/workflows/ci.yml (one workflow step per script, in
# number order).
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
source "$(dirname "${BASH_SOURCE[0]}")/worker-graceful-stop.sh"

worker_container="$("${compose[@]}" ps --quiet worker)"
test -n "$worker_container"
worker_health="$(docker inspect --format '{{.State.Health.Status}}' "$worker_container")"
if [ "$worker_health" != "healthy" ]; then
  echo "::error::Worker graceful stop 2: the worker was ${worker_health} before the stop, expected healthy." >&2
  exit 1
fi
# The health command this step runs during shutdown must be the worker's own.
configured_health="$(docker inspect --format '{{json .Config.Healthcheck.Test}}' "$worker_container")"
expected_health="$(node -e 'process.stdout.write(JSON.stringify(["CMD", "node", "-e", process.argv[1]]))' "$worker_health_js")"
if [ "$configured_health" != "$expected_health" ]; then
  echo "::error::Worker graceful stop 2: the worker's health-check command differs from worker_health_js in scripts/ci/smoke/worker-graceful-stop.sh; make them match." >&2
  exit 1
fi

# Polling queries go straight to the postgres container (docker exec): the
# Compose wrapper starts Node and Compose for each call.
psql_query() {
  docker exec "$postgres_container" psql -U devmirror -d devmirror -v ON_ERROR_STOP=1 -tA -c "$1"
}
# The job is held by a table lock taken in a separate psql session (its
# pg_sleep(60) ends the transaction on its own if nothing else does).
lock_application=devmirror-ci-lock
postgres_container="$("${compose[@]}" ps --quiet postgres)"
test -n "$postgres_container"
# The release ends the lock session; pg_terminate_backend must return exactly
# one row, t. It runs as a trigger (worker-graceful-stop.sh), opened before
# the stop, so its timing does not depend on how fast docker exec starts.
release_command="psql -U devmirror -d devmirror -v ON_ERROR_STOP=1 -tA -c \"SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = '${lock_application}';\""
# On every exit (a failed check, an error, or a cancelled job), end the
# stop's triggers and background processes, the enqueuer and the lock
# session, and remove the temporary files.
enqueue_pid=""
enqueue_container="devmirror-ci-worker-stop-2-enqueuer"
enqueue_log="$RUNNER_TEMP/devmirror-worker-stop-2-enqueue.log"
cleanup_stop_2() {
  worker_stop_cleanup
  if [ -n "$enqueue_pid" ]; then worker_kill_tree "$enqueue_pid"; fi
  docker rm --force "$enqueue_container" > /dev/null 2>&1 || true
  psql_query "SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE application_name = '${lock_application}';" > /dev/null 2>&1 || true
  rm -f -- "$enqueue_log"
}
trap cleanup_stop_2 EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# The triggers are opened first, so every later failure path has them open
# and must close them (cleanup_stop_2).
worker_hold_open "$postgres_container" "$release_command"

"${compose[@]}" exec -T --detach -e PGAPPNAME="$lock_application" postgres \
  psql -U devmirror -d devmirror -v ON_ERROR_STOP=1 -c "BEGIN; LOCK TABLE worker_probe_results IN ACCESS EXCLUSIVE MODE; SELECT pg_sleep(60);"
# Both waits below are bounded by time (monotonic), not by a number of
# polls, so a slow host cannot stretch them.
locks=0
poll_started_ms="$(worker_monotonic_ms)"
while [ "$(( $(worker_monotonic_ms) - poll_started_ms ))" -lt 10000 ]; do
  locks="$(psql_query "SELECT count(*) FROM pg_locks l JOIN pg_stat_activity a USING (pid) WHERE a.application_name = '${lock_application}' AND l.mode = 'AccessExclusiveLock' AND l.granted;")"
  if [ "$locks" = "1" ]; then break; fi
  sleep 0.2
done
if [ "$locks" != "1" ]; then
  echo "::error::Worker graceful stop 2: the lock session did not take the table lock within 10 s (granted locks: ${locks})." >&2
  exit 1
fi

# The probe is enqueued from a one-off container, so stopping the worker
# cannot end the enqueuer; it waits up to 30 s for the recorded row.
probe_id="ci-stop2-$(openssl rand -hex 4)"
"${compose[@]}" run --rm --no-deps -T --name "$enqueue_container" worker node_modules/.bin/tsx apps/api/src/jobs/probe-cli.ts --probe-id "$probe_id" > "$enqueue_log" 2>&1 &
enqueue_pid=$!

# Precondition: the worker is running the job, which waits on the lock.
waiting=0
poll_started_ms="$(worker_monotonic_ms)"
while [ "$(( $(worker_monotonic_ms) - poll_started_ms ))" -lt 20000 ]; do
  waiting="$(psql_query "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE 'INSERT INTO worker_probe_results%';")"
  if [ "$waiting" = "1" ]; then break; fi
  sleep 0.2
done
if [ "$waiting" != "1" ]; then
  echo "::error::Worker graceful stop 2: precondition: expected exactly 1 probe INSERT waiting on the table lock; found ${waiting}." >&2
  exit 1
fi

# The lock is released 3000 ms after the SIGTERM line, so the worker must
# wait for the job (N >= 2900 ms: the hold minus a stated 100 ms
# timer/rounding allowance, as the hold is timed on /proc/uptime with 10 ms
# resolution) and finish inside its 5 s close window
# (N < 5000 ms), with the exit less than 5000 ms after the SIGTERM line,
# before tsx's force-kill. The hold is 3000 ms (2000 ms before the heartbeat
# probe began to wait up to 2250 ms for the file's removal), so the probe
# finishes before the release. The numbers are defined once, in
# tests/ci/worker-graceful-stop.test.sh (dev_stop_numbers_2), which checks
# this call.
stop_worker_gracefully 2 2900 5000 3000 "$postgres_container" "$release_command" t

enqueue_status=0
wait "$enqueue_pid" || enqueue_status=$?
enqueue_pid=""
assert_no_secrets "the stop 2 enqueuer output" "$(cat "$enqueue_log")"
if [ "$enqueue_status" != "0" ] || ! grep -qxF "Probe ${probe_id} recorded after attempt 1." "$enqueue_log"; then
  echo "::error::Worker graceful stop 2: the enqueuer exited ${enqueue_status} without \"Probe ${probe_id} recorded after attempt 1.\"; last line: $(tail -n 1 "$enqueue_log")" >&2
  exit 1
fi
rm -f -- "$enqueue_log"
attempts="$(psql_query "SELECT attempts_made FROM worker_probe_results WHERE probe_id = '${probe_id}';")"
if [ "$attempts" != "1" ]; then
  echo "::error::Worker graceful stop 2: expected the probe row with attempts_made 1; got ${attempts:-no row}." >&2
  exit 1
fi
echo "Worker graceful stop 2: probe ${probe_id} was recorded after attempt 1 (the job held during shutdown finished)."
worker_start_and_wait_healthy 2
