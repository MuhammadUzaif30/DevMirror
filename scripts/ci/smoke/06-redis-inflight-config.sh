#!/usr/bin/env bash
# CI smoke step 06: Redis in-flight secrets and configuration.
# Run by .github/workflows/ci.yml (one workflow step per script, in
# number order); moved verbatim from the former single smoke step.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

# redis-cli in flight: while a repeated PING runs as ops, its process
# is visible in the redis container, and neither its arguments nor
# its environment, nor any host process, contains a password.
redis_cli -r 50 -i 0.1 ping > /dev/null &
inflight_pid=$!
inflight_seen=""
for _ in $(seq 1 40); do
  inflight_text="$("${compose[@]}" exec -T redis sh -c 'for p in /proc/[0-9]*; do tr "\0" " " < "$p/cmdline" || true; echo; tr "\0" "\n" < "$p/environ" || true; done 2>/dev/null')"
  host_text="$(ps -eo args)"
  if grep -qF "redis-cli --user ops --askpass -r 50 -i 0.1 ping" <<< "$inflight_text"; then
    inflight_seen=1
    break
  fi
  sleep 0.1
done
wait "$inflight_pid"
test -n "$inflight_seen"
assert_no_secrets "a running redis-cli process (redis container)" "$inflight_text"
assert_no_secrets "host processes while redis-cli runs" "$host_text"
echo "Redis: a running redis-cli was seen; no password in its arguments, environment, or host processes."
test "$(redis_cli config get maxmemory-policy | tail -n 1)" = "noeviction"
# Docker acceptance criterion 12: AOF persistence is on.
test "$(redis_cli config get appendonly | tail -n 1)" = "yes"
test "$(redis_cli config get protected-mode | tail -n 1)" = "yes"
# The host port is bound to loopback only.
test "$("${compose[@]}" port redis 6379)" = "127.0.0.1:6379"
