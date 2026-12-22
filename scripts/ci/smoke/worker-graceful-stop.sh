# The worker graceful-stop verification, sourced by the CI smoke steps 17
# and 18 and by tests/ci/worker-graceful-stop.test.sh, which runs it against
# simulated workers to prove that each check can fail (the dev suite for the
# dev worker's stops, the production suite for the production worker's). It
# uses only docker, the compose array, worker_container and RUNNER_TEMP.
#
# The Compose worker runs under `tsx watch`, which sends the worker SIGTERM
# and, if it is still running 5 s later, prints "[tsx] Process didn't exit
# in 5s. Force killing..." and kills it; tsx then exits 0 (tsx 4.23.15). So
# exit code 0 alone proves nothing for the dev worker. A stop passes only if:
# - exactly one "DevMirror worker received SIGTERM; shutting down." line and
#   then exactly one "DevMirror worker shutdown complete in <N> ms" line
#   appear after a log line-count boundary taken before the stop, so lines
#   from an earlier stop never count;
# - N is within the stop's own range (the worker's process.hrtime
#   measurement);
# - there is no tsx force-kill line, no "active job did not finish" line, no
#   "shutdown failed" line and no "exceeded its deadline" line;
# - exit code 0, from docker wait and from docker inspect (SIGKILL by Docker
#   at 10 s: 137);
# - the container exited less than 5000 ms after this stop's SIGTERM line:
#   before tsx's force-kill 5 s after SIGTERM, and it catches a process that
#   hangs after logging "complete". Both times are the Docker daemon's own
#   (the `docker logs --timestamps` time of the SIGTERM line and
#   .State.FinishedAt), so how slowly the docker or Compose client starts
#   cannot change the result;
# - the stop command returns within 15000 ms (monotonic, /proc/uptime: the
#   end-to-end bound, which does include the client).
#
# worker_container and compose are set by the script that sources this file
# (steps 17 and 18, or the stop simulation).
# shellcheck shell=bash disable=SC2154
worker_stop_exit_limit_ms=5000
# The stop profile. These defaults are the dev worker's stops 1 and 2 (steps
# 17 and 18) and keep them exactly as they were. The production worker's
# stops 3, 4 and 5 set them with production_stop_profile
# (production-worker-stop.sh): the smoke steps 20, 21 and 22 and the
# production stop simulation (tests/ci/worker-graceful-stop.test.sh
# production).
# - worker_stop_via: compose (`compose stop --timeout 10 worker`) or docker
#   (plain `docker stop <container>`, so the container's StopTimeout is used);
# - worker_stop_expected_exit: the exit code from docker wait and inspect;
# - worker_stop_exit_min_ms and worker_stop_exit_limit_ms: the bounds for the
#   time from this stop's SIGTERM line to .State.FinishedAt, with the reasons
#   shown in their messages; a minimum of 0 is never checked;
# - worker_stop_kill_advice: appended to the exit-code message for exit 137;
# - worker_stop_abandon_expected: how many abandonment lines (0 or 1);
# - worker_stop_outcome: complete (one "shutdown complete" line, no failed or
#   deadline line) or deadline (no complete line; one failed line, matched
#   whole, and one deadline line, in the order SIGTERM, abandonment, failed,
#   deadline by Docker's timestamps);
# - worker_stop_hold_release: yes (a held stop releases its job <hold ms>
#   after the SIGTERM line) or never (the job stays held; the heartbeat probe
#   must finish within <hold ms> of the SIGTERM line).
worker_stop_label="Worker graceful stop"
worker_stop_via=compose
worker_stop_expected_exit=0
worker_stop_exit_min_ms=0
worker_stop_exit_min_reason=""
worker_stop_exit_limit_reason="tsx force-kills the worker 5 s after SIGTERM"
worker_stop_kill_advice=""
worker_stop_abandon_expected=0
worker_stop_outcome=complete
worker_stop_hold_release=yes
# The deadline outcome's failed line, matched whole (one final period).
worker_failed_line="DevMirror worker shutdown failed: Database and Redis connections did not close before the deadline."
worker_exceeded_line="DevMirror worker shutdown exceeded its deadline; exiting."
worker_stop_command_limit_ms=15000
worker_healthy_again_limit_ms=60000
# /proc/uptime has 10 ms resolution, so a measured duration can be up to
# 10 ms short; it is added before comparing with a limit.
worker_monotonic_resolution_ms=10
worker_sigterm_line="DevMirror worker received SIGTERM; shutting down."
worker_complete_pattern='DevMirror worker shutdown complete in (0|[1-9][0-9]{0,8}) ms'
worker_abandon_line="DevMirror worker: the active job did not finish within 5000 ms; the stalled-job check returns it to the queue or fails it."
# tsx prefixes this text with the local time of day, so it is matched as
# text inside a line, never as a whole line.
worker_force_kill_text="Process didn't exit in 5s. Force killing"
worker_heartbeat_file=/tmp/devmirror-worker/heartbeat
# The heartbeat probe of a held stop polls (every 10 ms, timed with
# `date +%s%N` inside the container) until the file is gone or
# worker_heartbeat_removal_bound_ms has passed; a file still there then
# fails the stop. The bound comes from the worker's stop() order
# (apps/api/src/jobs/heartbeat.ts): it waits for an in-flight check, whose
# PING can take up to HEARTBEAT_PING_TIMEOUT_MS, before it removes the file,
# so that the check cannot write the file again after its removal.
worker_heartbeat_ping_timeout_ms=2000
# A stated allowance, not a derived number: the in-flight check's file write,
# the removal itself and event-loop delay (none of them has a timeout in the
# worker's code).
worker_heartbeat_removal_allowance_ms=250
worker_heartbeat_removal_bound_ms="$(( worker_heartbeat_ping_timeout_ms + worker_heartbeat_removal_allowance_ms ))"
worker_heartbeat_bound_reason="HEARTBEAT_PING_TIMEOUT_MS ${worker_heartbeat_ping_timeout_ms} ms + a stated ${worker_heartbeat_removal_allowance_ms} ms allowance"
# The worker source the bound is derived from; worker_heartbeat_guard checks
# that its PING timeout is still worker_heartbeat_ping_timeout_ms.
worker_heartbeat_source="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)/apps/api/src/jobs/heartbeat.ts"
# The worker's health-check command (compose.yaml). Step 18 checks that the
# running worker is configured with exactly this command.
worker_health_js="try { process.exit(Date.now() - require('fs').statSync('/tmp/devmirror-worker/heartbeat').mtimeMs < 20000 ? 0 : 1) } catch { process.exit(1) }"

