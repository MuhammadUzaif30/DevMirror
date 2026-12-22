#!/usr/bin/env bash
# Stop simulation for the worker graceful-stop verification: the dev suite
# for CI smoke steps 17 and 18 (the dev worker's stops 1 and 2), the
# production suite for the production worker's stops 3, 4 and 5 (their
# profiles in scripts/ci/smoke/production-worker-stop.sh).
#
# Sources scripts/ci/smoke/worker-graceful-stop.sh, the same file steps 17
# and 18 source, and runs stop_worker_gracefully against throwaway containers
# that imitate the worker's shutdown in different ways. Each case must pass or
# fail as expected, and fail for the intended reason. The containers use the
# worker's own image, so the force-kill case runs the real `tsx watch` that
# the Compose worker runs.
#
# Usage: bash tests/ci/worker-graceful-stop.test.sh <worker image>
#   (CI: devmirror-ci-worker, after the smoke steps built it), or
#   bash tests/ci/worker-graceful-stop.test.sh <production image> production
#   (CI: devmirror-api:ci). The production suite first checks that the
#   production image's compiled files still contain every text the imitation
#   logs, then runs 17 stops: plain node under --init with StopTimeout 10, as
#   the production worker, stopped with plain `docker stop`. Needs Docker.
# It creates one container at a time, named devmirror-workerstop-sim-<pid>,
# and a temporary directory, and removes both. It touches no other
# container, volume or network.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
image="${1:?Usage: bash tests/ci/worker-graceful-stop.test.sh <worker image> [dev|production]}"
# dev (default): the dev worker's stops 1 and 2 on the worker image (steps 17
# and 18). production: the production worker's stops 3, 4 and 5 on the
# production image (CI: devmirror-api:ci), as smoke steps 20, 21 and 22 run them.
suite="${2:-dev}"
case "$suite" in dev|production) ;; *) echo "Unknown suite ${suite}; expected dev or production." >&2; exit 2 ;; esac
command docker image inspect "$image" > /dev/null
verification="$repo_root/scripts/ci/smoke/worker-graceful-stop.sh"

# The real verification, not a copy: both worker stop steps must source it.
for step in 17-worker-graceful-stop-1.sh 18-worker-graceful-stop-2.sh; do
  if ! grep -qxF 'source "$(dirname "${BASH_SOURCE[0]}")/worker-graceful-stop.sh"' "$repo_root/scripts/ci/smoke/$step"; then
    echo "scripts/ci/smoke/${step} does not source worker-graceful-stop.sh" >&2
    exit 1
  fi
done
# shellcheck source=scripts/ci/smoke/worker-graceful-stop.sh
source "$verification"
echo "Loaded the worker graceful-stop verification ($(wc -l < "$verification") lines); image ${image}"

worker_container="devmirror-workerstop-sim-$$"
sim_dir="$(mktemp -d)"
RUNNER_TEMP="$sim_dir/runner"
mkdir "$RUNNER_TEMP"
export RUNNER_TEMP
cleanup() {
  worker_stop_cleanup
  command docker rm --force "$worker_container" > /dev/null 2>&1 || true
  rm -rf -- "$sim_dir"
}
trap cleanup EXIT

# The steps stop the worker with `compose stop --timeout 10 worker`.
sim_compose() {
  [ "$*" = "stop --timeout 10 worker" ] || { echo "unexpected compose call: $*" >&2; return 1; }
  command docker stop --timeout 10 "$worker_container" > /dev/null
}
compose=(sim_compose)

