#!/usr/bin/env bash
# CI smoke step 11: graceful stop 2 (Redis stopped).
# Run by .github/workflows/ci.yml (one workflow step per script, in
# number order); moved verbatim from the former single smoke step.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
api_container="${DEVMIRROR_CI_API_CONTAINER:?}"
source "$(dirname "${BASH_SOURCE[0]}")/graceful-stop.sh"

"${compose[@]}" stop redis
# `compose start api` would start Redis again first (depends_on), so
# start only the API container with Docker and confirm Redis stays down.
docker start "$api_container"
test "$(docker inspect --format '{{.State.Running}}' "$("${compose[@]}" ps --all --quiet redis)")" = "false"
for _ in $(seq 1 60); do
  if curl --silent --fail http://127.0.0.1:5173/api/v1/health > /dev/null; then break; fi
  sleep 0.5
done
curl --fail --silent --show-error http://127.0.0.1:5173/api/v1/health
# The API starts without waiting for Redis and reports itself not ready.
readiness_status="$(curl --silent --show-error --output "$RUNNER_TEMP/devmirror-readiness.json" --write-out "%{http_code}" http://127.0.0.1:5173/api/v1/ready)"
test "$readiness_status" = "503"
test "$(cat "$RUNNER_TEMP/devmirror-readiness.json")" = '{"status":"unavailable","service":"api","dependencies":{"postgres":"ok","redis":"unavailable"}}'
stop_api_gracefully 2
