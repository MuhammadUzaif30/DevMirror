#!/usr/bin/env bash
# CI smoke step 01: start the stack, health and readiness.
# Run by .github/workflows/ci.yml (one workflow step per script, in
# number order); moved verbatim from the former single smoke step.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

"${compose[@]}" up --build --detach --wait --wait-timeout 180

health_response="$(curl --fail --silent --show-error http://127.0.0.1:5173/api/v1/health)"
test "$health_response" = '{"status":"ok","service":"api"}'

ready_response="$(curl --fail --silent --show-error http://127.0.0.1:5173/api/v1/ready)"
test "$ready_response" = '{"status":"ok","service":"api","dependencies":{"postgres":"ok","redis":"ok"}}'
