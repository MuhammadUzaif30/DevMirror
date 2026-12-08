# The graceful-stop verification, sourced by the CI smoke steps 10, 11 and
# 12 and by tests/ci/graceful-stop.test.sh (moved verbatim from the former
# single smoke step in .github/workflows/ci.yml).
# >>> graceful-stop verification. tests/ci/graceful-stop.test.sh runs this
# block verbatim; keep it self-contained (it uses only docker, the compose
# array, api_container and RUNNER_TEMP).
# SIGTERM must reach the API's own handler, which drains, closes
# PostgreSQL and Redis, logs "DevMirror API shutdown complete in <N> ms"
# and exits 0, well before Docker's 10 s SIGKILL. Each stop is verified on
# its own, and every duration is monotonic: never the system clock (GitHub
# runners have stepped it backwards during a stop) and never Docker's
# FinishedAt.
# - N, the API's own process.hrtime measurement, must be below 7 s. It
#   ends before process.exit(), so it cannot see an exit that hangs after
#   the log line, which is how the old PostgreSQL DNS bug behaved.
# - The time until `docker wait` saw the exit, measured here, must also
#   be below 7 s. That catches such a hang: the old bug kept the process
#   alive about 8 s after process.exit(), up to Docker's 10 s SIGKILL. It
#   includes Docker's own handling of the exit (locally up to about 3.6 s
#   with Redis down), so it is an upper bound on the exit, never early.
# - Exit code 0, from docker wait and from docker inspect (SIGKILL: 137).
# - The stop command returns within 15 s (10 s deadline plus CLI overhead).
# Log lines count only after a boundary (the log's line count) taken before
# the stop, and exactly one SIGTERM line and one completion line are
# required, so lines from an earlier stop cannot satisfy a later one.
graceful_stop_limit_ms=7000
stop_command_limit_ms=15000
# /proc/uptime has 10 ms resolution, so a measured duration can be up to
# 10 ms short; it is added before comparing with a limit.
monotonic_resolution_ms=10
# Monotonic milliseconds since boot, read without starting a process.
monotonic_ms() {
  local uptime
  read -r uptime _ < /proc/uptime
  echo "$(( 10#${uptime/./} * 10 ))"
}
api_log_lines() {
  docker logs "$api_container" 2>&1
}
# $1: the stop's number, used in every message. Reports every failed check,
# then fails.
stop_api_gracefully() {
  local stop="$1" failures=0 boundary started_ms wait_file wait_pid
  local exit_code="" exited_ms="" command_elapsed_ms exit_seen_ms state window
  local sigterm_matches complete_matches sigterm_at complete_at duration_ms
  check_failed() {
    echo "::error::Graceful stop ${stop}: $1" >&2
    failures="$(( failures + 1 ))"
  }
  # The log boundary and the start time come first, before anything else
  # about this stop, so nothing it logs or does can fall outside them.
  boundary="$(api_log_lines | wc -l)"
  started_ms="$(monotonic_ms)"
  state="$(docker inspect --format '{{.State.Running}}' "$api_container")"
  if [ "$state" != "true" ]; then
    echo "::error::Graceful stop ${stop}: the API container was not running before the stop (Running=${state})." >&2
    return 1
  fi
  # docker wait starts before the stop and returns once Docker has handled
  # the exit, so the time it records is never earlier than the exit.
  wait_file="$RUNNER_TEMP/devmirror-api-wait"
  rm -f -- "$wait_file"
  (
    result="$(timeout 30 docker wait "$api_container")"
    printf '%s %s\n' "$result" "$(monotonic_ms)" > "$wait_file"
  ) &
  wait_pid=$!
  if ! "${compose[@]}" stop --timeout 10 api; then
    check_failed "the stop command failed."
  fi
  command_elapsed_ms="$(( $(monotonic_ms) - started_ms ))"
  if wait "$wait_pid"; then
    read -r exit_code exited_ms < "$wait_file" || true
  fi
  rm -f -- "$wait_file"
  if ! [[ "$exit_code" =~ ^[0-9]+$ && "$exited_ms" =~ ^[0-9]+$ ]]; then
    echo "::error::Graceful stop ${stop}: docker wait did not report the exit within 30 s." >&2
    return 1
  fi
  exit_seen_ms="$(( exited_ms - started_ms ))"
  echo "Graceful stop ${stop}: docker wait saw exit code ${exit_code} after ${exit_seen_ms} ms; the stop command returned after ${command_elapsed_ms} ms (monotonic)"

  # The container has exited, with code 0, from both sources.
  if [ "$exit_code" != "0" ]; then
    check_failed "docker wait reported exit code ${exit_code}, not 0 (137 means Docker killed it)."
  fi
  state="$(docker inspect --format '{{.State.Running}} {{.State.ExitCode}}' "$api_container")"
  if [ "$state" != "false 0" ]; then
    check_failed "docker inspect reported Running and ExitCode \"${state}\", not \"false 0\"."
  fi
  # External monotonic bounds.
  if [ "$(( exit_seen_ms + monotonic_resolution_ms ))" -ge "$graceful_stop_limit_ms" ]; then
    check_failed "docker wait saw the exit ${exit_seen_ms} ms after the stop began, not within ${graceful_stop_limit_ms} ms."
  fi
  if [ "$(( command_elapsed_ms + monotonic_resolution_ms ))" -ge "$stop_command_limit_ms" ]; then
    check_failed "the stop command took ${command_elapsed_ms} ms, not within ${stop_command_limit_ms} ms."
  fi

  # This stop's log lines only.
  window="$(api_log_lines | tail -n "+$(( boundary + 1 ))")"
  sigterm_matches="$(grep -nxF "DevMirror API received SIGTERM; shutting down." <<< "$window" || true)"
  complete_matches="$(grep -nxE "DevMirror API shutdown complete in (0|[1-9][0-9]{0,8}) ms" <<< "$window" || true)"
  if [ "$(grep -c . <<< "$sigterm_matches")" != "1" ]; then
    check_failed "expected exactly one \"DevMirror API received SIGTERM; shutting down.\" line after the stop began; found $(grep -c . <<< "$sigterm_matches")."
  fi
  if [ "$(grep -c . <<< "$complete_matches")" != "1" ]; then
    check_failed "expected exactly one \"DevMirror API shutdown complete in <N> ms\" line after the stop began; found $(grep -c . <<< "$complete_matches")."
  fi
  if [ "$(grep -c . <<< "$sigterm_matches")" = "1" ] && [ "$(grep -c . <<< "$complete_matches")" = "1" ]; then
    sigterm_at="${sigterm_matches%%:*}"
    complete_at="${complete_matches%%:*}"
    duration_ms="$(sed -E 's/^[0-9]+:DevMirror API shutdown complete in ([0-9]+) ms$/\1/' <<< "$complete_matches")"
    echo "Graceful stop ${stop}: the API logged SIGTERM, then shutdown complete in ${duration_ms} ms"
    if [ "$complete_at" -le "$sigterm_at" ]; then
      check_failed "the shutdown-complete line came before the SIGTERM line."
    fi
    if [ "$duration_ms" -ge "$graceful_stop_limit_ms" ]; then
      check_failed "the API logged shutdown complete in ${duration_ms} ms, not within ${graceful_stop_limit_ms} ms."
    fi
  fi
  [ "$failures" = "0" ]
}
# <<< graceful-stop verification