# worker_heartbeat_guard: fails unless the worker's source still defines
# HEARTBEAT_PING_TIMEOUT_MS as worker_heartbeat_ping_timeout_ms (written
# 2_000), so the probe's bound cannot silently fall behind the worker.
worker_heartbeat_guard() {
  local line expected
  expected="export const HEARTBEAT_PING_TIMEOUT_MS = $(( worker_heartbeat_ping_timeout_ms / 1000 ))_$(printf '%03d' "$(( worker_heartbeat_ping_timeout_ms % 1000 ))");"
  line="$(grep -E '^export const HEARTBEAT_PING_TIMEOUT_MS = ' "$worker_heartbeat_source" 2> /dev/null || true)"
  if [ "$line" != "$expected" ]; then
    echo "::error::${worker_stop_label}: HEARTBEAT_PING_TIMEOUT_MS in ${worker_heartbeat_source} is not '${expected}' (found: '${line:-<none>}'); the heartbeat probe's ${worker_heartbeat_removal_bound_ms} ms bound in scripts/ci/smoke/worker-graceful-stop.sh is derived from it, so update both together." >&2
    return 1
  fi
}

# Monotonic milliseconds since boot, read without starting a process.
worker_monotonic_ms() {
  local uptime
  read -r uptime _ < /proc/uptime
  echo "$(( 10#${uptime/./} * 10 ))"
}
worker_log_lines() {
  docker logs "$worker_container" 2>&1
}

# worker_epoch_ns <RFC 3339 UTC time>: nanoseconds since 1970-01-01 for a
# time as Docker prints it (.State.FinishedAt, docker logs --timestamps):
# YYYY-MM-DDTHH:MM:SS[.fraction]Z, fraction 1-9 digits (Docker drops trailing
# zeros). The date becomes a day count (days-from-civil, proleptic
# Gregorian), so minute, day, month and year boundaries need no special
# case. Fails for any other format (another time zone included).
worker_epoch_ns() {
  local y m d hh mm ss fraction era yoe doy doe days
  if ! [[ "$1" =~ ^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})(\.([0-9]{1,9}))?Z$ ]]; then
    return 1
  fi
  y="$((10#${BASH_REMATCH[1]}))" m="$((10#${BASH_REMATCH[2]}))" d="$((10#${BASH_REMATCH[3]}))"
  hh="$((10#${BASH_REMATCH[4]}))" mm="$((10#${BASH_REMATCH[5]}))" ss="$((10#${BASH_REMATCH[6]}))"
  fraction="${BASH_REMATCH[8]}000000000"
  fraction="$((10#${fraction:0:9}))"
  if [ "$m" -lt 1 ] || [ "$m" -gt 12 ] || [ "$d" -lt 1 ] || [ "$d" -gt 31 ] || [ "$hh" -gt 23 ] || [ "$mm" -gt 59 ] || [ "$ss" -gt 60 ]; then
    return 1
  fi
  if [ "$m" -le 2 ]; then y="$(( y - 1 ))"; fi
  era="$(( y / 400 ))"
  yoe="$(( y - era * 400 ))"
  doy="$(( (153 * (m > 2 ? m - 3 : m + 9) + 2) / 5 + d - 1 ))"
  doe="$(( yoe * 365 + yoe / 4 - yoe / 100 + doy ))"
  days="$(( era * 146097 + doe - 719468 ))"
  echo "$(( ((days * 86400 + hh * 3600 + mm * 60 + ss) * 1000000000) + fraction ))"
}
# worker_elapsed_ms <from> <to>: milliseconds from one Docker time to a later
# one, rounded UP to a whole millisecond, so it is never shorter than the
# real interval (4999.000001 ms counts as 5000). Fails if either time cannot
# be read or if <to> is before <from>.
worker_elapsed_ms() {
  local from_ns to_ns
  from_ns="$(worker_epoch_ns "$1")" || return 1
  to_ns="$(worker_epoch_ns "$2")" || return 1
  if [ "$to_ns" -lt "$from_ns" ]; then return 2; fi
  echo "$(( (to_ns - from_ns + 999999) / 1000000 ))"
}

