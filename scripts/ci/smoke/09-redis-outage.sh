#!/usr/bin/env bash
# CI smoke step 09: Redis outage, AOF persistence and API reconnect.
# Run by .github/workflows/ci.yml (one workflow step per script, in
# number order); moved verbatim from the former single smoke step.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

# Redis outage: readiness fails, liveness stays up, and the API
# reconnects on its own once Redis is back (no API restart).
api_container="$("${compose[@]}" ps --quiet api)"
test -n "$api_container"
echo "DEVMIRROR_CI_API_CONTAINER=${api_container}" >> "$GITHUB_ENV"
api_started_before="$(docker inspect --format '{{.State.StartedAt}} {{.RestartCount}}' "$api_container")"
redis_cli set devmirror:ci:persistence-probe persisted
"${compose[@]}" stop redis
readiness_status="$(curl --silent --show-error --output "$RUNNER_TEMP/devmirror-readiness.json" --write-out "%{http_code}" http://127.0.0.1:5173/api/v1/ready)"
test "$readiness_status" = "503"
test "$(cat "$RUNNER_TEMP/devmirror-readiness.json")" = '{"status":"unavailable","service":"api","dependencies":{"postgres":"ok","redis":"unavailable"}}'
liveness_status="$(curl --silent --show-error --output /dev/null --write-out "%{http_code}" http://127.0.0.1:5173/api/v1/health)"
test "$liveness_status" = "200"

# Recreating the container keeps the data in the redis_data volume (AOF).
"${compose[@]}" up --detach --force-recreate --wait --wait-timeout 120 redis
test "$(redis_cli get devmirror:ci:persistence-probe)" = "persisted"
redis_cli del devmirror:ci:persistence-probe
wait_for_ready
test "$(docker inspect --format '{{.State.StartedAt}} {{.RestartCount}}' "$api_container")" = "$api_started_before"

assert_no_secrets "service logs" "$("${compose[@]}" logs --no-color)"
