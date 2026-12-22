#!/usr/bin/env bash
# Run by .github/workflows/ci.yml only when a CI smoke step failed, before
# "Clean up integration services" removes the containers. Moved from the
# former single smoke step's EXIT trap.
set -euo pipefail
# Print diagnostics before the containers are removed. Every
# command is allowed to fail so the original exit code is kept.
# Only status, health-check results and service output are
# printed; neither password is in any of them.
echo "::group::Compose diagnostics (a smoke step failed)"
node scripts/dev-compose.mjs --project-name devmirror-ci ps --all || true
for service in postgres redis db-roles api scanner worker frontend; do
  container_id="$(node scripts/dev-compose.mjs --project-name devmirror-ci ps --all --quiet "$service" 2>/dev/null || true)"
  if [ -n "$container_id" ]; then
    echo "--- ${service}: state and health-check results"
    docker inspect --format '{{json .State}}' "$container_id" || true
  fi
done
node scripts/dev-compose.mjs --project-name devmirror-ci logs --no-color --timestamps --tail 200 || true
# The production worker (step 19) is not a Compose container: printed only
# if it exists. Its environment holds only file paths, never a password.
if docker container inspect devmirror-ci-prodworker > /dev/null 2>&1; then
  echo "--- production worker (devmirror-ci-prodworker): state and health-check results"
  docker inspect --format '{{json .State}}' devmirror-ci-prodworker || true
  echo "--- production worker (devmirror-ci-prodworker): last 200 log lines"
  docker logs --timestamps --tail 200 devmirror-ci-prodworker 2>&1 || true
fi
echo "::endgroup::"