# The imitation worker. It writes the heartbeat file every second while it
# runs; its behaviour on SIGTERM is read from /tmp/mode, which persists
# across stop and start of the same container. On SIGTERM it stops writing
# and removes the file at once, or <ms> later if /tmp/heartbeat-removal
# holds <ms> (as the real worker does after an in-flight check); in mode
# heartbeat-kept it keeps writing and never removes it.
cat > "$sim_dir/worker.cjs" << 'SIM'
const fs = require("node:fs");
const mode = () => { try { return fs.readFileSync("/tmp/mode", "utf8").trim(); } catch { return "normal"; } };
const log = (line) => process.stdout.write(line + "\n");
const heartbeatFile = "/tmp/devmirror-worker/heartbeat";
fs.mkdirSync("/tmp/devmirror-worker", { recursive: true });
let beating = true;
const beat = () => { if (beating) fs.writeFileSync(heartbeatFile, String(Date.now())); };
beat();
setInterval(beat, 1000);
const stopBeating = () => { beating = false; fs.rmSync(heartbeatFile, { force: true }); };
const removalDelay = () => { try { return Number(fs.readFileSync("/tmp/heartbeat-removal", "utf8").trim()); } catch { return 0; } };
const stopBeatingAfterDelay = () => { const delay = removalDelay(); beating = false; if (delay > 0) setTimeout(stopBeating, delay); else stopBeating(); };
const elapsed = (started) => Number((process.hrtime.bigint() - started) / 1000000n);
const complete = (started) => "DevMirror worker shutdown complete in " + elapsed(started) + " ms";
const sigterm = "DevMirror worker received SIGTERM; shutting down.";
process.on("SIGTERM", () => {
  const started = process.hrtime.bigint();
  const m = mode();
  if (m === "complete-first") { stopBeating(); log("DevMirror worker shutdown complete in 4 ms"); log(sigterm); process.exit(0); }
  log(sigterm);
  if (m !== "heartbeat-kept") stopBeatingAfterDelay();
  if (m === "normal") setTimeout(() => { log(complete(started)); process.exit(0); }, 30);
  else if (m.startsWith("logged:")) { log("DevMirror worker shutdown complete in " + m.slice(7) + " ms"); process.exit(0); }
  else if (m.startsWith("held-logged:")) {
    // Waits for the release like "held", then logs the given N (boundary cases of stop 2).
    const poll = setInterval(() => {
      if (fs.existsSync("/tmp/released")) { clearInterval(poll); log("DevMirror worker shutdown complete in " + m.slice(12) + " ms"); process.exit(0); }
    }, 20);
  }
  else if (m === "no-complete") process.exit(0);
  else if (m === "slow") setTimeout(() => { log(complete(started)); process.exit(0); }, 5200);
  else if (m === "hang") { log(complete(started)); setTimeout(() => process.exit(0), 5500); }
  else if (m === "twice") { log(complete(started)); log(complete(started)); process.exit(0); }
  else if (m === "held" || m === "heartbeat-kept") {
    const poll = setInterval(() => {
      if (fs.existsSync("/tmp/released")) { clearInterval(poll); log(complete(started)); process.exit(0); }
    }, 20);
  }
  else if (m.startsWith("prod-")) {
    // The production worker's shutdown lines; the worker logs the
    // abandonment, failed and deadline lines on stderr (console.error).
    const err = (line) => process.stderr.write(line + "\n");
    const abandon = "DevMirror worker: the active job did not finish within 5000 ms; the stalled-job check returns it to the queue or fails it.";
    const failed = (end = ".") => "DevMirror worker shutdown failed: Database and Redis connections did not close before the deadline" + end;
    const exceeded = "DevMirror worker shutdown exceeded its deadline; exiting.";
    const at = (ms, f) => setTimeout(f, ms);
    if (m === "prod-held") at(5000, () => { err(abandon); const poll = setInterval(() => { if (fs.existsSync("/tmp/released")) { clearInterval(poll); log(complete(started)); process.exit(0); } }, 20); });
    else if (m === "prod-deadline" || m === "prod-deadline-doubled" || m === "prod-deadline-complete") {
      at(5000, () => err(abandon));
      at(8000, () => { err(failed(m === "prod-deadline-doubled" ? ".." : ".")); if (m === "prod-deadline-complete") log(complete(started)); });
      at(9000, () => { err(exceeded); process.exit(1); });
    }
    else if (m === "prod-failed-exit") { at(5000, () => err(abandon)); at(8000, () => { err(failed()); process.exit(1); }); }
    else if (m === "prod-no-failed") { at(5000, () => err(abandon)); at(9000, () => { err(exceeded); process.exit(1); }); }
    else if (m === "prod-exceeded-first") { at(5000, () => err(abandon)); at(8000, () => err(exceeded)); at(8800, () => err(failed())); at(9000, () => process.exit(1)); }
    else if (m === "prod-late") { at(5000, () => err(abandon)); at(8000, () => err(failed())); at(9750, () => { err(exceeded); process.exit(1); }); }
    else if (m === "prod-hang-9200") { log(complete(started)); at(9200, () => process.exit(0)); }
    else { log("unknown mode " + m); process.exit(2); }
  }
  else if (m === "ignore") { /* keeps running: Docker (plain node) or tsx (tsx watch) kills it */ }
  else { log("unknown mode " + m); process.exit(2); }
});
log("DevMirror worker started (simulation).");
SIM
chmod 755 "$sim_dir"
chmod 644 "$sim_dir/worker.cjs"

