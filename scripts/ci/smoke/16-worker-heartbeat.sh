#!/usr/bin/env bash
# CI smoke step 16: worker heartbeat and health (proofs B0-B2): unhealthy
# while Redis is stopped, healthy again after it is back, without a restart.
# Run by .github/workflows/ci.yml (one workflow step per script, in
# number order).
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
source "$(dirname "${BASH_SOURCE[0]}")/worker-identity.sh"

# Bounds, from 10 local runs (Slice C1a, 2026-12-08), each with at least
# 2x headroom: unhealthy 29.4-33.9 s after `compose stop redis` returned
# (heartbeat file stale after 20 s, then three failed checks 5 s apart);
# healthy again 9.5-14.6 s after `compose start redis` returned.
unhealthy_bound_ms=75000
healthy_bound_ms=40000
# A heartbeat already in flight when Redis stops can still finish (PING
# timeout 2 s, interval 5 s), so the first file sample is taken at least
# 7 s after the stop command returned, the second 11 s after that.
first_sample_after_ms=7000
second_sample_gap_s=11

monotonic_ms() {
  local uptime
  read -r uptime _ < /proc/uptime
  echo "$(( 10#${uptime/./} * 10 ))"
}
worker_container="$("${compose[@]}" ps --quiet worker)"
test -n "$worker_container"
heartbeat_mtime() {
  docker exec "$worker_container" node -e "try { console.log(Math.round(require('fs').statSync('/tmp/devmirror-worker/heartbeat').mtimeMs)) } catch { console.log('missing') }"
}
health_status() {
  docker inspect --format '{{.State.Health.Status}}' "$worker_container"
}
started_and_restarts() {
  docker inspect --format '{{.State.StartedAt}} {{.RestartCount}}' "$worker_container"
}
# Polls until the worker's health is $1, for at most $2 ms after $3 (a
# monotonic start time). Prints the elapsed ms.
wait_for_health() {
  local wanted="$1" bound_ms="$2" started_ms="$3" elapsed_ms
  while :; do
    elapsed_ms="$(( $(monotonic_ms) - started_ms ))"
    if [ "$(health_status)" = "$wanted" ]; then
      echo "$elapsed_ms"
      return 0
    fi
    if [ "$elapsed_ms" -ge "$bound_ms" ]; then
      return 1
    fi
    sleep 0.25
  done
}

# B0, positive control: healthy, the last health check passed, and the
# heartbeat file is being rewritten (5 s interval, so within 6 s).
status="$(health_status)"
last_exit="$(docker inspect --format '{{json .State.Health.Log}}' "$worker_container" | node -e 'const log = JSON.parse(require("node:fs").readFileSync(0, "utf8")) || []; console.log(log.length ? log[log.length - 1].ExitCode : "none")')"
mtime_a="$(heartbeat_mtime)"
sleep 6
mtime_b="$(heartbeat_mtime)"
if [ "$status" != "healthy" ] || [ "$last_exit" != "0" ] || ! [[ "$mtime_a" =~ ^[0-9]+$ && "$mtime_b" =~ ^[0-9]+$ ]] || [ "$mtime_b" -le "$mtime_a" ]; then
  echo "::error::Worker heartbeat: not healthy before the outage (status ${status}, last check exit ${last_exit}, heartbeat file mtime ${mtime_a} -> ${mtime_b})." >&2
  exit 1
fi
before="$(started_and_restarts)"
echo "Worker heartbeat: healthy, last check passed, heartbeat rewritten within 6 s (positive control)."

# B1: with Redis stopped the heartbeat stops (the file is not rewritten) and
# the worker turns unhealthy.
"${compose[@]}" stop redis
stopped_ms="$(monotonic_ms)"
sleep "$(( first_sample_after_ms / 1000 ))"
while [ "$(( $(monotonic_ms) - stopped_ms ))" -lt "$first_sample_after_ms" ]; do sleep 0.1; done
first_sample_ms="$(( $(monotonic_ms) - stopped_ms ))"
mtime_1="$(heartbeat_mtime)"
sleep "$second_sample_gap_s"
mtime_2="$(heartbeat_mtime)"
if [ "$mtime_1" != "$mtime_2" ]; then
  echo "::error::Worker heartbeat: the heartbeat file was rewritten while Redis was stopped (mtime ${mtime_1} -> ${mtime_2}, first sample ${first_sample_ms} ms after the stop)." >&2
  exit 1
fi
if ! unhealthy_ms="$(wait_for_health unhealthy "$unhealthy_bound_ms" "$stopped_ms")"; then
  echo "::error::Worker heartbeat: still $(health_status) $(( unhealthy_bound_ms / 1000 )) s after Redis stopped (bound ${unhealthy_bound_ms} ms)." >&2
  exit 1
fi
echo "Worker heartbeat: file not rewritten between ${first_sample_ms} ms and $(( first_sample_ms + second_sample_gap_s * 1000 )) ms after Redis stopped; unhealthy after ${unhealthy_ms} ms (bound ${unhealthy_bound_ms} ms, margin $(( unhealthy_bound_ms - unhealthy_ms )) ms)."

# B2: Redis back; the worker turns healthy again on its own, without a
# restart, with the exact Redis identity again (reconnected as worker).
"${compose[@]}" start redis
started_ms="$(monotonic_ms)"
if ! healthy_ms="$(wait_for_health healthy "$healthy_bound_ms" "$started_ms")"; then
  echo "::error::Worker heartbeat: not healthy $(( healthy_bound_ms / 1000 )) s after Redis was started again (status $(health_status), bound ${healthy_bound_ms} ms)." >&2
  exit 1
fi
after="$(started_and_restarts)"
if [ "$after" != "$before" ]; then
  echo "::error::Worker heartbeat: the worker restarted during the outage (StartedAt and RestartCount ${before} -> ${after})." >&2
  exit 1
fi
echo "Worker heartbeat: healthy again ${healthy_ms} ms after Redis started (bound ${healthy_bound_ms} ms, margin $(( healthy_bound_ms - healthy_ms )) ms), without a restart."
worker_ip="$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$worker_container")"
for sample in 1 2 3; do
  worker_identity_failures "$(redis_cli client list)" "$worker_ip"
  [ "$sample" = 3 ] || sleep 1
done
echo "Worker heartbeat: after the outage the worker again has exactly ${worker_identity_expected_count} Redis connections, all user=worker (three samples)."
