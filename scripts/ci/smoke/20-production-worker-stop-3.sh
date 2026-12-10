#!/usr/bin/env bash
# CI smoke step 20: production worker graceful stop 3 (an active job outlives
# the worker's 5 s close and finishes before the 8 s resource deadline), on
# the production worker that step 19 started. Limits: production_stop_profile
# 3 in production-worker-stop.sh, the same the stop simulation tests.
# Leaves the worker running and healthy, the probe queue empty and the job
# completed.
# Run by .github/workflows/ci.yml (one workflow step per script, in
# number order).
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
source "$(dirname "${BASH_SOURCE[0]}")/worker-graceful-stop.sh"
source "$(dirname "${BASH_SOURCE[0]}")/production-worker.sh"
source "$(dirname "${BASH_SOURCE[0]}")/production-worker-stop.sh"

production_stop=3
worker_container="$production_worker_container"
trap production_stop_cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

production_stop_preconditions
production_stop_profile 3
worker_hold_open "$postgres_container" "$production_release_command"
production_lock_take
probe_id="ci-prodstop3-$(od -An -tx1 -N4 /dev/urandom | tr -d ' \n')"
production_enqueue_start "$probe_id"
production_insert_waiting

# Release 6500 ms after the SIGTERM line: after the 5 s close gave up on the
# job (one abandonment line), before the 3 s resource close ends at 8 s.
stop_worker_gracefully 3 6000 8000 6500 "$postgres_container" "$production_release_command" t

production_enqueue_finish "$probe_id"
attempts="$(psql_query "SELECT attempts_made FROM worker_probe_results WHERE probe_id = '${probe_id}';")"
if [ "$attempts" != "1" ]; then
  production_stop_failed "expected the probe row with attempts_made 1; got ${attempts:-no row}."
  exit 1
fi
if ! production_queue_state "probe-${probe_id}" || [ "$q_active $q_waiting $q_delayed $q_other $q_completed $q_lock" != "0 0 0 0 yes gone" ]; then
  production_stop_failed "after the stop the probe queue must be empty (0 active, 0 waiting, 0 delayed) with job probe-${probe_id} completed and its lock gone; found $(production_queue_summary); completed ${q_completed}; lock ${q_lock}."
  exit 1
fi
echo "Production worker stop 3: probe ${probe_id} recorded after attempt 1; queue empty, job completed, lock gone."
production_worker_restart_and_wait_healthy