# Triggers: a command in a container, started with docker exec BEFORE the
# stop, which prints "ready" and then waits for one line on a FIFO. Firing it
# is a single write to the FIFO, so starting docker exec (which took up to
# 2 s locally under load) never falls inside a timed part of a stop.
# worker_trigger_open <name> <container> <shell command>
worker_trigger_open() {
  local name="$1" container="$2" command="$3" fifo="$RUNNER_TEMP/devmirror-trigger-$1" _
  rm -f -- "$fifo" "$fifo.out"
  mkfifo "$fifo"
  # Opened read-write, so neither side blocks before the other is there.
  docker exec -i "$container" sh -c 'echo ready; read -r go; if [ "$go" = fire ]; then eval "$1"; echo "trigger-exit=$?"; fi' sh "$command" 0<> "$fifo" > "$fifo.out" 2>&1 &
  echo "$!" > "$fifo.pid"
  for _ in $(seq 1 300); do
    if grep -qx ready "$fifo.out" 2> /dev/null; then return 0; fi
    if ! kill -0 "$(cat "$fifo.pid")" 2> /dev/null; then
      echo "::error::${worker_stop_label}: the ${name} trigger (docker exec in ${container}) ended before it was ready: $(head -n 1 "$fifo.out" 2> /dev/null | cut -c1-160)" >&2
      return 1
    fi
    sleep 0.05
  done
  echo "::error::${worker_stop_label}: the ${name} trigger (docker exec in ${container}) was not ready within 15 s." >&2
  return 1
}
# worker_hold_open <release container> <release command>: opens the two
# triggers of a held stop (the heartbeat probe in the worker and the
# release). A step may open them early; stop_worker_gracefully opens them
# itself if they are not open yet. worker_stop_cleanup closes them.
worker_hold_open() {
  worker_heartbeat_guard || return 1
  if [ ! -e "$RUNNER_TEMP/devmirror-trigger-heartbeat.pid" ]; then
    # Polls for the file's removal (worker_heartbeat_removal_bound_ms), then
    # runs the health command. waited is the time from the probe's start (it
    # is fired as soon as the SIGTERM line is seen) to the last look.
    # worker_health_js contains no ", $, ` or \, so it can be double-quoted.
    # The single-quoted parts are expanded by sh in the container (SC2016).
    # shellcheck disable=SC2016
    worker_trigger_open heartbeat "$worker_container" 'started=$(date +%s%N); while :; do waited=$(( ($(date +%s%N) - started) / 1000000 )); if [ ! -e '"$worker_heartbeat_file"' ]; then echo "file=absent waited=$waited"; break; fi; if [ "$waited" -ge '"$worker_heartbeat_removal_bound_ms"' ]; then echo "file=present waited=$waited"; break; fi; sleep 0.01; done; node -e "'"$worker_health_js"'"; echo "health=$?"' || return 1
  fi
  if [ "$worker_stop_hold_release" != never ] && [ ! -e "$RUNNER_TEMP/devmirror-trigger-release.pid" ]; then
    worker_trigger_open release "$1" "$2" || return 1
  fi
}
# Kills a process and all its descendants.
worker_kill_tree() {
  local child
  for child in $(pgrep -P "$1" 2> /dev/null); do worker_kill_tree "$child"; done
  kill "$1" 2> /dev/null || true
}
# Background processes of the stop in progress (the log helper and docker
# wait), for worker_stop_cleanup.
worker_stop_pids=()
# worker_stop_cleanup: ends everything a stop started, whatever happened:
# open triggers get "skip" (their command never runs) and are killed if they
# have not ended within 2 s, the background processes are killed with their
# children, and the FIFOs and helper files are removed. Safe to call twice.
worker_stop_cleanup() {
  local pid_file pid pids=() alive _
  for pid_file in "$RUNNER_TEMP"/devmirror-trigger-*.pid; do
    [ -e "$pid_file" ] || continue
    printf 'skip\n' 1<> "${pid_file%.pid}" 2> /dev/null || true
    pids+=("$(cat "$pid_file")")
  done
  for _ in $(seq 1 100); do
    alive=no
    for pid in "${pids[@]}" "${worker_stop_pids[@]}"; do
      if kill -0 "$pid" 2> /dev/null; then alive=yes; fi
    done
    if [ "$alive" = no ]; then break; fi
    sleep 0.02
  done
  for pid in "${pids[@]}" "${worker_stop_pids[@]}"; do
    if kill -0 "$pid" 2> /dev/null; then worker_kill_tree "$pid"; fi
  done
  worker_stop_pids=()
  rm -f -- "$RUNNER_TEMP"/devmirror-trigger-* "$RUNNER_TEMP"/devmirror-worker-stop-helper "$RUNNER_TEMP"/devmirror-worker-stop-helper.release "$RUNNER_TEMP"/devmirror-worker-wait
}
# worker_trigger_fire <name> [fire|skip]: a skipped trigger ends without
# running its command. The FIFO is opened read-write, so the write never
# blocks, even if the docker exec session has already ended.
worker_trigger_fire() {
  printf '%s\n' "${2:-fire}" 1<> "$RUNNER_TEMP/devmirror-trigger-$1"
}
# worker_trigger_wait <name> <timeout ms>: waits for the trigger's docker
# exec to end and prints the command's output (without the "ready" and exit
# lines); fails unless the command ran and exited 0 in time. (The exit status
# comes from the output: the waiting shell may not be the one that started
# docker exec, so it cannot use wait.)
worker_trigger_wait() {
  local fifo="$RUNNER_TEMP/devmirror-trigger-$1" limit_ms="$2" started_ms pid status=0
  started_ms="$(worker_monotonic_ms)"
  pid="$(cat "$fifo.pid")"
  while kill -0 "$pid" 2> /dev/null; do
    if [ "$(( $(worker_monotonic_ms) - started_ms ))" -ge "$limit_ms" ]; then
      kill "$pid" 2> /dev/null || true
      status=124
      break
    fi
    sleep 0.02
  done
  if [ "$status" = 0 ] && ! grep -qx 'trigger-exit=0' "$fifo.out"; then status=1; fi
  grep -vx -e ready -e 'trigger-exit=[0-9]*' "$fifo.out" || true
  rm -f -- "$fifo" "$fifo.out" "$fifo.pid"
  return "$status"
}

