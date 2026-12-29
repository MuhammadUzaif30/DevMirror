#!/usr/bin/env bash
# CI smoke step 02: database roles and migrations.
# Run by .github/workflows/ci.yml (one workflow step per script, in
# number order); moved verbatim from the former single smoke step.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

# Every role password file is required: without one the wrapper stops before
# Compose runs and names the variable.
for variable in DEVMIRROR_POSTGRES_MIGRATOR_PASSWORD_FILE DEVMIRROR_POSTGRES_API_PASSWORD_FILE DEVMIRROR_POSTGRES_WORKER_PASSWORD_FILE; do
  if refusal="$(env -u "$variable" "${compose[@]}" config --quiet 2>&1)" || ! grep -qF "Set ${variable} to an existing regular file" <<< "$refusal"; then
    echo "::error::The Compose wrapper did not refuse a missing ${variable} with its message." >&2
    exit 1
  fi
done
echo "The Compose wrapper refuses each missing role password file by name."

# Migrations are a one-off command, never run by the API on start.
# On the fresh database the check must fail, then pass after migrating.
if "${compose[@]}" run --rm migrate npm run migrate:check; then
  echo "migrate:check unexpectedly passed on a fresh database" >&2
  exit 1
fi
"${compose[@]}" run --rm migrate
"${compose[@]}" run --rm migrate npm run migrate:status
"${compose[@]}" run --rm migrate npm run migrate:check

# The exact privilege matrix, every granted right and every refusal, in the
# db-roles container (the only one with all four password files).
expect_gated_tests "database privileges" 182 \
  "${compose[@]}" run --rm --no-deps -T -e NO_COLOR=1 -e XDG_DATA_HOME=/tmp/vitest-data -e DEVMIRROR_RUN_DB_PRIVILEGES=1 \
  db-roles node_modules/.bin/vitest run --configLoader runner apps/api/tests/db-privileges.integration.test.ts

# The analysis SQL, as the roles that use it: races, limits, retention. The
# running worker would claim the tests' runs, so it is stopped meanwhile.
"${compose[@]}" stop worker
expect_gated_tests "analysis store" 69 \
  "${compose[@]}" run --rm --no-deps -T -e NO_COLOR=1 -e XDG_DATA_HOME=/tmp/vitest-data -e DEVMIRROR_RUN_DB_PRIVILEGES=1 \
  db-roles node_modules/.bin/vitest run --configLoader runner apps/api/tests/analysis-store.integration.test.ts
expect_gated_tests "analysis service" 13 \
  "${compose[@]}" run --rm --no-deps -T -e NO_COLOR=1 -e XDG_DATA_HOME=/tmp/vitest-data -e DEVMIRROR_RUN_DB_PRIVILEGES=1 \
  db-roles node_modules/.bin/vitest run --configLoader runner apps/api/tests/analysis-service.integration.test.ts
expect_gated_tests "analysis graph" 31 \
  "${compose[@]}" run --rm --no-deps -T -e NO_COLOR=1 -e XDG_DATA_HOME=/tmp/vitest-data -e DEVMIRROR_RUN_DB_PRIVILEGES=1 \
  db-roles node_modules/.bin/vitest run --configLoader runner apps/api/tests/analysis-graph.integration.test.ts
expect_gated_tests "analysis flows" 15 \
  "${compose[@]}" run --rm --no-deps -T -e NO_COLOR=1 -e XDG_DATA_HOME=/tmp/vitest-data -e DEVMIRROR_RUN_DB_PRIVILEGES=1 \
  db-roles node_modules/.bin/vitest run --configLoader runner apps/api/tests/analysis-flows.integration.test.ts
expect_gated_tests "AI request limits" 12 \
  "${compose[@]}" run --rm --no-deps -T -e NO_COLOR=1 -e XDG_DATA_HOME=/tmp/vitest-data -e DEVMIRROR_RUN_DB_PRIVILEGES=1 \
  db-roles node_modules/.bin/vitest run --configLoader runner apps/api/tests/explanations-limits.integration.test.ts
expect_gated_tests "explanation store" 27 \
  "${compose[@]}" run --rm --no-deps -T -e NO_COLOR=1 -e XDG_DATA_HOME=/tmp/vitest-data -e DEVMIRROR_RUN_DB_PRIVILEGES=1 \
  db-roles node_modules/.bin/vitest run --configLoader runner apps/api/tests/explanations-store.integration.test.ts
expect_gated_tests "explanation job" 10 \
  "${compose[@]}" run --rm --no-deps -T -e NO_COLOR=1 -e XDG_DATA_HOME=/tmp/vitest-data -e DEVMIRROR_RUN_DB_PRIVILEGES=1 \
  db-roles node_modules/.bin/vitest run --configLoader runner apps/api/tests/explanations-job.integration.test.ts
"${compose[@]}" up --detach --wait --no-deps worker

# The role setup itself, on a throwaway server.
bash "$(dirname "${BASH_SOURCE[0]}")/db-roles-scratch.sh" devmirror-ci-db-roles
