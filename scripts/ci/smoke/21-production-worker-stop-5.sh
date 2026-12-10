#!/usr/bin/env bash
# CI smoke step 21: production worker graceful stop 5 (Redis stopped, no job),
# on the production worker that step 19 started. Limits:
# production_stop_profile 5 in production-worker-stop.sh. Leaves Redis and the
# worker running and healthy, and the probe queue empty.
# Run by .github/workflows/ci.yml (one workflow step per script, in
# number order).
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
source "$(dirname "${BASH_SOURCE[0]}")/worker-graceful-stop.sh"
source "$(dirname "${BASH_SOURCE[0]}")/production-worker.sh"
source "$(dirname "${BASH_SOURCE[0]}")/production-worker-stop.sh"

production_stop=5
worker_container="$production_worker_container"
trap production_stop_cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

production_stop_preconditions
production_stop_profile 5
"${compose[@]}" stop redis
redis_running="$(docker inspect --format '{{.State.Running}}' "$redis_container")"
if [ "$redis_running" != "false" ]; then
  production_stop_failed "Redis was Running=${redis_running} after compose stop redis; stop 5 needs it stopped."
  exit 1
fi

stop_worker_gracefully 5 0 3000

redis_started="$(worker_monotonic_ms)"
"${compose[@]}" start redis
while :; do
  redis_health="$(docker inspect --format '{{.State.Health.Status}}' "$redis_container")"
  redis_elapsed="$(( $(worker_monotonic_ms) - redis_started ))"
  if [ "$redis_health" = healthy ]; then break; fi
  if [ "$redis_elapsed" -ge 60000 ]; then
    production_stop_failed "Redis was not healthy within 60000 ms after compose start redis (status ${redis_health})."
    exit 1
  fi
  sleep 0.25
done
echo "Production worker stop 5: Redis healthy again ${redis_elapsed} ms after it was started (limit 60000 ms)."
production_worker_restart_and_wait_healthy