wait_running() {
  local _
  for _ in $(seq 1 100); do
    if [ "$(command docker inspect --format '{{.State.Running}}' "$worker_container")" = "true" ] &&
      [ "$(command docker logs "$worker_container" 2>&1 | grep -cxF "DevMirror worker started (simulation).")" = "$1" ]; then
      return 0
    fi
    sleep 0.1
  done
  echo "The simulated worker did not start." >&2
  return 1
}
# --init, as in compose.yaml: node (or tsx) is not PID 1. "node" runs the
# imitation directly (Docker kills it at 10 s); "tsx" runs it under the real
# `tsx watch` of the worker image, as the Compose worker does.
start_worker() {
  local runner="$1"
  command docker rm --force "$worker_container" > /dev/null 2>&1 || true
  if [ "$runner" = "tsx" ]; then
    command docker run --detach --init --name "$worker_container" --network none -v "$sim_dir/worker.cjs:/sim/worker.cjs:ro" \
      --entrypoint /workspace/node_modules/.bin/tsx "$image" watch /sim/worker.cjs > /dev/null
  else
    command docker run --detach --init --name "$worker_container" --network none -v "$sim_dir/worker.cjs:/sim/worker.cjs:ro" \
      --entrypoint node "$image" /sim/worker.cjs > /dev/null
  fi
  wait_running 1
}
restart_worker() {
  command docker start "$worker_container" > /dev/null
  wait_running "$1"
}
# set_mode <mode> [<heartbeat removal delay ms>]
set_mode() {
  command docker exec "$worker_container" sh -c "rm -f /tmp/released /tmp/heartbeat-removal; printf '%s\n' '$1' > /tmp/mode; if [ -n '${2:-}' ]; then printf '%s\n' '${2:-}' > /tmp/heartbeat-removal; fi"
}

# set_mode_spec <mode>[+<heartbeat removal delay ms>]
set_mode_spec() {
  if [[ "$1" == *+* ]]; then set_mode "${1%%+*}" "${1#*+}"; else set_mode "$1"; fi
}
# message_matches <expected> <output>: the expected text appears in the
# output; "re:<ERE>" matches an extended regular expression instead (for
# messages that contain a measured time).
message_matches() {
  if [[ "$1" == re:* ]]; then grep -qE -- "${1#re:}" <<< "$2"; else grep -qF -- "$1" <<< "$2"; fi
}
# The heartbeat-file failure messages (worker-graceful-stop.sh), with the
# measured wait as any number.
heartbeat_present_message="re:the heartbeat file /tmp/devmirror-worker/heartbeat was present [0-9]+ ms after the heartbeat probe started \\(the probe waits up to ${worker_heartbeat_removal_bound_ms} ms: HEARTBEAT_PING_TIMEOUT_MS 2000 ms \\+ a stated 250 ms allowance\\); it must be removed when shutdown starts\\."

# The release for the held cases: the imitation finishes its "job".
sim_release="touch /tmp/released && echo released"

passed=0
failed=0