# The deadline outcome's line checks, called by worker_stop_check (it uses
# that function's local variables: window, timestamped, sigterm_matches,
# sigterm_time). Each line's time is its Docker timestamp minus the SIGTERM
# line's, so the order never depends on how stdout and stderr were merged.
worker_stop_deadline_lines() {
  local failed_matches exceeded_matches abandon_matches whole
  deadline_abandon_ms="" deadline_failed_ms="" deadline_exceeded_ms=""
  abandon_matches="$(grep -nxF -- "$worker_abandon_line" <<< "$window" || true)"
  failed_matches="$(grep -n -- '^DevMirror worker shutdown failed: ' <<< "$window" || true)"
  exceeded_matches="$(grep -nxF -- "$worker_exceeded_line" <<< "$window" || true)"
  count="$(grep -c . <<< "$failed_matches" || true)"
  whole="$(grep -cxF -- "$worker_failed_line" <<< "$window" || true)"
  if [ "$count" != "1" ] || [ "$whole" != "1" ]; then
    worker_stop_failed "expected exactly one \"${worker_failed_line}\" line after the stop began; found ${whole} (shutdown failed lines: ${count})."
  fi
  count="$(grep -c . <<< "$exceeded_matches" || true)"
  if [ "$count" != "1" ]; then
    worker_stop_failed "expected exactly one \"${worker_exceeded_line}\" line after the stop began; found ${count}."
  fi
  if [ -z "${sigterm_time:-}" ]; then return 0; fi
  # <matches>: the time after the SIGTERM line of its single line, or "".
  worker_stop_line_ms() {
    local line_time
    [ "$(grep -c . <<< "$1" || true)" = "1" ] || return 0
    line_time="$(sed -n "${1%%:*}p" <<< "$timestamped" | cut -d ' ' -f 1)"
    worker_elapsed_ms "$sigterm_time" "$line_time" || echo "-1"
  }
  deadline_abandon_ms="$(worker_stop_line_ms "$abandon_matches")"
  deadline_failed_ms="$(worker_stop_line_ms "$failed_matches")"
  deadline_exceeded_ms="$(worker_stop_line_ms "$exceeded_matches")"
  if [ -n "$deadline_abandon_ms" ] && [ -n "$deadline_failed_ms" ] && [ -n "$deadline_exceeded_ms" ]; then
    if ! [ "$deadline_abandon_ms" -ge 0 ] || ! [ "$deadline_failed_ms" -gt "$deadline_abandon_ms" ] || ! [ "$deadline_exceeded_ms" -gt "$deadline_failed_ms" ]; then
      worker_stop_failed "the shutdown lines were not in the order SIGTERM, abandonment, shutdown failed, exceeded its deadline (Docker's times: +${deadline_abandon_ms}, +${deadline_failed_ms}, +${deadline_exceeded_ms} ms after the SIGTERM line)."
    fi
  fi
}

