# The production worker's graceful stops 3, 4 and 5: their profiles for
# stop_worker_gracefully (worker-graceful-stop.sh, sourced first). Today only
# the production stop simulation (tests/ci/worker-graceful-stop.test.sh
# production) uses them; the smoke steps that stop the real production worker
# follow in C2a-2b and use the same profiles, so the simulation tests exactly
# the steps' limits.
# The variables are read by worker-graceful-stop.sh (SC2034).
# shellcheck shell=bash disable=SC2034

# production_stop_profile <3|4|5>: sets the stop profile of
# worker-graceful-stop.sh for one production stop. Limits from the C2a spikes
# (2026-12-09 and 2026-12-10; PROJECT_CONTEXT.md 1a.3f), never widened
# without the owner. Plain `docker stop`, so the container's StopTimeout
# (10 s) is what is tested.
production_stop_profile() {
  worker_stop_label="Production worker stop"
  worker_stop_via=docker
  worker_stop_kill_advice=""
  worker_stop_exit_min_ms=0
  worker_stop_exit_min_reason=""
  worker_stop_outcome=complete
  worker_stop_hold_release=yes
  case "$1" in
    3)
      # The active job outlives the 5 s close and is released 6500 ms after
      # the SIGTERM line, before the 3 s resource close ends at 8 s: exit 0,
      # one abandonment line, N 6000-8000 ms (the step passes those).
      worker_stop_expected_exit=0
      worker_stop_exit_limit_ms=9000
      worker_stop_exit_limit_reason="the worker's 9 s hard deadline"
      worker_stop_abandon_expected=1
      ;;
    5)
      # Redis stopped, no job: exit 0, N below 3000 ms (the step passes it).
      worker_stop_expected_exit=0
      worker_stop_exit_limit_ms=5000
      worker_stop_exit_limit_reason="with Redis stopped the worker exits about 10 ms after SIGTERM"
      worker_stop_abandon_expected=0
      ;;
    4)
      # The active job is never released, so the connections cannot close:
      # the 9 s hard deadline ends the process with exit 1 before Docker's
      # 10 s kill. Exit 137, or 9700 ms or more on GitHub, comes back to the
      # owner as a proposal before any timeout change.
      worker_stop_expected_exit=1
      worker_stop_exit_min_ms=8500
      worker_stop_exit_min_reason="the 9 s hard deadline must end the stop"
      worker_stop_exit_limit_ms=9700
      worker_stop_exit_limit_reason="Docker's 10 s SIGKILL; at 9700 ms or more bring the owner a proposal before any timeout change"
      worker_stop_kill_advice=" Bring the owner a proposal before any timeout change."
      worker_stop_abandon_expected=1
      worker_stop_outcome=deadline
      worker_stop_hold_release=never
      ;;
    *)
      echo "production_stop_profile: unknown stop ${1:-<none>}; expected 3, 4 or 5." >&2
      return 1
      ;;
  esac
}
