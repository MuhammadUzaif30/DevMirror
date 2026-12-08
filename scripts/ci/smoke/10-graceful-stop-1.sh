#!/usr/bin/env bash
# CI smoke step 10: graceful stop 1 (all services up).
# Run by .github/workflows/ci.yml (one workflow step per script, in
# number order); moved verbatim from the former single smoke step.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
api_container="${DEVMIRROR_CI_API_CONTAINER:?}"
source "$(dirname "${BASH_SOURCE[0]}")/graceful-stop.sh"

stop_api_gracefully 1
