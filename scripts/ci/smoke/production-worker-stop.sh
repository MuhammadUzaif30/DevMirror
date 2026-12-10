# The production worker's graceful stops 3, 4 and 5: their profiles for
# stop_worker_gracefully (worker-graceful-stop.sh, sourced first), used both
# by the CI smoke steps 20, 21 and 22 (stops 3, 5 and 4, in that order) and by
# the production stop simulation (tests/ci/worker-graceful-stop.test.sh
# production), so the simulation tests exactly the steps' limits; and the
# helpers of those smoke steps, which also need lib.sh and
# production-worker.sh sourced before this file.
#
# The steps stop the production worker that step 19 started
# (devmirror-ci-prodworker). No step removes it, whatever fails: the
# diagnostics step prints it, and the always-run cleanup step removes it and
# every other devmirror-ci-prodworker* container before `compose down`.
# The variables are read by worker-graceful-stop.sh (SC2034); compose and the
# production_worker_* settings come from lib.sh and production-worker.sh
# (SC2154).
# shellcheck shell=bash disable=SC2034,SC2154

# production_stop_profile <3|4|5>: sets the stop profile of
# worker-graceful-stop.sh for one production stop. Limits from the C2a spikes
# (2026-12-09 and 2026-12-10; PROJECT_CONTEXT.md 1a.3f), never widened
# without the owner. Plain `docker stop`, so the container's StopTimeout
# (10 s) is what is tested.
production_stop_profile() {
  worker_stop_label="Production worker stop"
  worker_stop_via=docker
  worker_stop_kill_advice=""
  worker_stop_exit_min_ms=0
  worker_stop_exit_min_reason=""
  worker_stop_outcome=complete
  worker_stop_hold_release=yes
  case "$1" in
    3)
      # The active job outlives the 5 s close and is released 6500 ms after
      # the SIGTERM line, before the 3 s resource close ends at 8 s: exit 0,
      # one abandonment line, N 6000-8000 ms (the step passes those).
      worker_stop_expected_exit=0
      worker_stop_exit_limit_ms=9000
      worker_stop_exit_limit_reason="the worker's 9 s hard deadline"
      worker_stop_abandon_expected=1
      ;;
    5)
      # Redis stopped, no job: exit 0, N below 3000 ms (the step passes it).
      worker_stop_expected_exit=0
      worker_stop_exit_limit_ms=5000
      worker_stop_exit_limit_reason="with Redis stopped the worker exits about 10 ms after SIGTERM"
      worker_stop_abandon_expected=0
      ;;
    4)
      # The active job is never released, so the connections cannot close:
      # the 9 s hard deadline ends the process with exit 1 before Docker's
      # 10 s kill. Exit 137, or 9700 ms or more on GitHub, comes back to the
      # owner as a proposal before any timeout change.
      worker_stop_expected_exit=1
      worker_stop_exit_min_ms=8500
      worker_stop_exit_min_reason="the 9 s hard deadline must end the stop"
      worker_stop_exit_limit_ms=9700
      worker_stop_exit_limit_reason="Docker's 10 s SIGKILL; at 9700 ms or more bring the owner a proposal before any timeout change"
      worker_stop_kill_advice=" Bring the owner a proposal before any timeout change."
      worker_stop_abandon_expected=1
      worker_stop_outcome=deadline
      worker_stop_hold_release=never
      ;;
    *)
      echo "production_stop_profile: unknown stop ${1:-<none>}; expected 3, 4 or 5." >&2
      return 1
      ;;
  esac
}

production_stop_failed() {
  echo "::error::Production worker stop ${production_stop}: $1" >&2
}

psql_query() {
  docker exec "$postgres_container" psql -U devmirror -d devmirror -v ON_ERROR_STOP=1 -tA -c "$1"
}

