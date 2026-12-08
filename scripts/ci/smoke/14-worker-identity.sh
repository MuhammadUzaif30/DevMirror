#!/usr/bin/env bash
# CI smoke step 14: worker Redis identity (proofs I1/I2).
# Run by .github/workflows/ci.yml (one workflow step per script, in
# number order).
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
source "$(dirname "${BASH_SOURCE[0]}")/worker-identity.sh"

# Every Redis connection from the worker container logs in as the
# least-privilege worker user, and the count is exact (measured; see
# worker-identity.sh), so zero connections or an extra one fail. CLIENT
# LIST runs as ops (lib.sh: the password is read with --askpass).
container_ip() {
  docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$1"
}
worker_container="$("${compose[@]}" ps --quiet worker)"
test -n "$worker_container"
test "$(docker inspect --format '{{.State.Health.Status}}' "$worker_container")" = "healthy"
worker_ip="$(container_ip "$worker_container")"

# Three samples, one second apart; each must pass on its own.
for sample in 1 2 3; do
  client_list="$(redis_cli client list)"
  assert_no_secrets "CLIENT LIST" "$client_list"
  worker_identity_failures "$client_list" "$worker_ip"
  echo "Worker identity, sample ${sample}: ${worker_identity_expected_count} connections from ${worker_ip}, all user=worker (2 named, 3 unnamed)."
  [ "$sample" = 3 ] || sleep 1
done

# Live controls through the same function: the frontend never connects to
# Redis (zero connections must fail), and the API logs in as api (a wrong
# user must fail). Each must fail with its own message.
expect_identity_refused() {
  local label="$1" ip="$2" expected="$3" output
  if output="$(worker_identity_failures "$(redis_cli client list)" "$ip")"; then
    echo "::error::Worker identity: the check passed for ${label} (${ip}); it must fail." >&2
    return 1
  fi
  if ! grep -qF -- "$expected" <<< "$output"; then
    echo "::error::Worker identity: the check failed for ${label} for another reason than \"${expected}\": $(head -n 1 <<< "$output" | cut -c1-200)" >&2
    return 1
  fi
  echo "Worker identity: the check fails for ${label} as expected (${expected})."
}
frontend_ip="$(container_ip "$("${compose[@]}" ps --quiet frontend)")"
api_ip="$(container_ip "$("${compose[@]}" ps --quiet api)")"
expect_identity_refused "the frontend container" "$frontend_ip" "found 0 (user=worker: 0"
expect_identity_refused "the API container" "$api_ip" "user=worker: 0; other users: api"
