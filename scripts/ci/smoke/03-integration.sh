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
expect_gated_tests "migrations" 10 \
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

# Deleting in the background, across a crash. The repository has as many
# relations and symbols as one result may have (written without the checks of
# foreign keys, which only the superuser can leave out). It is marked like the API
# does it; the worker is killed in the middle, and the next one has to finish.
psql_ci "INSERT INTO users (id, display_name) VALUES ('${analysis_user}', 'CI');
  INSERT INTO usage_records (user_id, operation_type, units_consumed) VALUES ('${analysis_user}', 'analysis', 1);"
deleted_repository="$(psql_ci "INSERT INTO repositories (owner_user_id, github_repo_id, full_name, visibility, default_branch, last_commit_sha)
  VALUES ('${analysis_user}', 1, 'ci-owner/ci-repository', 'public', 'main', repeat('a', 40)) RETURNING id;")"
psql_ci "SET session_replication_role = replica;
  INSERT INTO analysis_runs (user_id, requested_name, repository_id, status, engine_version, commit_sha, summary, completed_at)
  SELECT owner_user_id, full_name, id, 'COMPLETED', 'ci', last_commit_sha, '{}', now() FROM repositories WHERE id = '${deleted_repository}';
  INSERT INTO analysis_files (analysis_id, path, content_hash, size_bytes, line_count, is_generated)
  SELECT r.id, 'f' || n, repeat('a', 64), 1, 1, false FROM analysis_runs r, generate_series(1, 100) n WHERE r.repository_id = '${deleted_repository}';
  INSERT INTO symbols (file_id, position, kind, name, qualified_name, start_line, end_line, is_exported)
  SELECT f.id, n, 'function', 'f', 'f', 1, 1, false FROM analysis_files f, generate_series(0, 1499) n WHERE f.analysis_id = (SELECT id FROM analysis_runs WHERE repository_id = '${deleted_repository}');
  INSERT INTO relations (analysis_id, position, type, source_file_id, source_position, target_file_id, target_position, method, confidence, is_type_only, start_line, end_line, occurrences)
  SELECT f.analysis_id, (row_number() OVER ()) - 1, 'CALLS', f.id, n % 1500, f.id, n % 1499, 'local', 'detected', false, 1, 1, 1
  FROM analysis_files f, generate_series(0, 1999) n WHERE f.analysis_id = (SELECT id FROM analysis_runs WHERE repository_id = '${deleted_repository}');"
deleted_rows() {
  psql_ci "SELECT (SELECT count(*) FROM relations r JOIN analysis_runs a ON a.id = r.analysis_id WHERE a.repository_id = '${deleted_repository}')
    + (SELECT count(*) FROM symbols s JOIN analysis_files f ON f.id = s.file_id JOIN analysis_runs a ON a.id = f.analysis_id WHERE a.repository_id = '${deleted_repository}');"
}
test "$(deleted_rows)" = "350000"
worker_container="$("${compose[@]}" ps --quiet worker)"
psql_ci "SET ROLE devmirror_api; UPDATE repositories SET delete_requested_at = now() WHERE id = '${deleted_repository}';"
# Returns as soon as the first step is committed, at the latest after 20 s.
psql_ci "DO \$\$ BEGIN FOR i IN 1..400 LOOP
  EXIT WHEN (SELECT count(*) FROM relations r JOIN analysis_runs a ON a.id = r.analysis_id WHERE a.repository_id = '${deleted_repository}') < 200000;
  PERFORM pg_sleep(0.05); END LOOP; END \$\$;"
docker kill --signal KILL "$worker_container" > /dev/null
test "$(docker inspect --format '{{.State.Running}} {{.State.ExitCode}}' "$worker_container")" = "false 137"
# PostgreSQL still ends the statement of a client that is gone.
psql_ci "DO \$\$ BEGIN FOR i IN 1..400 LOOP
  EXIT WHEN NOT EXISTS (SELECT 1 FROM pg_stat_activity WHERE usename = 'devmirror_worker');
  PERFORM pg_sleep(0.05); PERFORM pg_stat_clear_snapshot(); END LOOP; END \$\$;"
rows_left="$(deleted_rows)"
if [ "$rows_left" -le 0 ] || [ "$rows_left" -ge 350000 ]; then
  echo "::error::Background delete: expected a part of the 350000 rows after the worker was killed; got ${rows_left}." >&2
  exit 1
fi
sleep 3
test "$(deleted_rows)" = "$rows_left"
"${compose[@]}" up --detach --wait --no-deps worker
for _ in $(seq 1 180); do
  repositories_left="$(psql_ci "SELECT count(*) FROM repositories WHERE id = '${deleted_repository}';")"
  [ "$repositories_left" = "0" ] && break
  sleep 1
done
deletion_state="$(psql_ci "SELECT (SELECT count(*) FROM repositories WHERE owner_user_id = '${analysis_user}') || ' ' || (SELECT count(*) FROM analysis_runs WHERE user_id = '${analysis_user}')
  || ' ' || (SELECT count(*) FROM relations) || ' ' || (SELECT count(*) FROM symbols) || ' ' || (SELECT count(*) FROM usage_records WHERE user_id = '${analysis_user}');")"
if [ "$deletion_state" != "0 0 0 0 1" ]; then
  echo "::error::Background delete after a crash: expected no repository, run, relation or symbol and one usage record ('0 0 0 0 1'); got '${deletion_state}'." >&2
  exit 1
fi
deletion_log="$("${compose[@]}" logs --no-color worker)"
test "$(grep -cF "repository ${deleted_repository}: deleted." <<< "$deletion_log")" = "1"
psql_ci "DELETE FROM users WHERE id = '${analysis_user}';"
echo "Background delete: worker killed (exit 137) with ${rows_left} of 350000 rows left; the next worker deleted the rest; the usage record is still there."