# Redis reads as the worker user, all in ONE docker exec into the redis
# container (its worker password is mounted there, read-only); redis-cli
# reads the password from the file through --askpass. Only plain read
# commands the worker ACL already allows (LLEN, ZCARD, LRANGE, ZSCORE,
# EXISTS, PTTL). Prints "<command>=<reply words>" per command.
production_redis_reads() {
  docker exec -i "$redis_container" sh -c 'set -f; while read -r command; do printf "%s=" "$command"; redis-cli --no-auth-warning --user worker --askpass $command < /run/secrets/redis_worker_password | tr "\n" " " | sed "s/ $//"; echo; done'
}
production_queue_keys=(wait active delayed prioritized paused waiting-children)
# production_queue_state [job id]: sets q_active q_waiting q_delayed q_other
# (prioritized, paused and waiting-children of the analysis queue plus every
# count of the cleanup queue), q_active_ids, and for a job id q_completed
# (yes/no), q_lock (present/gone) and q_lock_pttl.
production_queue_state() {
  local job="${1:-}" commands="" queue key reply name value
  for queue in analysis cleanup; do
    for key in "${production_queue_keys[@]}"; do
      case "$key" in wait|active|paused) commands+="LLEN devmirror:bull:${queue}:${key}"$'\n' ;; *) commands+="ZCARD devmirror:bull:${queue}:${key}"$'\n' ;; esac
    done
  done
  commands+="LRANGE devmirror:bull:analysis:active 0 -1"$'\n'
  if [ -n "$job" ]; then
    commands+="ZSCORE devmirror:bull:analysis:completed ${job}"$'\n'"EXISTS devmirror:bull:analysis:${job}:lock"$'\n'"PTTL devmirror:bull:analysis:${job}:lock"$'\n'
  fi
  reply="$(production_redis_reads <<< "$commands")" || return 1
  q_active="?"; q_waiting="?"; q_delayed="?"; q_other=0; q_active_ids=""; q_completed=no; q_lock="?"; q_lock_pttl="?"
  while IFS= read -r line; do
    name="${line%%=*}" value="${line#*=}"
    case "$name" in
      "LLEN devmirror:bull:analysis:active") q_active="$value" ;;
      "LLEN devmirror:bull:analysis:wait") q_waiting="$value" ;;
      "ZCARD devmirror:bull:analysis:delayed") q_delayed="$value" ;;
      "LRANGE devmirror:bull:analysis:active 0 -1") q_active_ids="$value" ;;
      ZSCORE*) [ -n "$value" ] && q_completed=yes ;;
      EXISTS*) if [ "$value" = 0 ]; then q_lock=gone; else q_lock=present; fi ;;
      PTTL*) q_lock_pttl="$value" ;;
      LLEN*|ZCARD*)
        if [[ "$value" =~ ^[0-9]+$ ]]; then q_other=$(( q_other + value )); else q_other="?"; fi ;;
    esac
  done <<< "$reply"
  [[ "$q_active$q_waiting$q_delayed$q_other" =~ ^[0-9]+$ ]]
}
production_queue_summary() {
  echo "${q_active} active, ${q_waiting} waiting, ${q_delayed} delayed, ${q_other} other"
}

# production_stop_preconditions: PC1-PC5 (sets redis_container,
# postgres_container and compose_worker).
production_stop_preconditions() {
  local running health restarts configured expected
  if ! docker container inspect "$production_worker_container" > /dev/null 2>&1; then
    production_stop_failed "the container ${production_worker_container} does not exist; step 19 must start it and no step may remove it."
    return 1
  fi
  read -r running health restarts <<< "$(docker inspect --format '{{.State.Running}} {{.State.Health.Status}} {{.RestartCount}}' "$production_worker_container")"
  if [ "$running $health $restarts" != "true healthy 0" ]; then
    production_stop_failed "before the stop the production worker was Running=${running}, health ${health}, restarts ${restarts}; expected Running=true, healthy, 0 restarts."
    return 1
  fi
  compose_worker="$("${compose[@]}" ps --all --quiet worker)"
  running="$(docker inspect --format '{{.State.Running}}' "$compose_worker" 2> /dev/null || echo missing)"
  if [ "$running" != "false" ]; then
    production_stop_failed "the Compose worker is running (Running=${running}); it must stay stopped after step 19 so that the production worker is the only consumer of the queues."
    return 1
  fi
  configured="$(docker inspect --format '{{json .Config.Healthcheck.Test}}' "$production_worker_container")"
  expected="$(node -e 'process.stdout.write(JSON.stringify(["CMD-SHELL", "node -e \"" + process.argv[1] + "\""]))' "$worker_health_js")"
  if [ "$configured" != "$expected" ]; then
    production_stop_failed "the health-check command differs from worker_health_js in scripts/ci/smoke/worker-graceful-stop.sh; the heartbeat probe would not test the worker's own command."
    return 1
  fi
  redis_container="$("${compose[@]}" ps --quiet redis)"
  postgres_container="$("${compose[@]}" ps --quiet postgres)"
  test -n "$redis_container" && test -n "$postgres_container"
  if ! production_queue_state || [ "$q_active $q_waiting $q_delayed $q_other" != "0 0 0 0" ]; then
    production_stop_failed "precondition: the probe queue must be empty before the stop (0 active, 0 waiting, 0 delayed); found $(production_queue_summary)."
    return 1
  fi
  echo "Production worker stop ${production_stop}: preconditions hold (running, healthy, 0 restarts; Compose worker stopped; health command worker_health_js; probe queue empty)."
}

