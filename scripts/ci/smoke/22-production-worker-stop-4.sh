#!/usr/bin/env bash
# CI smoke step 22: production worker graceful stop 4 (the active job is never
# released, so the connections cannot close: exit 1 at the 9 s hard
# deadline, before Docker's 10 s kill), on the production worker that step 19
# started. Limits: production_stop_profile 4 in production-worker-stop.sh.
# SIGTERM line to exit at 9700 ms or more, or exit 137: bring the owner a
# proposal before any timeout change; never widen the limit.
#
# The "shutdown failed" line is matched only through "deadline" until C2b
# fixes its doubled period; the other shutdown lines are matched whole.
#
# It runs LAST and leaves the worker stopped (exit 1, not restarted) with one
# job active and its lock in Redis, which a restarted worker would recover
# 30-60 s later. No step may be added after it without handling that state;
# the always-run cleanup step removes the container and `compose down
# --volumes` removes the job.
# Run by .github/workflows/ci.yml (one workflow step per script, in
# number order).
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
source "$(dirname "${BASH_SOURCE[0]}")/worker-graceful-stop.sh"
source "$(dirname "${BASH_SOURCE[0]}")/production-worker.sh"
source "$(dirname "${BASH_SOURCE[0]}")/production-worker-stop.sh"

production_stop=4
worker_container="$production_worker_container"
trap production_stop_cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

production_stop_preconditions
production_stop_profile 4
worker_hold_open "$postgres_container" "$production_release_command"
production_lock_take
probe_id="ci-prodstop4-$(od -An -tx1 -N4 /dev/urandom | tr -d ' \n')"
production_enqueue_start "$probe_id"
production_insert_waiting

# The heartbeat probe must finish within 4000 ms of the SIGTERM line.
stop_worker_gracefully 4 0 0 4000

failures=0
sleep 5
read -r running restarts <<< "$(docker inspect --format '{{.State.Running}} {{.RestartCount}}' "$production_worker_container")"
if [ "$running $restarts" != "false 0" ]; then
  production_stop_failed "5 s after the stop the container was Running=${running} with RestartCount=${restarts}; expected false and 0 (on-failure:3 must not restart a container that docker stop stopped)."
  failures=$((failures + 1))
fi
# The orphaned INSERT first, then the lock: released first, the lock would
# let the INSERT commit.
terminated="$(psql_query "SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE 'INSERT INTO worker_probe_results%';")"
if [ "$terminated" != "1" ]; then
  production_stop_failed "expected to terminate exactly 1 orphaned probe INSERT (its worker exited while it waited on the lock); terminated ${terminated}."
  failures=$((failures + 1))
fi
released="$(psql_query "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = '${production_lock_application}';")"
if [ "$released" != "t" ]; then
  production_stop_failed "releasing the lock session printed \"${released}\", expected \"t\"."
  failures=$((failures + 1))
fi
rows="$(psql_query "SELECT count(*) FROM worker_probe_results WHERE probe_id = '${probe_id}';")"
if [ "$rows" != "0" ]; then
  production_stop_failed "expected no row for probe ${probe_id} (the job never finished); found ${rows}."
  failures=$((failures + 1))
fi
if ! production_queue_state "probe-${probe_id}" || [ "$q_active $q_waiting $q_delayed $q_other" != "1 0 0 0" ] || [ "$q_active_ids" != "probe-${probe_id}" ]; then
  production_stop_failed "after the stop the probe queue must hold exactly this job active (active=[probe-${probe_id}]) and nothing else; found active=[${q_active_ids}], $(production_queue_summary)."
  failures=$((failures + 1))
else
  echo "Production worker stop 4: the queue holds exactly probe-${probe_id} active (lock ${q_lock}, PTTL ${q_lock_pttl} ms); everything else 0. The cleanup step removes it."
fi
docker rm --force "$(production_enqueue_container)" > /dev/null 2>&1 || true
if [ "$failures" != 0 ]; then
  production_stop_failed "${failures} check(s) after the stop failed (see above)."
  exit 1
fi
echo "Production worker stop 4: Running false, 0 restarts; orphaned INSERT terminated, lock released, no row."
