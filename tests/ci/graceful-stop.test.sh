#!/usr/bin/env bash
# Scenario tests for the CI smoke test's graceful-stop verification.
#
# Sources scripts/ci/smoke/graceful-stop.sh, the same file the CI smoke steps
# 10, 11 and 12 source (scripts/ci/smoke/1[0-2]-*.sh), and runs that
# graceful-stop verification against a throwaway container
# that imitates the API's shutdown in different ways, and checks that each case
# passes or fails, and fails for the intended reason.
#
# Usage: bash tests/ci/graceful-stop.test.sh   (needs Docker; takes about 2 min)
# Local/manual only: CI does not run it.
#
# It creates one container at a time, named devmirror-gracefulstop-sim-<pid>,
# from the Node image that apps/api/Dockerfile pins, and removes it again. It
# touches no other container, volume or network.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
verification="$repo_root/scripts/ci/smoke/graceful-stop.sh"
node_image="$(awk '$1 == "FROM" { print $2; exit }' "$repo_root/apps/api/Dockerfile")"
[[ "$node_image" =~ ^node:[0-9.]+-bookworm-slim$ ]]

# The real verification, not a copy: every CI smoke step that stops the API
# must source this same file.
grep -q "^stop_api_gracefully() {" "$verification"
grep -q "^# <<< graceful-stop verification" "$verification"
for step in 10-graceful-stop-1.sh 11-graceful-stop-2.sh 12-graceful-stop-3-dns.sh; do
  if ! grep -qxF 'source "$(dirname "${BASH_SOURCE[0]}")/graceful-stop.sh"' "$repo_root/scripts/ci/smoke/$step"; then
    echo "scripts/ci/smoke/${step} does not source graceful-stop.sh" >&2
    exit 1
  fi
done
source "$verification"
echo "Loaded the graceful-stop verification from scripts/ci/smoke/graceful-stop.sh ($(wc -l < "$verification") lines); image ${node_image}"

api_container="devmirror-gracefulstop-sim-$$"
RUNNER_TEMP="$(mktemp -d)"
export RUNNER_TEMP
cleanup() {
  command docker rm --force "$api_container" > /dev/null 2>&1 || true
  rm -rf -- "$RUNNER_TEMP"
}
trap cleanup EXIT

# The workflow stops the API with `compose stop --timeout 10 api`.
sim_compose() {
  [ "$*" = "stop --timeout 10 api" ] || { echo "unexpected compose call: $*" >&2; return 1; }
  command docker stop --timeout 10 "$api_container" > /dev/null
}
compose=(sim_compose)

# Hook for "exits without SIGTERM": after the verification's first running
# check, the container is told to exit on its own, and is confirmed stopped
# before the verification continues (so the stop sends no SIGTERM).
docker() {
  local output status=0
  if [ -n "${SIM_SELF_EXIT_AFTER_CHECK:-}" ] && [ "${1:-}" = "inspect" ] &&
    [[ "$*" == *"{{.State.Running}}"* && "$*" != *"ExitCode"* ]] &&
    [ ! -e "$RUNNER_TEMP/self-exit-done" ]; then
    output="$(command docker "$@")" || status=$?
    printf '%s\n' "$output"
    : > "$RUNNER_TEMP/self-exit-done"
    command docker exec "$api_container" sh -c 'echo self-exit > /tmp/mode'
    command docker wait "$api_container" > /dev/null
    return "$status"
  fi
  command docker "$@"
}

# The imitation API. Its behaviour on SIGTERM is read from /tmp/mode, which
# persists across stop and start of the same container.
sim_api='
const fs = require("node:fs");
const mode = () => { try { return fs.readFileSync("/tmp/mode", "utf8").trim(); } catch { return "normal"; } };
const log = (line) => process.stdout.write(line + "\n");
const complete = (started) => "DevMirror API shutdown complete in " + Number((process.hrtime.bigint() - started) / 1000000n) + " ms";
setInterval(() => {
  if (mode() === "self-exit") { log("DevMirror API shutdown complete in 3 ms"); process.exit(0); }
}, 20);
process.on("SIGTERM", () => {
  const started = process.hrtime.bigint();
  const m = mode();
  if (m === "silent-exit") process.exit(0);
  if (m === "complete-first") { log("DevMirror API shutdown complete in 4 ms"); log("DevMirror API received SIGTERM; shutting down."); process.exit(0); }
  log("DevMirror API received SIGTERM; shutting down.");
  if (m === "normal") setTimeout(() => { log(complete(started)); process.exit(0); }, 50);
  else if (m === "ignore") { /* Docker kills it after 10 s */ }
  else if (m === "kill") { log(complete(started)); process.kill(process.pid, "SIGKILL"); }
  else if (m === "no-complete") process.exit(0);
  else if (m === "old-format") { log("DevMirror API shutdown complete."); process.exit(0); }
  else if (m.startsWith("logged:")) { log("DevMirror API shutdown complete in " + m.slice(7) + " ms"); process.exit(0); }
  else if (m === "slow") setTimeout(() => { log(complete(started)); process.exit(0); }, 7100);
  else if (m === "hang") { log(complete(started)); setTimeout(() => process.exit(0), 8000); }
  else if (m === "twice") { log(complete(started)); log(complete(started)); process.exit(0); }
  else { log("unknown mode " + m); process.exit(2); }
});
log("DevMirror API listening on port 4000");
'

