#!/usr/bin/env bash
# CI smoke step 15: worker probe flows (Docker acceptance criterion 5):
# retry with its failure path, duplicate, and invalid arguments (proofs
# Q1-Q3). Step 03 already checks one plain probe end to end.
# Run by .github/workflows/ci.yml (one workflow step per script, in
# number order).
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

# Each probe is enqueued inside the worker container as the worker user
# (npm is never run there), consumed by the running worker and recorded in
# PostgreSQL. Random probe IDs keep a re-run on the same database honest.
worker_container="$("${compose[@]}" ps --quiet worker)"
test -n "$worker_container"
suffix="$(openssl rand -hex 4)"
probe_cli() {
  "${compose[@]}" exec -T worker node_modules/.bin/tsx apps/api/src/jobs/probe-cli.ts "$@"
}
recorded_attempts() {
  "${compose[@]}" exec -T postgres psql -U devmirror -d devmirror -v ON_ERROR_STOP=1 -tA -c "SELECT attempts_made FROM worker_probe_results WHERE probe_id = '$1';"
}
worker_log_lines() {
  docker logs "$worker_container" 2>&1
}

# Q1: retry. The first two attempts fail on purpose; the third is recorded.
# The worker logs exactly one failure line for each failed attempt (the
# failure path), and nothing for a third failure.
retry_id="ci-retry-${suffix}"
boundary="$(worker_log_lines | wc -l)"
probe_cli --probe-id "$retry_id" --fail-attempts 2
attempts="$(recorded_attempts "$retry_id")"
if [ "$attempts" != "3" ]; then
  echo "::error::Retry probe: expected attempts_made 3, got ${attempts:-no row}." >&2
  exit 1
fi
window="$(worker_log_lines | tail -n "+$(( boundary + 1 ))")"
failure_counts=""
for attempt in 1 2 3; do
  failure_counts="${failure_counts}${failure_counts:+,}$(grep -cxF "DevMirror worker: job analysis/probe-${retry_id} failed (attempt ${attempt}, Error)." <<< "$window" || true)"
done
if [ "$failure_counts" != "1,1,0" ]; then
  echo "::error::Retry probe: expected exactly one \"failed (attempt N, Error).\" line for N=1 and N=2 and none for N=3; found ${failure_counts}." >&2
  exit 1
fi
echo "Retry probe ${retry_id}: attempts 1 and 2 failed and were logged once each; attempt 3 was recorded."

# Q2: duplicate. Adding the same probe again returns the same job and does
# not process it again: the job's finishedOn and attemptsMade (atm) are
# unchanged. (A row count would prove nothing: probe_id is the primary key.)
duplicate_id="ci-dup-${suffix}"
job_state() {
  redis_cli_as worker redis_worker_password hmget "devmirror:bull:analysis:probe-${duplicate_id}" finishedOn atm | tr '\n' ' '
}
first_output="$(probe_cli --probe-id "$duplicate_id")"
state_before="$(job_state)"
if ! [[ "$state_before" =~ ^[0-9]{13}\ 1\ $ ]]; then
  echo "::error::Duplicate probe: after the first run the job should be finished after one attempt; got finishedOn and attemptsMade: ${state_before}." >&2
  exit 1
fi
second_output="$(probe_cli --probe-id "$duplicate_id")"
state_after="$(job_state)"
expected_line="Probe ${duplicate_id} enqueued as job probe-${duplicate_id}."
for output in "$first_output" "$second_output"; do
  if [ "$(grep -cxF "$expected_line" <<< "$output")" != "1" ]; then
    echo "::error::Duplicate probe: expected \"${expected_line}\" from both runs; got: $(head -n 1 <<< "$output")" >&2
    exit 1
  fi
done
if [ "$state_after" != "$state_before" ]; then
  read -r finished_before attempts_before <<< "$state_before"
  read -r finished_after attempts_after <<< "$state_after"
  echo "::error::Duplicate probe: the job was processed again (finishedOn ${finished_before} -> ${finished_after:-none}, attemptsMade ${attempts_before} -> ${attempts_after:-none})." >&2
  exit 1
fi
test "$(recorded_attempts "$duplicate_id")" = "1"
echo "Duplicate probe ${duplicate_id}: both runs returned job probe-${duplicate_id}; it was processed once."

# Q3: invalid arguments are refused with exit code 2 and the usage text
# (the valid runs above are the positive control through the same command).
set +e
usage_output="$(probe_cli --fail-attempts 9 2>&1)"
usage_status=$?
set -e
if [ "$usage_status" != "2" ] || ! [[ "$(head -n 1 <<< "$usage_output")" == "Usage: probe-cli "* ]]; then
  echo "::error::Probe arguments: expected exit 2 with \"Usage: probe-cli\", got exit ${usage_status}: $(head -n 1 <<< "$usage_output")" >&2
  exit 1
fi
echo "Probe arguments: --fail-attempts 9 was refused with exit code 2 and the usage text."
