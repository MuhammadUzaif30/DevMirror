#!/usr/bin/env bash
# CI smoke step 02: database roles and migrations.
# Run by .github/workflows/ci.yml (one workflow step per script, in
# number order); moved verbatim from the former single smoke step.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

# Step 01 started the stack without the three role password files: the roles
# must exist, restricted and without a login.
role_logins() {
  "${compose[@]}" exec -T postgres psql -U devmirror -d devmirror -v ON_ERROR_STOP=1 -tA -c "SELECT string_agg(rolname || ' ' || rolcanlogin || ' ' || (rolpassword IS NOT NULL), ', ' ORDER BY rolname) FROM pg_authid WHERE rolname LIKE 'devmirror\\_%';"
}
test "$(role_logins)" = "devmirror_api false false, devmirror_migrator false false, devmirror_worker false false"

# Migrations are a one-off command, never run by the API on start.
# On the fresh database the check must fail, then pass after migrating.
if "${compose_without_role_files[@]}" run --rm migrate npm run migrate:check; then
  echo "migrate:check unexpectedly passed on a fresh database" >&2
  exit 1
fi
"${compose_without_role_files[@]}" run --rm migrate
"${compose_without_role_files[@]}" run --rm migrate npm run migrate:status
"${compose_without_role_files[@]}" run --rm migrate npm run migrate:check

# With the role password files configured, the next up enables the logins.
"${compose[@]}" up --detach --wait --wait-timeout 180
test "$(role_logins)" = "devmirror_api true true, devmirror_migrator true true, devmirror_worker true true"

# The exact privilege matrix, every granted right and every refusal, in the
# db-roles container (the only one with all four password files).
expect_gated_tests "database privileges" 85 \
  "${compose[@]}" run --rm --no-deps -T -e NO_COLOR=1 -e XDG_DATA_HOME=/tmp/vitest-data -e DEVMIRROR_RUN_DB_PRIVILEGES=1 \
  db-roles node_modules/.bin/vitest run --configLoader runner apps/api/tests/db-privileges.integration.test.ts

# The role setup itself, on a throwaway server.
bash "$(dirname "${BASH_SOURCE[0]}")/db-roles-scratch.sh" devmirror-ci-db-roles