# The held job: a table lock in a separate psql session (pg_sleep(60) ends it
# on its own), as in step 18.
production_lock_application=devmirror-ci-lock
production_release_command="psql -U devmirror -d devmirror -v ON_ERROR_STOP=1 -tA -c \"SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = '${production_lock_application}';\""
production_lock_take() {
  local locks=0 started
  "${compose[@]}" exec -T --detach -e PGAPPNAME="$production_lock_application" postgres \
    psql -U devmirror -d devmirror -v ON_ERROR_STOP=1 -c "BEGIN; LOCK TABLE worker_probe_results IN ACCESS EXCLUSIVE MODE; SELECT pg_sleep(60);"
  started="$(worker_monotonic_ms)"
  while [ "$(( $(worker_monotonic_ms) - started ))" -lt 10000 ]; do
    locks="$(psql_query "SELECT count(*) FROM pg_locks l JOIN pg_stat_activity a USING (pid) WHERE a.application_name = '${production_lock_application}' AND l.mode = 'AccessExclusiveLock' AND l.granted;")"
    if [ "$locks" = "1" ]; then return 0; fi
    sleep 0.2
  done
  production_stop_failed "the lock session did not take the table lock within 10 s (granted locks: ${locks})."
  return 1
}
production_insert_waiting() {
  local waiting=0 started
  started="$(worker_monotonic_ms)"
  while [ "$(( $(worker_monotonic_ms) - started ))" -lt 20000 ]; do
    waiting="$(psql_query "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE 'INSERT INTO worker_probe_results%';")"
    if [ "$waiting" = "1" ]; then return 0; fi
    sleep 0.2
  done
  production_stop_failed "precondition: expected exactly 1 probe INSERT waiting on the table lock; found ${waiting}."
  return 1
}

# The enqueuer: a one-off container of the production image with the
# worker's hardening and runtime settings, except the restart policy (docker
# refuses it with --rm, and it would restart a failed enqueuer). It runs
# probe-cli, which waits up to 30 s for the recorded row.
production_enqueue_container() { echo "devmirror-ci-prodworker-stop-${production_stop}-enqueuer"; }
production_enqueue_start() {
  local flags=() skip=no flag
  for flag in "${production_worker_hardening[@]}"; do
    if [ "$skip" = yes ]; then skip=no; continue; fi
    if [ "$flag" = --restart ]; then skip=yes; continue; fi
    flags+=("$flag")
  done
  docker run --detach --name "$(production_enqueue_container)" --network "$production_worker_network" \
    "${flags[@]}" "${production_worker_runtime[@]}" \
    "$production_worker_image" node apps/api/dist/jobs/probe-cli.js --probe-id "$1" > /dev/null
}
# production_enqueue_finish <probe id>: waits (bounded) for the enqueuer and
# requires "recorded after attempt 1".
production_enqueue_finish() {
  local status output
  status="$(timeout 40 docker wait "$(production_enqueue_container)" 2> /dev/null || echo timeout)"
  output="$(docker logs "$(production_enqueue_container)" 2>&1 || true)"
  docker rm --force "$(production_enqueue_container)" > /dev/null 2>&1 || true
  assert_no_secrets "the stop ${production_stop} enqueuer output" "$output"
  if [ "$status" != "0" ] || ! grep -qxF "Probe $1 recorded after attempt 1." <<< "$output"; then
    production_stop_failed "the enqueuer exited ${status} without \"Probe $1 recorded after attempt 1.\"; last line: $(tail -n 1 <<< "$output")"
    return 1
  fi
}

production_worker_restart_and_wait_healthy() {
  local started
  started="$(worker_monotonic_ms)"
  docker start "$production_worker_container" > /dev/null
  production_worker_wait_healthy "$started"
}

# The EXIT trap of steps 20-22: ends the stop's triggers and background
# processes, the enqueuer and the lock session. Never removes the worker.
production_stop_cleanup() {
  worker_stop_cleanup
  docker rm --force "$(production_enqueue_container)" > /dev/null 2>&1 || true
  if [ -n "${postgres_container:-}" ]; then
    psql_query "SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE application_name = '${production_lock_application}';" > /dev/null 2>&1 || true
  fi
}