if [ "$suite" = production ]; then
  # The real profiles, the ones smoke steps 20, 21 and 22 use.
  # shellcheck source=scripts/ci/smoke/production-worker-stop.sh
  source "$repo_root/scripts/ci/smoke/production-worker-stop.sh"
  # The stop numbers (<stop> <N minimum> <N limit> [<hold ms>]), defined once:
  # the simulation below runs them, and each production stop step must call
  # stop_worker_gracefully exactly once with them (stop 3 then with its real
  # release arguments, the simulation with its own).
  production_stop_numbers_3="3 6000 8000 6500"
  production_stop_numbers_4="4 0 0 4000"
  production_stop_numbers_5="5 0 3000"
  production_stop_steps=(
    "20-production-worker-stop-3.sh|stop_worker_gracefully ${production_stop_numbers_3} \"\$postgres_container\" \"\$production_release_command\" t"
    "21-production-worker-stop-5.sh|stop_worker_gracefully ${production_stop_numbers_5}"
    "22-production-worker-stop-4.sh|stop_worker_gracefully ${production_stop_numbers_4}"
  )
  # The production stop steps must use these same profiles, checks and numbers.
  for entry in "${production_stop_steps[@]}"; do
    step="${entry%%|*}" call="${entry#*|}"
    for sourced in worker-graceful-stop.sh production-worker-stop.sh; do
      if ! grep -qxF "source \"\$(dirname \"\${BASH_SOURCE[0]}\")/${sourced}\"" "$repo_root/scripts/ci/smoke/$step"; then
        echo "::error::Production stop simulation: scripts/ci/smoke/${step} does not source ${sourced}, so the simulation would not test its limits." >&2
        exit 1
      fi
    done
    calls="$(grep -E '^[^#]*stop_worker_gracefully' "$repo_root/scripts/ci/smoke/$step" || true)"
    if [ "$calls" != "$call" ]; then
      echo "::error::Production stop simulation: scripts/ci/smoke/${step} must call stop_worker_gracefully exactly once, as '${call}' (the numbers the simulation tests); found: '$(tr '\n' '|' <<< "$calls" | sed 's/|$//')'." >&2
      exit 1
    fi
  done

  # The simulated lines must still be the real worker's: the fixed texts the
  # imitation logs must be in the production image's compiled files (the
  # label and the 5000 are joined at run time; smoke steps 20-22 check whole
  # lines on the real worker). The failed line's single final period comes
  # from the handler's endsWith(".") check.
  production_text_checks=(
    "apps/api/dist/jobs/worker-lifecycle.js|the active job did not finish within "
    "apps/api/dist/jobs/worker-lifecycle.js|Database and Redis connections did not close before the deadline."
    "apps/api/dist/server-lifecycle.js| received "
    "apps/api/dist/server-lifecycle.js| shutdown complete in "
    "apps/api/dist/server-lifecycle.js| shutdown failed: "
    "apps/api/dist/server-lifecycle.js|endsWith(\".\") ? \"\" : \".\""
    "apps/api/dist/server-lifecycle.js| shutdown exceeded its deadline; exiting."
  )
  text_failures=0
  for check in "${production_text_checks[@]}"; do
    file="${check%%|*}" text="${check#*|}"
    compiled="$(command docker run --rm --network none --entrypoint cat "$image" "/workspace/$file" 2> /dev/null || true)"
    if ! grep -qF -- "$text" <<< "$compiled"; then
      echo "::error::Production stop simulation: the production image's ${file} does not contain \"${text}\"; the simulated lines would no longer match the real worker's." >&2
      text_failures=$((text_failures + 1))
    fi
  done
  if [ "$text_failures" != 0 ]; then exit 1; fi
  echo "The production image's compiled files contain every text the simulation imitates (${#production_text_checks[@]} checks)."

  # Plain node under --init with StopTimeout 10, as the production worker.
  start_production_worker() {
    command docker rm --force "$worker_container" > /dev/null 2>&1 || true
    command docker run --detach --init --stop-timeout 10 --name "$worker_container" --network none -v "$sim_dir/worker.cjs:/sim/worker.cjs:ro" \
      --entrypoint node "$image" /sim/worker.cjs > /dev/null
    wait_running 1
  }
  # prod_case <description> <profile> <mode> <pass|fail> <message or ""> <stop_worker_gracefully arguments...>
  prod_case() {
    local description="$1" profile="$2" mode="$3" expected="$4" expected_message="$5" output status got verdict
    shift 5
    start_production_worker
    set_mode_spec "$mode"
    set +e
    output="$(
      set -euo pipefail
      production_stop_profile "$profile"
      stop_worker_gracefully "$@" 2>&1
    )"
    status=$?
    set -e
    got=pass
    [ "$status" -eq 0 ] || got=fail
    verdict=OK
    if [ "$got" != "$expected" ]; then
      verdict=UNEXPECTED
    elif [ "$expected" = fail ] && [ -z "$expected_message" ]; then
      verdict="UNEXPECTED (no expected message given)"
    elif [ -n "$expected_message" ] && ! message_matches "$expected_message" "$output"; then
      verdict="UNEXPECTED (wrong reason)"
    fi
    if [ "$verdict" = "OK" ]; then passed=$((passed + 1)); else failed=$((failed + 1)); fi
    printf '[%s] production %s: expected %s, got %s\n' "$verdict" "$description" "$expected" "$got"
    awk '{ print "      " $0 }' <<< "$output" | cut -c1-300
  }
  # From the one definition above (word splitting intended).
  # shellcheck disable=SC2206
  stop3=(${production_stop_numbers_3} "$worker_container" "$sim_release" released)
  # shellcheck disable=SC2206
  stop4=(${production_stop_numbers_4})
  # shellcheck disable=SC2206
  stop5=(${production_stop_numbers_5})
  prod_case "stop 3: abandonment at 5 s, released at 6.5 s, then complete" 3 prod-held pass "" "${stop3[@]}"
  prod_case "stop 3: heartbeat file removed 1500 ms after SIGTERM (within the 2250 ms bound)" 3 prod-held+1500 pass "" "${stop3[@]}"
  prod_case "stop 3: heartbeat file removed 2600 ms after SIGTERM (beyond the 2250 ms bound)" 3 prod-held+2600 fail \
    "$heartbeat_present_message" "${stop3[@]}"
  prod_case "stop 3: heartbeat file kept during shutdown" 3 heartbeat-kept fail \
    "$heartbeat_present_message" "${stop3[@]}"
  prod_case "stop 4: heartbeat file removed 1500 ms after SIGTERM (within the 2250 ms bound)" 4 prod-deadline+1500 pass "" "${stop4[@]}"
  prod_case "stop 4: abandonment, failed, deadline, exit 1" 4 prod-deadline pass "" "${stop4[@]}"
  prod_case "stop 4: failed line with a doubled period (before C2b)" 4 prod-deadline-doubled fail \
    'expected exactly one "DevMirror worker shutdown failed: Database and Redis connections did not close before the deadline." line after the stop began; found 0 (shutdown failed lines: 1).' "${stop4[@]}"
  prod_case "stop 5: complete at once" 5 normal pass "" "${stop5[@]}"
  prod_case "stop 3: the job finishes inside the close (no abandonment)" 3 held fail \
    'expected exactly one "DevMirror worker: the active job did not finish within 5000 ms; the stalled-job check returns it to the queue or fails it." line after the stop began; found 0.' "${stop3[@]}"
  prod_case "stop 3: on the deadline path (exit 1)" 3 prod-deadline fail \
    "docker wait reported exit code 1, not 0 (137 means Docker killed it)." "${stop3[@]}"
  prod_case "stop 4: exits at 8 s right after the failed line" 4 prod-failed-exit fail \
    "expected at least 8500 ms (the 9 s hard deadline must end the stop)." "${stop4[@]}"
  prod_case "stop 4: ignores SIGTERM, Docker kills it at 10 s (137)" 4 ignore fail \
    "docker wait reported exit code 137, not 1 (137 means Docker killed it). Bring the owner a proposal before any timeout change." "${stop4[@]}"
  prod_case "stop 4: no failed line" 4 prod-no-failed fail \
    'expected exactly one "DevMirror worker shutdown failed: Database and Redis connections did not close before the deadline." line after the stop began; found 0 (shutdown failed lines: 0).' "${stop4[@]}"
  prod_case "stop 4: also logs shutdown complete" 4 prod-deadline-complete fail \
    'expected no "DevMirror worker shutdown complete in <N> ms" line on the deadline path; found 1.' "${stop4[@]}"
  prod_case "stop 4: deadline line before the failed line" 4 prod-exceeded-first fail \
    "the shutdown lines were not in the order SIGTERM, abandonment, shutdown failed, exceeded its deadline" "${stop4[@]}"
  prod_case "stop 4: exits at 9.75 s" 4 prod-late fail \
    "not within 9700 ms (Docker's 10 s SIGKILL; at 9700 ms or more bring the owner a proposal before any timeout change)." "${stop4[@]}"
  prod_case "stop 5: exits at 9.2 s after logging complete" 5 prod-hang-9200 fail \
    "not within 5000 ms (with Redis stopped the worker exits about 10 ms after SIGTERM)." "${stop5[@]}"
  echo "=== ${passed} as expected, ${failed} unexpected"
  [ "$failed" -eq 0 ]
  exit
