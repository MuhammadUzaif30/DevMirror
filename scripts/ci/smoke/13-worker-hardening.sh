#!/usr/bin/env bash
# CI smoke step 13: worker hardening and no published ports (Docker
# acceptance criteria 7 and 13; proofs H1-H14, P1-P2).
# Run by .github/workflows/ci.yml (one workflow step per script, in
# number order).
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
source "$(dirname "${BASH_SOURCE[0]}")/worker-hardening.sh"

# Steps 10-12 leave PostgreSQL and the API stopped, and step 12 altered the
# API container's DNS. The worker steps (13-16) need PostgreSQL, and step 14
# needs a running API as a live control: start PostgreSQL and a fresh API
# container (the worker keeps running throughout).
# Each must be healthy within 120 s (Compose's --wait), and the API must then
# report both dependencies ok (wait_for_ready, lib.sh, 30 s), before any
# hardening check runs.
if ! "${compose[@]}" up --detach --wait --wait-timeout 120 postgres; then
  echo "::error::Worker steps: PostgreSQL was not healthy within 120 s after being started again." >&2
  exit 1
fi
if ! "${compose[@]}" up --detach --wait --wait-timeout 120 --no-deps --force-recreate api; then
  echo "::error::Worker steps: the fresh API container was not healthy within 120 s." >&2
  exit 1
fi
for service in postgres api; do
  service_health="$(docker inspect --format '{{.State.Health.Status}}' "$("${compose[@]}" ps --quiet "$service")" 2> /dev/null || true)"
  if [ "$service_health" != "healthy" ]; then
    echo "::error::Worker steps: ${service} is ${service_health:-not running}, expected healthy." >&2
    exit 1
  fi
done
if ! wait_for_ready; then
  echo "::error::Worker steps: the fresh API did not report PostgreSQL and Redis ok within 30 s." >&2
  exit 1
fi

# All checks run on the RUNNING worker: its configuration from docker
# inspect (H1-H10, P1), docker port (P2) and, through docker exec, what the
# kernel enforces in it (H11-H14). Every finding is reported before the step
# fails. tests/ci/worker-hardening.test.sh proves that each check fails for
# a weakened copy.
worker_container="$("${compose[@]}" ps --quiet worker)"
test -n "$worker_container"
test "$(docker inspect --format '{{.State.Running}}' "$worker_container")" = "true"

failures=0
worker_hardening_config_failures "$(docker inspect "$worker_container")" worker || failures=$((failures + 1))
worker_ports_failures "$worker_container" worker || failures=$((failures + 1))
worker_hardening_live_failures "$worker_container" worker || failures=$((failures + 1))
if [ "$failures" != 0 ]; then
  exit 1
fi
echo "Worker hardening: read-only root, /tmp tmpfs (${worker_hardening_expected_tmpfs}; live rw,nosuid,nodev,noexec), no capabilities, no-new-privileges, user 1000:1000, 1 GiB, 1 CPU, 256 pids, stop timeout 10 s, no published port; a write outside /tmp fails with EROFS, a write to /tmp succeeds."

# Live control: the same checks must fail for the redis container, which is
# not hardened like the worker and publishes 127.0.0.1:6379. A checker that
# passes everything would fail here.
redis_container="$("${compose[@]}" ps --quiet redis)"
test -n "$redis_container"
redis_output="$(worker_hardening_config_failures "$(docker inspect "$redis_container")" redis || true)"
for expected in \
  "::error::Worker hardening (redis): HostConfig.ReadonlyRootfs is false, expected true." \
  "::error::Worker ports (redis): HostConfig.PortBindings publishes 127.0.0.1:6379 for 6379/tcp."; do
  if ! grep -qxF -- "$expected" <<< "$redis_output"; then
    echo "::error::Worker hardening: the check did not report \"${expected}\" for the redis container." >&2
    exit 1
  fi
done
if worker_ports_failures "$redis_container" redis > /dev/null; then
  echo "::error::Worker ports: docker port printed nothing for the redis container, which publishes 6379." >&2
  exit 1
fi
echo "Worker hardening: the same checks fail for the redis container, as expected (not read-only, publishes 127.0.0.1:6379)."
