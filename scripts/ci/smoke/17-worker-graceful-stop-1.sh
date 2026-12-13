#!/usr/bin/env bash
# CI smoke step 17: worker graceful stop 1 (the dev worker, idle).
# Run by .github/workflows/ci.yml (one workflow step per script, in
# number order).
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
source "$(dirname "${BASH_SOURCE[0]}")/worker-graceful-stop.sh"
# On every exit, end the stop's background processes and remove its files.
trap worker_stop_cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

worker_container="$("${compose[@]}" ps --quiet worker)"
test -n "$worker_container"
worker_health="$(docker inspect --format '{{.State.Health.Status}}' "$worker_container")"
if [ "$worker_health" != "healthy" ]; then
  echo "::error::Worker graceful stop 1: the worker was ${worker_health} before the stop, expected healthy." >&2
  exit 1
fi

# With no job running, the worker closes everything at once: N below 2000 ms
# and the exit less than 5000 ms after the SIGTERM line (10 local runs: N
# 10-15 ms, SIGTERM line to exit 39-66 ms by Docker's times). The numbers
# are defined once, in tests/ci/worker-graceful-stop.test.sh
# (dev_stop_numbers_1), which checks this call.
stop_worker_gracefully 1 0 2000
worker_start_and_wait_healthy 1