# stop_worker_gracefully <stop> <N minimum ms> <N limit ms>
#   [<hold ms> <release container> <release command> <expected release output>]
# Stops the worker with `compose stop --timeout 10 worker` and checks the
# stop; N must be >= the minimum and < the limit. With a hold (a job held by
# something the release command ends), a background helper follows the
# worker's log; once this stop's SIGTERM line appears it fires a probe in the
# worker that must see the heartbeat file gone within
# worker_heartbeat_removal_bound_ms and the health command
# exiting 1, and must finish before the release; <hold ms> after the SIGTERM
# line it fires the release, whose output must be exactly the expected text.
# Reports every failed check, then fails. Whatever happens, the stop's
# triggers, background processes and files are cleaned up before it returns.
stop_worker_gracefully() {
  local status=0
  worker_stop_check "$@" || status=$?
  worker_stop_cleanup
  return "$status"
}
worker_stop_check() {
  local stop="$1" n_min="$2" n_limit="$3" hold_ms="${4:-}" release_container="${5:-}" release_command="${6:-}" release_expected="${7:-}" failures=0
  local boundary started_ms wait_file helper_file wait_pid helper_pid="" state running inspect_exit_code exit_code=""
  local command_ms window timestamped sigterm_time finished_at sigterm_to_exit_ms="" sigterm_matches complete_matches sigterm_at complete_at n_ms count
  local release_shown="" helper_seen="" helper_probe_done="" helper_file_state="" helper_waited="" helper_health="" helper_released_ms="" helper_release_done_ms="" helper_release_output=""
  worker_stop_failed() {
    echo "::error::${worker_stop_label} ${stop}: $1" >&2
    failures="$(( failures + 1 ))"
  }
  # The triggers are opened before the stop (unless the step opened them
  # already); they log nothing in the worker and do nothing until fired.
  if [ -n "$hold_ms" ]; then
    worker_hold_open "$release_container" "$release_command" || return 1
  fi
  # The log boundary and the start time come first, before anything else
  # about this stop, so nothing it logs or does can fall outside them.
  boundary="$(worker_log_lines | wc -l)"
  started_ms="$(worker_monotonic_ms)"
  state="$(docker inspect --format '{{.State.Running}}' "$worker_container")"
  if [ "$state" != "true" ]; then
    echo "::error::${worker_stop_label} ${stop}: the worker container was not running before the stop (Running=${state})." >&2
    return 1
  fi
  if [ -n "$hold_ms" ]; then
    helper_file="$RUNNER_TEMP/devmirror-worker-stop-helper"
    rm -f -- "$helper_file"
    (
      set +e
      seen=none probe_done=none released=0 release_done=0
      # The whole log is replayed and the lines before the boundary are
      # skipped, so no line of this stop can be missed and none of an
      # earlier stop can match. The lines are counted by read, which does
      # not buffer (tail would hold them back until the log ends).
      line_number=0 found=no
      while IFS= read -r line; do
        line_number="$(( line_number + 1 ))"
        if [ "$line_number" -gt "$boundary" ] && [ "$line" = "$worker_sigterm_line" ]; then
          found=yes
          break
        fi
      done < <(timeout 20 docker logs --follow "$worker_container" 2>&1)
      if [ "$found" = "yes" ]; then
        seen="$(worker_monotonic_ms)"
        worker_trigger_fire heartbeat
        if [ "$worker_stop_hold_release" = never ]; then
          # The job stays held: the probe must finish within <hold ms>.
          while [ "$(( $(worker_monotonic_ms) - seen ))" -lt "$hold_ms" ]; do
            if grep -q '^health=' "$RUNNER_TEMP/devmirror-trigger-heartbeat.out" 2> /dev/null; then
              probe_done="$(worker_monotonic_ms)"
              break
            fi
            sleep 0.01
          done
          released=never release_done=never
        else
          # The probe must have finished before the release: poll its output.
          while [ "$(( $(worker_monotonic_ms) - seen ))" -lt "$hold_ms" ]; do
            if [ "$probe_done" = none ] && grep -q '^health=' "$RUNNER_TEMP/devmirror-trigger-heartbeat.out" 2> /dev/null; then
              probe_done="$(worker_monotonic_ms)"
            fi
            sleep 0.01
          done
          if [ "$probe_done" = none ] && grep -q '^health=' "$RUNNER_TEMP/devmirror-trigger-heartbeat.out" 2> /dev/null; then
            probe_done=late
          fi
          released="$(worker_monotonic_ms)"
          worker_trigger_fire release
          release_output="$(worker_trigger_wait release 10000)" || release_output="<failed: ${release_output}>"
          release_done="$(worker_monotonic_ms)"
        fi
      else
        worker_trigger_fire heartbeat skip
        if [ "$worker_stop_hold_release" != never ]; then
          worker_trigger_fire release skip
          worker_trigger_wait release 10000 > /dev/null
        fi
      fi
      probe_output="$(worker_trigger_wait heartbeat 10000)"
      file_state="$(sed -nE 's/^file=(absent|present) waited=[0-9]+$/\1/p' <<< "$probe_output")"
      waited="$(sed -nE 's/^file=(absent|present) waited=([0-9]+)$/\2/p' <<< "$probe_output")"
      health="$(sed -n 's/^health=//p' <<< "$probe_output")"
      # A probe that did not run (the worker had exited) reads as "unknown",
      # never as "absent" or exit 1.
      printf '%s %s %s %s %s %s %s\n' "$seen" "$probe_done" "${file_state:-unknown}" "${health:-unknown}" "$released" "$release_done" "${waited:-unknown}" > "$helper_file"
      printf '%s' "${release_output:-}" > "$helper_file.release"
    ) &
    helper_pid=$!
    worker_stop_pids+=("$helper_pid")
  fi
  # docker wait starts before the stop and supplies the exit code only; the
  # exit's time comes from the daemon (.State.FinishedAt).
  wait_file="$RUNNER_TEMP/devmirror-worker-wait"
  rm -f -- "$wait_file"
  (
    result="$(timeout 30 docker wait "$worker_container")"
    printf '%s\n' "$result" > "$wait_file"
  ) &
  wait_pid=$!
  worker_stop_pids+=("$wait_pid")
  if [ "$worker_stop_via" = docker ]; then
    if ! docker stop "$worker_container" > /dev/null; then
      worker_stop_failed "the stop command failed."
    fi
  elif ! "${compose[@]}" stop --timeout 10 worker; then
    worker_stop_failed "the stop command failed."
  fi
  command_ms="$(( $(worker_monotonic_ms) - started_ms ))"
  if wait "$wait_pid"; then
    read -r exit_code < "$wait_file" || true
  fi
  rm -f -- "$wait_file"
  if [ -n "$helper_pid" ]; then
    wait "$helper_pid" || true
    read -r helper_seen helper_probe_done helper_file_state helper_health helper_released_ms helper_release_done_ms helper_waited < "$helper_file" || true
    helper_release_output="$(cat "$helper_file.release" 2> /dev/null || true)"
    rm -f -- "$helper_file" "$helper_file.release"
  fi
  if ! [[ "$exit_code" =~ ^[0-9]+$ ]]; then
    echo "::error::${worker_stop_label} ${stop}: docker wait did not report the exit within 30 s." >&2
    return 1
  fi

  # The container has exited, with code 0, from both sources, in time.
  if [ "$exit_code" != "$worker_stop_expected_exit" ]; then
    worker_stop_failed "docker wait reported exit code ${exit_code}, not ${worker_stop_expected_exit} (137 means Docker killed it).$([ "$exit_code" = 137 ] && printf '%s' "$worker_stop_kill_advice")"
  fi
  read -r running inspect_exit_code finished_at <<< "$(docker inspect --format '{{.State.Running}} {{.State.ExitCode}} {{.State.FinishedAt}}' "$worker_container")"
  state="${running} ${inspect_exit_code}"
  if [ "$state" != "false ${worker_stop_expected_exit}" ]; then
    worker_stop_failed "docker inspect reported Running and ExitCode \"${state}\", not \"false ${worker_stop_expected_exit}\"."
  fi
  if [ "$(( command_ms + worker_monotonic_resolution_ms ))" -ge "$worker_stop_command_limit_ms" ]; then
    worker_stop_failed "the stop command took ${command_ms} ms, not within ${worker_stop_command_limit_ms} ms."
  fi

  # This stop's log lines only, also with the daemon's timestamps (the same
  # lines in the same order, each prefixed with its time and a space).
  timestamped="$(docker logs --timestamps "$worker_container" 2>&1 | tail -n "+$(( boundary + 1 ))")"
  window="$(sed -E 's/^[^ ]+ //' <<< "$timestamped")"
  sigterm_matches="$(grep -nxF -- "$worker_sigterm_line" <<< "$window" || true)"
  complete_matches="$(grep -nxE -- "$worker_complete_pattern" <<< "$window" || true)"
  count="$(grep -c . <<< "$sigterm_matches" || true)"
  if [ "$count" != "1" ]; then
    worker_stop_failed "expected exactly one \"${worker_sigterm_line}\" line after the stop began; found ${count}."
  fi
  count="$(grep -c . <<< "$complete_matches" || true)"
  if [ "$worker_stop_outcome" = deadline ]; then
    if [ "$count" != "0" ]; then
      worker_stop_failed "expected no \"DevMirror worker shutdown complete in <N> ms\" line on the deadline path; found ${count}."
    fi
  elif [ "$count" != "1" ]; then
    worker_stop_failed "expected exactly one \"DevMirror worker shutdown complete in <N> ms\" line after the stop began; found ${count}."
  fi
  n_ms=""
  if [ "$worker_stop_outcome" != deadline ] && [ "$(grep -c . <<< "$sigterm_matches" || true)" = "1" ] && [ "$count" = "1" ]; then
    sigterm_at="${sigterm_matches%%:*}"
    complete_at="${complete_matches%%:*}"
    n_ms="$(sed -E 's/^[0-9]+:DevMirror worker shutdown complete in ([0-9]+) ms$/\1/' <<< "$complete_matches")"
    if [ "$complete_at" -le "$sigterm_at" ]; then
      worker_stop_failed "the shutdown-complete line came before the SIGTERM line."
    fi
    if [ "$n_ms" -lt "$n_min" ] || [ "$n_ms" -ge "$n_limit" ]; then
      worker_stop_failed "the worker logged shutdown complete in ${n_ms} ms, expected at least ${n_min} ms and below ${n_limit} ms."
    fi
  fi
  # The 5 s window, from the daemon's times only: this stop's SIGTERM line
  # (the one counted above) to .State.FinishedAt.
  if [ "$(grep -c . <<< "$sigterm_matches" || true)" = "1" ]; then
    sigterm_time="$(sed -n "${sigterm_matches%%:*}p" <<< "$timestamped" | cut -d ' ' -f 1)"
    if sigterm_to_exit_ms="$(worker_elapsed_ms "$sigterm_time" "$finished_at")"; then
      if [ "$sigterm_to_exit_ms" -ge "$worker_stop_exit_limit_ms" ]; then
        worker_stop_failed "the worker exited ${sigterm_to_exit_ms} ms after its SIGTERM line (Docker's times: SIGTERM line ${sigterm_time}, FinishedAt ${finished_at}), not within ${worker_stop_exit_limit_ms} ms (${worker_stop_exit_limit_reason})."
      fi
      if [ "$worker_stop_exit_min_ms" -gt 0 ] && [ "$sigterm_to_exit_ms" -lt "$worker_stop_exit_min_ms" ]; then
        worker_stop_failed "the worker exited ${sigterm_to_exit_ms} ms after its SIGTERM line (Docker's times: SIGTERM line ${sigterm_time}, FinishedAt ${finished_at}), expected at least ${worker_stop_exit_min_ms} ms (${worker_stop_exit_min_reason})."
      fi
    else
      worker_stop_failed "could not compute the time from the SIGTERM line (\"${sigterm_time}\") to FinishedAt (\"${finished_at}\"): unreadable, or FinishedAt is earlier."
      sigterm_to_exit_ms=""
    fi
  fi
  count="$(grep -cF -- "$worker_force_kill_text" <<< "$window" || true)"
  if [ "$count" != "0" ]; then
    worker_stop_failed "tsx force-killed the worker (found ${count} \"${worker_force_kill_text}\" line(s)); after a force kill tsx exits 0, so the exit code proves nothing."
  fi
  count="$(grep -cxF -- "$worker_abandon_line" <<< "$window" || true)"
  if [ "$worker_stop_abandon_expected" = "0" ]; then
    if [ "$count" != "0" ]; then
      worker_stop_failed "the worker abandoned its active job (found ${count} \"the active job did not finish\" line(s))."
    fi
  elif [ "$count" != "$worker_stop_abandon_expected" ]; then
    worker_stop_failed "expected exactly one \"${worker_abandon_line}\" line after the stop began; found ${count}."
  fi
  if [ "$worker_stop_outcome" = deadline ]; then
    worker_stop_deadline_lines
  else
    count="$(grep -cE -- '^DevMirror worker shutdown (failed: |exceeded its deadline)' <<< "$window" || true)"
    if [ "$count" != "0" ]; then
      worker_stop_failed "the worker logged ${count} \"shutdown failed\" or \"exceeded its deadline\" line(s)."
    fi
  fi

  # The held job: checked while it was still running, then released.
  if [ -n "$hold_ms" ]; then
    if ! [[ "$helper_seen" =~ ^[0-9]+$ ]]; then
      worker_stop_failed "the hold helper never saw this stop's SIGTERM line, so the held job was not released by it."
    else
      # Strict: the file must be seen gone before the bound; a file still
      # there at the bound, or first seen gone at or after it, fails.
      if [ "$helper_file_state" = "absent" ] && [[ "$helper_waited" =~ ^[0-9]+$ ]] && [ "$helper_waited" -ge "$worker_heartbeat_removal_bound_ms" ]; then
        worker_stop_failed "the heartbeat file ${worker_heartbeat_file} was first seen gone ${helper_waited} ms after the heartbeat probe started, not within ${worker_heartbeat_removal_bound_ms} ms (${worker_heartbeat_bound_reason}); it must be removed when shutdown starts."
      elif [ "$helper_file_state" != "absent" ] || ! [[ "$helper_waited" =~ ^[0-9]+$ ]]; then
        worker_stop_failed "the heartbeat file ${worker_heartbeat_file} was ${helper_file_state} ${helper_waited} ms after the heartbeat probe started (the probe waits up to ${worker_heartbeat_removal_bound_ms} ms: ${worker_heartbeat_bound_reason}); it must be removed when shutdown starts."
      fi
      if [ "$helper_health" != "1" ]; then
        worker_stop_failed "the health command exited ${helper_health} during shutdown, expected 1."
      fi
      if [ "$worker_stop_hold_release" = never ]; then
        if ! [[ "$helper_probe_done" =~ ^[0-9]+$ ]]; then
          worker_stop_failed "the heartbeat probe did not finish within ${hold_ms} ms of the SIGTERM line (${helper_probe_done:-none}), so it did not check the worker while the job was held."
        fi
      elif ! [[ "$helper_probe_done" =~ ^[0-9]+$ ]]; then
        worker_stop_failed "the heartbeat probe did not finish before the held job was released (${helper_probe_done:-none}), so it did not check the worker while the job was held."
      fi
      if [ "$worker_stop_hold_release" != never ] && [ "$helper_release_output" != "$release_expected" ]; then
        release_shown="$(tr '\n' ' ' <<< "$helper_release_output" | sed -E 's/^ +//; s/ +$//' | cut -c1-200)"
        worker_stop_failed "the release of the held job printed ${release_shown:+\"}${release_shown:-<nothing>}${release_shown:+\"}, expected \"${release_expected}\"."
      fi
      if [ "$worker_stop_hold_release" = never ]; then
        echo "${worker_stop_label} ${stop}: SIGTERM line seen $(( helper_seen - started_ms )) ms after the stop began; heartbeat file ${helper_file_state} after ${helper_waited} ms (bound ${worker_heartbeat_removal_bound_ms} ms), health command exit ${helper_health}$([[ "$helper_probe_done" =~ ^[0-9]+$ ]] && echo " ($(( helper_probe_done - helper_seen )) ms after the SIGTERM line was seen)"); the held job was never released (held to the deadline)."
      else
        echo "${worker_stop_label} ${stop}: SIGTERM line seen $(( helper_seen - started_ms )) ms after the stop began; heartbeat file ${helper_file_state} after ${helper_waited} ms (bound ${worker_heartbeat_removal_bound_ms} ms), health command exit ${helper_health}$([[ "$helper_probe_done" =~ ^[0-9]+$ ]] && echo " ($(( helper_probe_done - helper_seen )) ms after the SIGTERM line was seen)"); release of the held job fired $(( helper_released_ms - helper_seen )) ms and finished $(( helper_release_done_ms - helper_seen )) ms after the SIGTERM line was seen (${hold_ms} ms planned)."
      fi
    fi
  fi

  if [ "$worker_stop_outcome" = deadline ]; then
    echo "${worker_stop_label} ${stop}: exit code ${exit_code}; SIGTERM line to exit ${sigterm_to_exit_ms:-<unknown>} ms by Docker's times (range ${worker_stop_exit_min_ms} <= t < ${worker_stop_exit_limit_ms}${sigterm_to_exit_ms:+, margins $(( sigterm_to_exit_ms - worker_stop_exit_min_ms )) ms and $(( worker_stop_exit_limit_ms - sigterm_to_exit_ms )) ms}); abandonment +${deadline_abandon_ms:-?} ms, failed +${deadline_failed_ms:-?} ms, deadline +${deadline_exceeded_ms:-?} ms after the SIGTERM line; stop command ${command_ms} ms (limit ${worker_stop_command_limit_ms} ms, margin $(( worker_stop_command_limit_ms - command_ms )) ms)."
    [ "$failures" = "0" ]
    return
  fi
  echo "${worker_stop_label} ${stop}: exit code ${exit_code}; SIGTERM line to exit ${sigterm_to_exit_ms:-<unknown>} ms by Docker's times (limit ${worker_stop_exit_limit_ms} ms${sigterm_to_exit_ms:+, margin $(( worker_stop_exit_limit_ms - sigterm_to_exit_ms )) ms}); shutdown complete in ${n_ms:-<none>} ms (range ${n_min} <= N < ${n_limit}${n_ms:+, margins $(( n_ms - n_min )) ms and $(( n_limit - n_ms )) ms}); stop command ${command_ms} ms (limit ${worker_stop_command_limit_ms} ms, margin $(( worker_stop_command_limit_ms - command_ms )) ms)."
  [ "$failures" = "0" ]
}

# worker_start_and_wait_healthy <stop>: starts the stopped worker again and
# requires it healthy within 60 s.
worker_start_and_wait_healthy() {
  local stop="$1" started_ms status="" elapsed_ms
  started_ms="$(worker_monotonic_ms)"
  "${compose[@]}" start worker
  while :; do
    status="$(docker inspect --format '{{.State.Health.Status}}' "$worker_container" 2> /dev/null || true)"
    elapsed_ms="$(( $(worker_monotonic_ms) - started_ms ))"
    if [ "$status" = "healthy" ]; then break; fi
    if [ "$elapsed_ms" -ge "$worker_healthy_again_limit_ms" ]; then
      echo "::error::${worker_stop_label} ${stop}: the worker was not healthy within ${worker_healthy_again_limit_ms} ms after it was started again (status ${status:-unknown})." >&2
      return 1
    fi
    sleep 0.5
  done
  echo "${worker_stop_label} ${stop}: healthy again ${elapsed_ms} ms after it was started (limit ${worker_healthy_again_limit_ms} ms, margin $(( worker_healthy_again_limit_ms - elapsed_ms )) ms)."
}
