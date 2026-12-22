#!/usr/bin/env bash
# CI smoke step 08: PostgreSQL outage and volume persistence.
# Run by .github/workflows/ci.yml (one workflow step per script, in
# number order); moved verbatim from the former single smoke step.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

"${compose[@]}" exec -T postgres psql -U devmirror -d devmirror -v ON_ERROR_STOP=1 -c "CREATE TABLE IF NOT EXISTS phase1a2a_volume_probe (id integer PRIMARY KEY, marker text NOT NULL); INSERT INTO phase1a2a_volume_probe (id, marker) VALUES (1, 'persisted') ON CONFLICT (id) DO UPDATE SET marker = EXCLUDED.marker;"

"${compose[@]}" stop postgres

readiness_status="$(curl --silent --show-error --output "$RUNNER_TEMP/devmirror-readiness.json" --write-out "%{http_code}" http://127.0.0.1:5173/api/v1/ready)"
test "$readiness_status" = "503"
readiness_body="$(cat "$RUNNER_TEMP/devmirror-readiness.json")"
test "$readiness_body" = '{"status":"unavailable","service":"api","dependencies":{"postgres":"unavailable","redis":"ok"}}'
liveness_status="$(curl --silent --show-error --output /dev/null --write-out "%{http_code}" http://127.0.0.1:5173/api/v1/health)"
test "$liveness_status" = "200"

"${compose[@]}" up --detach --force-recreate --wait --wait-timeout 120 postgres
persisted_marker="$("${compose[@]}" exec -T postgres psql -U devmirror -d devmirror -v ON_ERROR_STOP=1 -tA -c "SELECT marker FROM phase1a2a_volume_probe WHERE id = 1;")"
test "$persisted_marker" = "persisted"
# The migration history survives on the volume as well.
"${compose[@]}" run --rm migrate npm run migrate:check

ready_after_recovery="$(curl --fail --silent --show-error http://127.0.0.1:5173/api/v1/ready)"
test "$ready_after_recovery" = "$ready_ok"