fi

# The 5 s window is computed from two Docker times (worker_elapsed_ms): each
# is converted to epoch nanoseconds, never subtracted as HH:MM:SS.
# ts_case <description> <from> <to> <expected ms, or "error">
ts_case() {
  local got verdict=OK
  got="$(worker_elapsed_ms "$2" "$3")" || got=error
  if [ "$got" != "$4" ]; then verdict=UNEXPECTED; fi
  if [ "$verdict" = "OK" ]; then passed=$((passed + 1)); else failed=$((failed + 1)); fi
  printf '[%s] time arithmetic, %s: expected %s, got %s\n' "$verdict" "$1" "$4" "$got"
}
ts_case "same second" 2026-12-08T18:29:02.845172437Z 2026-12-08T18:29:02.903172437Z 58
ts_case "minute boundary (59.9 -> 00.1)" 2026-12-08T18:29:59.9Z 2026-12-08T18:30:00.1Z 200
ts_case "hour boundary" 2026-12-08T18:59:59.95Z 2026-12-08T19:00:00.05Z 100
ts_case "day, month and year boundary" 2026-12-31T23:59:59.9Z 2027-01-01T00:00:00.1Z 200
ts_case "leap day (Feb 28 -> Feb 29)" 2028-02-28T23:59:59.9Z 2028-02-29T00:00:00.1Z 200
ts_case "end of a leap February (Feb 29 -> Mar 1)" 2028-02-29T23:59:59.9Z 2028-03-01T00:00:00.1Z 200
ts_case "no leap day in 2100 (Feb 28 -> Mar 1)" 2100-02-28T23:59:59.9Z 2100-03-01T00:00:00.1Z 200
ts_case "short fraction is tenths, not nanoseconds (.5 -> .500000001)" 2026-12-08T18:29:00.5Z 2026-12-08T18:29:00.500000001Z 1
ts_case "rounded up: 4999.000001 ms counts as 5000" 2026-12-08T18:29:00.999999999Z 2026-12-08T18:29:05.999Z 5000
ts_case "exactly 4999 ms" 2026-12-08T18:29:00Z 2026-12-08T18:29:04.999Z 4999
ts_case "a measured stop 2 (2198.349098 ms)" 2026-12-08T18:29:24.005631723Z 2026-12-08T18:29:26.203980821Z 2199
ts_case "exit before the SIGTERM line" 2026-12-08T18:29:26Z 2026-12-08T18:29:24Z error
ts_case "not UTC (+01:00)" 2026-12-08T18:29:24+01:00 2026-12-08T18:29:26Z error
ts_case "not a time" "" 2026-12-08T18:29:26Z error