wait_running() {
  local _
  for _ in $(seq 1 100); do
    if [ "$(command docker inspect --format '{{.State.Running}}' "$api_container")" = "true" ] &&
      command docker logs "$api_container" 2>&1 | grep -q "listening on port"; then
      return 0
    fi
    sleep 0.1
  done
  echo "The simulated API did not start." >&2
  return 1
}
# --init: node is not PID 1, so its own SIGKILL works and Docker reports 137.
start_api() {
  command docker rm --force "$api_container" > /dev/null 2>&1 || true
  command docker run --detach --init --name "$api_container" --entrypoint node "$node_image" -e "$sim_api" > /dev/null
  wait_running
}
restart_api() {
  command docker start "$api_container" > /dev/null
  wait_running
}
set_mode() {
  command docker exec "$api_container" sh -c "printf '%s\n' '$1' > /tmp/mode"
}

passed=0
failed=0
# run_stop <description> <pass|fail> <stop number> [message the output must contain]
run_stop() {
  local description="$1" expected="$2" stop="$3" expected_message="${4:-}" output status got verdict
  rm -f -- "$RUNNER_TEMP/self-exit-done"
  set +e
  output="$(
    set -euo pipefail
    stop_api_gracefully "$stop" 2>&1
  )"
  status=$?
  set -e
  got=pass
  [ "$status" -eq 0 ] || got=fail
  verdict=OK
  if [ "$got" != "$expected" ]; then
    verdict=UNEXPECTED
  elif [ -n "$expected_message" ] && ! grep -qF -- "$expected_message" <<< "$output"; then
    verdict="UNEXPECTED (wrong reason)"
  fi
  if [ "$verdict" = "OK" ]; then passed=$((passed + 1)); else failed=$((failed + 1)); fi
  printf '[%s] %s: expected %s, got %s\n' "$verdict" "$description" "$expected" "$got"
  sed 's/^/      /' <<< "$output"
}
scenario() { # <description> <mode> <pass|fail> [message]
  start_api
  set_mode "$2"
  run_stop "$1" "$3" 1 "${4:-}"
}

scenario "normal graceful shutdown" normal pass
scenario "logged duration 6999 ms (just below the limit)" logged:6999 pass
scenario "logged duration 7000 ms (at the limit)" logged:7000 fail "the API logged shutdown complete in 7000 ms, not within 7000 ms"
scenario "shutdown really takes 7.1 s" slow fail "not within 7000 ms"
scenario "logs shutdown complete in a few ms, then hangs 8 s before exiting" hang fail "docker wait saw the exit"
scenario "exit code 137: logs both lines, then is killed" kill fail "docker wait reported exit code 137"
scenario "ignores SIGTERM: Docker kills it at 10 s (137)" ignore fail "docker wait reported exit code 137"
scenario "no shutdown-complete line" no-complete fail 'expected exactly one "DevMirror API shutdown complete in <N> ms" line after the stop began; found 0'
scenario "old message format without a duration" old-format fail 'expected exactly one "DevMirror API shutdown complete in <N> ms" line after the stop began; found 0'
scenario "two shutdown-complete lines" twice fail "found 2"
scenario "shutdown complete logged before SIGTERM" complete-first fail "the shutdown-complete line came before the SIGTERM line"

start_api
SIM_SELF_EXIT_AFTER_CHECK=1 run_stop "exits on its own after the running check, never receives SIGTERM" fail 1 \
  'expected exactly one "DevMirror API received SIGTERM; shutting down." line after the stop began; found 0'

start_api
command docker stop --timeout 10 "$api_container" > /dev/null
run_stop "container already stopped before the stop" fail 1 "the API container was not running before the stop"

# Earlier stops' lines must not count: three stops of one container, as in CI.
start_api
run_stop "previous-stop sequence, stop 1: normal" pass 1
restart_api
set_mode silent-exit
run_stop "previous-stop sequence, stop 2: exits 0 without logging" fail 2 \
  'Graceful stop 2: expected exactly one "DevMirror API received SIGTERM; shutting down." line after the stop began; found 0'
restart_api
set_mode no-complete
run_stop "previous-stop sequence, stop 3: logs SIGTERM only" fail 3 \
  'Graceful stop 3: expected exactly one "DevMirror API shutdown complete in <N> ms" line after the stop began; found 0'
restart_api
set_mode normal
run_stop "previous-stop sequence, stop 4: normal again" pass 4

echo "=== ${passed} as expected, ${failed} unexpected"
[ "$failed" -eq 0 ]
