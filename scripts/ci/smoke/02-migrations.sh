#!/usr/bin/env bash
# CI smoke step 02: migrations.
# Run by .github/workflows/ci.yml (one workflow step per script, in
# number order); moved verbatim from the former single smoke step.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

# Migrations are a one-off command, never run by the API on start.
# On the fresh database the check must fail, then pass after migrating.
if "${compose[@]}" run --rm api npm run migrate:check; then
  echo "migrate:check unexpectedly passed on a fresh database" >&2
  exit 1
fi
"${compose[@]}" run --rm api npm run migrate
"${compose[@]}" run --rm api npm run migrate:status
"${compose[@]}" run --rm api npm run migrate:check