# run_stop <description> <pass|fail> <message or ""> <stop_worker_gracefully arguments...>
run_stop() {
  local description="$1" expected="$2" expected_message="$3" output status got verdict
  shift 3
  set +e
  output="$(
    set -euo pipefail
    stop_worker_gracefully "$@" 2>&1
  )"
  status=$?
  set -e
  got=pass
  [ "$status" -eq 0 ] || got=fail
  verdict=OK
  if [ "$got" != "$expected" ]; then
    verdict=UNEXPECTED
  elif [ "$expected" = fail ] && [ -z "$expected_message" ]; then
    verdict="UNEXPECTED (no expected message given)"
  elif [ -n "$expected_message" ] && ! message_matches "$expected_message" "$output"; then
    verdict="UNEXPECTED (wrong reason)"
  fi
  if [ "$verdict" = "OK" ]; then passed=$((passed + 1)); else failed=$((failed + 1)); fi
  printf '[%s] %s: expected %s, got %s\n' "$verdict" "$description" "$expected" "$got"
  sed 's/^/      /' <<< "$output" | cut -c1-260
}
# The dev stop numbers (<stop> <N minimum> <N limit> [<hold ms>]), defined
# once: the simulation below runs them, and steps 17 and 18 must call
# stop_worker_gracefully exactly once with them. Stop 2 holds its job
# 3000 ms, so the heartbeat probe (up to worker_heartbeat_removal_bound_ms,
# 2250 ms, then the health command) finishes before the release. Its N
# minimum is 2900 ms: the hold minus a stated 100 ms timer/rounding
# allowance (owner-approved). The helper times the hold on /proc/uptime,
# which has 10 ms resolution, so the release can fire up to about 10 ms
# before 3000 ms; a 2999 ms N was seen once (run 49300230604, attempt 1).
# A worker that does not wait for its job still logs far below 2900 ms.
dev_stop_numbers_1="1 0 2000"
dev_stop_numbers_2="2 2900 5000 3000"
dev_stop_steps=(
  "17-worker-graceful-stop-1.sh|stop_worker_gracefully ${dev_stop_numbers_1}"
  "18-worker-graceful-stop-2.sh|stop_worker_gracefully ${dev_stop_numbers_2} \"\$postgres_container\" \"\$release_command\" t"
)
for entry in "${dev_stop_steps[@]}"; do
  step="${entry%%|*}" call="${entry#*|}"
  calls="$(grep -E '^[^#]*stop_worker_gracefully' "$repo_root/scripts/ci/smoke/$step" || true)"
  if [ "$calls" != "$call" ]; then
    echo "::error::Dev stop simulation: scripts/ci/smoke/${step} must call stop_worker_gracefully exactly once, as '${call}' (the numbers the simulation tests); found: '$(tr '\n' '|' <<< "$calls" | sed 's/|$//')'." >&2
    exit 1
  fi
