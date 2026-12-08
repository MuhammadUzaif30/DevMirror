#!/usr/bin/env bash
# Negative controls for the worker Redis identity check (proofs I1/I2).
#
# Sources scripts/ci/smoke/worker-identity.sh, the same file the CI smoke
# step 14 sources, and feeds it CLIENT LIST text: the measured, correct list
# must pass (positive control); each wrong list must fail, with the expected
# message. No Docker and no Redis needed.
#
# Usage: bash tests/ci/worker-identity.test.sh   (CI runs it after "Run tests")
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
if ! grep -qxF 'source "$(dirname "${BASH_SOURCE[0]}")/worker-identity.sh"' "$repo_root/scripts/ci/smoke/14-worker-identity.sh"; then
  echo "scripts/ci/smoke/14-worker-identity.sh does not source worker-identity.sh" >&2
  exit 1
fi
# shellcheck source=scripts/ci/smoke/worker-identity.sh
source "$repo_root/scripts/ci/smoke/worker-identity.sh"

ip="172.18.0.5"
# One CLIENT LIST line in Redis 8's format (only the fields the check reads
# matter): $1 address, $2 name, $3 user.
line() {
  printf 'id=%s addr=%s fd=9 name=%s age=10 idle=0 flags=N db=0 sub=0 psub=0 ssub=0 multi=-1 watch=0 qbuf=0 qbuf-free=0 argv-mem=0 multi-mem=0 rbs=1024 rbp=0 obl=0 oll=0 omem=0 tot-mem=1800 events=r cmd=ping user=%s redir=-1 resp=2 lib-name=ioredis lib-ver=5 laddr=172.18.0.2:6379\n' "$RANDOM" "$1" "$2" "$3"
}
named_a="devmirror:bull:YW5hbHlzaXM="
named_b="devmirror:bull:Y2xlYW51cA=="
ops_line="$(line 127.0.0.1:40000 "" ops)"
measured="$(line "$ip:41001" "" worker; line "$ip:41002" "" worker; line "$ip:41003" "$named_a" worker; line "$ip:41004" "" worker; line "$ip:41005" "$named_b" worker; printf '%s\n' "$ops_line")"
# The measured list with its Nth worker line ($1) removed.
without() { grep -vF ":4100$1 " <<< "$measured"; }

passed=0
failed=0
# case <description> <pass|fail> <client list> [ip] [message the output must contain]
case_() {
  local description="$1" expected="$2" list="$3" case_ip="${4:-$ip}" message="${5:-}" output status got verdict
  set +e
  output="$(worker_identity_failures "$list" "$case_ip" 2>&1)"
  status=$?
  set -e
  got=pass
  [ "$status" -eq 0 ] || got=fail
  verdict=OK
  if [ "$got" != "$expected" ]; then
    verdict=UNEXPECTED
  elif [ "$expected" = fail ] && [ -z "$message" ]; then
    verdict="UNEXPECTED (no expected message given)"
  elif [ -n "$message" ] && ! grep -qF -- "$message" <<< "$output"; then
    verdict="UNEXPECTED (wrong reason)"
  fi
  if [ "$verdict" = OK ]; then passed=$((passed + 1)); else failed=$((failed + 1)); fi
  printf '[%s] %s: expected %s, got %s\n' "$verdict" "$description" "$expected" "$got"
  [ -z "$output" ] || sed 's/^/      /' <<< "$output" | cut -c1-260
}

case_ "measured list: 5 worker connections, 2 named, 3 unnamed (positive control)" pass "$measured"
case_ "no connections at all" fail "" "$ip" "found 0 (user=worker: 0; other users: none"
case_ "only the ops connection that lists the clients" fail "$ops_line" "$ip" "found 0 (user=worker: 0"
case_ "4 connections (one unnamed missing)" fail "$(without 1)" "$ip" "found 4 (user=worker: 4"
case_ "6 connections (an extra unnamed worker connection)" fail "$(printf '%s\n' "$measured"; line "$ip:41006" "" worker)" "$ip" "found 6 (user=worker: 6"
case_ "one connection as default instead of worker" fail "$(without 1; line "$ip:41001" "" default)" "$ip" "user=worker: 4; other users: default"
case_ "one connection as api instead of worker" fail "$(without 2; line "$ip:41002" "" api)" "$ip" "user=worker: 4; other users: api"
case_ "a named connection missing its name" fail "$(without 3; line "$ip:41003" "" worker)" "$ip" "unnamed: 4"
case_ "an unexpected connection name" fail "$(without 1; line "$ip:41001" "devmirror:bull:other" worker)" "$ip" "named: ${named_a},${named_b},devmirror:bull:other; unnamed: 2"
case_ "a worker connection from another address as well" fail "$(printf '%s\n' "$measured"; line 172.18.0.9:42000 "" worker)" "$ip" "1 user=worker connection(s) from addresses other than the worker container (172.18.0.5): 172.18.0.9:42000"
case_ "address prefix trap: the connections come from 172.18.0.50" fail "$(sed "s/addr=$ip:/addr=172.18.0.50:/" <<< "$measured")" "$ip" "found 0"
case_ "address prefix trap, reversed: checking 172.18.0.50 against .5 connections" fail "$measured" "172.18.0.50" "found 0"
case_ "not an IPv4 address" fail "$measured" "not-an-ip" "\"not-an-ip\" is not an IPv4 address"
case_ "the red message tells how to re-measure" fail "" "$ip" "re-measure with: node scripts/dev-compose.mjs --project-name devmirror-ci exec -T redis"

echo "=== ${passed} as expected, ${failed} unexpected"
[ "$failed" -eq 0 ]
