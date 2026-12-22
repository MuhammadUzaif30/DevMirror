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

# One analysis end to end, submitted like the API does it (a PENDING row, as
# devmirror_api). CI configures no GitHub App, so it must fail with its fixed
# code: found by the worker in the database, queued, claimed and recorded.
analysis_user="00000000-0000-4000-8000-00000000c103"
psql_ci() {
  "${compose[@]}" exec -T postgres psql -U devmirror -d devmirror -v ON_ERROR_STOP=1 -qtA -c "$1"
}
psql_ci "INSERT INTO users (id, display_name) VALUES ('${analysis_user}', 'CI');"
analysis_run="$(psql_ci "SET ROLE devmirror_api; INSERT INTO analysis_runs (user_id, requested_name) VALUES ('${analysis_user}', 'ci-owner/ci-repository') RETURNING id;")"
for _ in $(seq 1 30); do
  analysis_state="$(psql_ci "SELECT status || ' ' || COALESCE(error_code, '-') || ' ' || starts FROM analysis_runs WHERE id = '${analysis_run}';")"
  case "$analysis_state" in FAILED* | COMPLETED* | CANCELLED*) break ;; esac
  sleep 1
done
if [ "$analysis_state" != "FAILED GITHUB_NOT_CONFIGURED 1" ]; then
  echo "::error::Analysis without GitHub: expected 'FAILED GITHUB_NOT_CONFIGURED 1'; got '${analysis_state}'." >&2
  exit 1
fi
analysis_log="$("${compose[@]}" logs --no-color worker)"
grep -qF "analysis ${analysis_run}: GITHUB_NOT_CONFIGURED (start 1 of 3)." <<< "$analysis_log"
if grep -qF "ci-repository" <<< "$analysis_log"; then
  echo "::error::The worker logged a repository name." >&2
  exit 1
fi
psql_ci "DELETE FROM users WHERE id = '${analysis_user}';"
echo "Analysis without GitHub: FAILED with GITHUB_NOT_CONFIGURED after one start; the log has the run's ID, not the repository's name."