done
# From the one definition above (word splitting intended).
# shellcheck disable=SC2206
stop1=(${dev_stop_numbers_1})
# shellcheck disable=SC2206
stop2=(${dev_stop_numbers_2} "$worker_container" "$sim_release" released)

# idle <description> <runner> <mode> <pass|fail> [message]: stop 1's limits.
idle() {
  start_worker "$2"
  set_mode "$3"
  run_stop "$1" "$4" "${5:-}" "${stop1[@]}"
}
# held <description> <mode>[+<heartbeat removal delay ms>] <pass|fail>
# [message]: stop 2's limits, with the job released 3000 ms after the SIGTERM
# line.
held() {
  start_worker node
  set_mode_spec "$2"
  run_stop "$1" "$3" "${4:-}" "${stop2[@]}"
}
# guard_case <description> <HEARTBEAT_PING_TIMEOUT_MS line, or "" for none>
# <pass|fail> [message]: worker_heartbeat_guard against a copy of heartbeat.ts
# with that line replaced (the real file when the line is "real").
guard_case() {
  local description="$1" line="$2" expected="$3" expected_message="${4:-}" source output status got verdict=OK
  source="$sim_dir/heartbeat.ts"
  if [ "$line" = real ]; then
    source="$worker_heartbeat_source"
  else
    grep -vE '^export const HEARTBEAT_PING_TIMEOUT_MS = ' "$worker_heartbeat_source" > "$source"
    if [ -n "$line" ]; then printf '%s\n' "$line" >> "$source"; fi
  fi
  set +e
  output="$(worker_heartbeat_source="$source"; worker_heartbeat_guard 2>&1)"
  status=$?
  set -e
  got=pass
  [ "$status" -eq 0 ] || got=fail
  if [ "$got" != "$expected" ]; then
    verdict=UNEXPECTED
  elif [ "$expected" = fail ] && ! message_matches "$expected_message" "$output"; then
    verdict="UNEXPECTED (wrong reason)"
  fi
  if [ "$verdict" = "OK" ]; then passed=$((passed + 1)); else failed=$((failed + 1)); fi
  printf '[%s] heartbeat bound guard, %s: expected %s, got %s\n' "$verdict" "$description" "$expected" "$got"
  [ -z "$output" ] || awk '{ print "      " $0 }' <<< "$output" | cut -c1-260
}

