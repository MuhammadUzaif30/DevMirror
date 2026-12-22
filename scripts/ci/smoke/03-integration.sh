#!/usr/bin/env bash
# CI smoke step 03: PostgreSQL, Redis and worker integration tests and one probe.
# Run by .github/workflows/ci.yml (one workflow step per script, in
# number order); moved verbatim from the former single smoke step.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

expect_gated_tests "PostgreSQL connectivity" 2 \
  "${compose[@]}" exec -T -e NO_COLOR=1 -e DEVMIRROR_RUN_POSTGRES_INTEGRATION=1 api npm test -- apps/api/tests/postgres.integration.test.ts
# The migration tests create and drop their own databases, which no runtime
# role may do: they run in the db-roles container (superuser as the admin
# path) and migrate as devmirror_migrator.
expect_gated_tests "migrations" 7 \
  "${compose[@]}" run --rm --no-deps -T -e NO_COLOR=1 -e XDG_DATA_HOME=/tmp/vitest-data -e DEVMIRROR_RUN_POSTGRES_INTEGRATION=1 \
  db-roles node_modules/.bin/vitest run --configLoader runner apps/api/tests/migrations.integration.test.ts
"${compose[@]}" exec -T -e DEVMIRROR_RUN_REDIS_INTEGRATION=1 api npm test -- apps/api/tests/redis.integration.test.ts

# Worker (Slice B2b): real BullMQ against the real ACL file, logged in
# as the worker user, inside the read-only worker container (npm is
# never run there). msgpackr's native addon is off (vitest.config.ts
# and the service environment). The root file system is read-only, so vitest loads its
# configuration without bundling it to disk (--configLoader runner)
# and keeps its data directory on the /tmp tmpfs.
"${compose[@]}" exec -T -e DEVMIRROR_RUN_WORKER_INTEGRATION=1 -e XDG_DATA_HOME=/tmp/vitest-data worker \
  node_modules/.bin/vitest run --configLoader runner apps/api/tests/worker.integration.test.ts
# devmirror_worker may not delete, so the superuser removes the test's rows.
"${compose[@]}" exec -T postgres psql -U devmirror -d devmirror -v ON_ERROR_STOP=1 -c "DELETE FROM worker_probe_results WHERE probe_id LIKE 'it-%';"
# One probe end to end: enqueued as the worker user, consumed by the
# running worker, persisted in PostgreSQL. (The retry and duplicate
# probe flows, hardening and graceful-stop proofs are Slice C.)
"${compose[@]}" exec -T worker node_modules/.bin/tsx apps/api/src/jobs/probe-cli.ts --probe-id ci-smoke
test "$("${compose[@]}" exec -T postgres psql -U devmirror -d devmirror -v ON_ERROR_STOP=1 -tA -c "SELECT attempts_made FROM worker_probe_results WHERE probe_id = 'ci-smoke';")" = "1"