guard_case "the worker's own heartbeat.ts" real pass
guard_case "HEARTBEAT_PING_TIMEOUT_MS changed to 3_000" "export const HEARTBEAT_PING_TIMEOUT_MS = 3_000;" fail \
  "HEARTBEAT_PING_TIMEOUT_MS in $sim_dir/heartbeat.ts is not 'export const HEARTBEAT_PING_TIMEOUT_MS = 2_000;' (found: 'export const HEARTBEAT_PING_TIMEOUT_MS = 3_000;')"
guard_case "HEARTBEAT_PING_TIMEOUT_MS no longer defined" "" fail \
  "(found: '<none>')"

idle "normal stop" node normal pass
idle "normal stop under tsx watch" tsx normal pass
idle "logged duration 1999 ms (just below the limit)" node logged:1999 pass
held "active job released 3000 ms after SIGTERM, then complete" held pass
held "heartbeat file removed 1500 ms after SIGTERM (within the 2250 ms bound)" held+1500 pass
held "heartbeat file removed 2600 ms after SIGTERM (beyond the 2250 ms bound)" held+2600 fail \
  "$heartbeat_present_message"
idle "logged duration 2000 ms (at the limit)" node logged:2000 fail \
  "the worker logged shutdown complete in 2000 ms, expected at least 0 ms and below 2000 ms."
idle "shutdown really takes 5.2 s" node slow fail \
  ", not within 5000 ms (tsx force-kills the worker 5 s after SIGTERM)."
idle "logs shutdown complete at once, then hangs 5.5 s before exiting" node hang fail \
  ", not within 5000 ms (tsx force-kills the worker 5 s after SIGTERM)."
idle "logs shutdown complete, then hangs until tsx force-kills it (exit 0)" tsx hang fail \
  "tsx force-killed the worker (found 1 \"Process didn't exit in 5s. Force killing\" line(s)); after a force kill tsx exits 0, so the exit code proves nothing."
idle "ignores SIGTERM: Docker kills it at 10 s (137)" node ignore fail \
  "docker wait reported exit code 137, not 0 (137 means Docker killed it)."
idle "two shutdown-complete lines" node twice fail \
  'expected exactly one "DevMirror worker shutdown complete in <N> ms" line after the stop began; found 2.'
idle "shutdown complete logged before SIGTERM" node complete-first fail \
  "the shutdown-complete line came before the SIGTERM line."
idle "hangs until tsx force-kills it (exit 0, no complete line)" tsx ignore fail \
  "tsx force-killed the worker (found 1 \"Process didn't exit in 5s. Force killing\" line(s)); after a force kill tsx exits 0, so the exit code proves nothing."
held "heartbeat file kept during shutdown" heartbeat-kept fail \
  "$heartbeat_present_message"
held "does not wait for the active job (complete at once)" normal fail \
  "expected at least 2900 ms and below 5000 ms."
held "released job, logged N 2900 ms (the lower bound)" held-logged:2900 pass
held "released job, logged N 2999 ms (inside the 100 ms allowance)" held-logged:2999 pass
held "released job, logged N 2899 ms (below the lower bound)" held-logged:2899 fail \
  "the worker logged shutdown complete in 2899 ms, expected at least 2900 ms and below 5000 ms."

# Earlier stops' lines must not count: four stops of one container, as in CI.
# In stop 2 the hold helper must not react to stop 1's SIGTERM line (a
# release at once would make N fall below 2900 ms).
start_worker node
run_stop "sequence, stop 1: normal" pass "" "${stop1[@]}"
restart_worker 2
set_mode held
run_stop "sequence, stop 2: held job (stop 1's SIGTERM line must not release it)" pass "" "${stop2[@]}"
restart_worker 3
set_mode no-complete
run_stop "sequence, stop 3: logs SIGTERM only (stops 1 and 2's complete lines must not count)" fail \
  'Worker graceful stop 3: expected exactly one "DevMirror worker shutdown complete in <N> ms" line after the stop began; found 0.' 3 0 2000
restart_worker 4
set_mode normal
run_stop "sequence, stop 4: normal again" pass "" 4 0 2000

echo "=== ${passed} as expected, ${failed} unexpected"
[ "$failed" -eq 0 ]
