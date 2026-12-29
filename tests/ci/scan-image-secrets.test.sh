#!/usr/bin/env bash
# Negative control for scripts/ci/scan-image-secrets.sh: proves that the scan
# finds planted secrets, each check on its own.
#
# Usage: bash tests/ci/scan-image-secrets.test.sh <base-image>
#   (CI passes the API production image, devmirror-api:ci.)
#
# Eight throwaway images are built FROM <base-image>, each with planted
# values, and each must make the scan exit 1 with the expected check:
#   1. a freshly generated private key at /workspace/planted.pem
#      -> file-name and private-key-pem
#   2. a GitHub-token-shaped value in /workspace/notes.txt -> github-token
#   3. a throwaway password, given to the scan through
#      DEVMIRROR_REDIS_API_PASSWORD_FILE, copied into a file that a later
#      layer deletes -> password-file-contents (in the layer that added it)
#   4. an AWS-key-shaped value set with ENV -> aws-access-key-id in the image
#      configuration and history
#   5. PEM headers written on one line, as in JSON or an environment string:
#      after an escaped newline (\n) and an escaped CRLF (\r\n) they must be
#      found (private-key-pem); after a double-escaped newline (\\n), and with
#      only 39 characters of key data, they must not be.
#   6. a second throwaway password, given to the scan only through
#      DEVMIRROR_REDIS_OPS_PASSWORD_FILE in a file with Windows line endings
#      and a blank line, planted as a plain line -> exactly one
#      password-file-contents finding (the CR is ignored, and the blank line
#      does not turn into a pattern that matches every file)
#   7. a third throwaway password, given to the scan only through
#      DEVMIRROR_REDIS_WORKER_PASSWORD_FILE, planted as a plain line ->
#      exactly one password-file-contents finding
#   8. sign-in shapes (Phase 1c PR2): a Google client secret (GOCSPX-), a
#      Google access token (ya29.), GitHub user and refresh tokens (ghu_,
#      ghr_), and files named like the two client-secret files ->
#      google-client-secret, google-access-token, github-token (both) and
#      file-name; a too-short GOCSPX- value must not be flagged. The same for
#      the key of the AI provider (AIza, a file named ai_provider_key) ->
#      google-api-key and file-name
# Every value is generated for this run (nothing secret-shaped is committed),
# and none of them may appear in the scan output. The images, the build
# context and the generated files are always removed.
set -euo pipefail

if [ "$#" -ne 1 ]; then
  echo "Usage: bash tests/ci/scan-image-secrets.test.sh <base-image>" >&2
  exit 2
fi
base_image="$1"
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
scanner="$repo_root/scripts/ci/scan-image-secrets.sh"

temp_parent="${RUNNER_TEMP:-${TMPDIR:-/tmp}}"
work_dir="$(mktemp -d "$temp_parent/devmirror-scan-control.XXXXXX")"
tag_prefix="devmirror-scan-control-$$"
cleanup() {
  local exit_code=$?
  trap - EXIT
  for case_number in 1 2 3 4 5 6 7 8; do
    docker image rm --force "${tag_prefix}-${case_number}" > /dev/null 2>&1 || true
  done
  if [[ "$work_dir" == "$temp_parent"/devmirror-scan-control.* ]]; then
    rm -rf -- "$work_dir"
  fi
  exit "$exit_code"
}
trap cleanup EXIT

# $1: allowed characters (a tr set), $2: length. Reads a finite random input
# (no pipe from /dev/urandom, which would end in SIGPIPE under pipefail).
random_chars() {
  local value
  value="$(openssl rand -base64 240 | LC_ALL=C tr -dc "$1")"
  if [ "${#value}" -lt "$2" ]; then
    echo "Could not generate a random value." >&2
    return 1
  fi
  printf '%s' "${value:0:$2}"
}

umask 077
context="$work_dir/context"
mkdir "$context"
openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$context/planted.pem" 2> /dev/null
github_token="ghp_$(random_chars 'A-Za-z0-9' 36)"
printf 'note: %s\n' "$github_token" > "$context/notes.txt"
password_file="$work_dir/throwaway_password"
openssl rand -hex 32 > "$password_file"
cp "$password_file" "$context/leftover.txt"
ops_password="$(openssl rand -hex 32)"
ops_password_file="$work_dir/throwaway_ops_password"
printf '%s\r\n\r\n' "$ops_password" > "$ops_password_file"
printf 'ops: %s\n' "$ops_password" > "$context/ops-leftover.txt"
worker_password="$(openssl rand -hex 32)"
worker_password_file="$work_dir/throwaway_worker_password"
printf '%s\n' "$worker_password" > "$worker_password_file"
printf 'worker: %s\n' "$worker_password" > "$context/worker-leftover.txt"
aws_key="AKIA$(random_chars 'A-Z0-9' 16)"
# Case 5: '%s' keeps each backslash literal, so the files contain the
# characters \ and n (or \\ and n), never a real line break, after the header.
pem_header='-----BEGIN PRIVATE KEY-----'
key_body="$(random_chars 'A-Za-z0-9+/' 64)"
short_body="$(random_chars 'A-Za-z0-9+/' 39)"
printf '{"key":"%s%s%s"}\n' "$pem_header" '\n' "$key_body" > "$context/escaped-lf.json"
printf '{"key":"%s%s%s"}\n' "$pem_header" '\r\n' "$key_body" > "$context/escaped-crlf.json"
printf '{"key":"%s%s%s"}\n' "$pem_header" '\\n' "$key_body" > "$context/double-escaped.json"
printf '%s\n%s\n' "$pem_header" "$short_body" > "$context/short-body.txt"
printf '{"key":"%s%s%s"}\n' "$pem_header" '\n' "$short_body" > "$context/short-escaped.json"
# Case 8: sign-in credential shapes, each in its own file.
google_secret="GOCSPX-$(random_chars 'A-Za-z0-9_-' 28)"
google_token="ya29.$(random_chars 'A-Za-z0-9_-' 60)"
user_token="ghu_$(random_chars 'A-Za-z0-9' 36)"
refresh_token="ghr_$(random_chars 'A-Za-z0-9' 36)"
short_google_secret="GOCSPX-$(random_chars 'A-Za-z0-9' 23)"
ai_key="AIza$(random_chars 'A-Za-z0-9_-' 35)"
short_ai_key="AIza$(random_chars 'A-Za-z0-9' 34)"
new_ai_key="AQ.$(random_chars 'A-Za-z0-9_-' 48)"
mkdir "$context/signin"
printf 'secret=%s\n' "$google_secret" > "$context/signin/google-secret.txt"
printf '{"access_token":"%s"}\n' "$google_token" > "$context/signin/google-token.json"
printf '{"access_token":"%s"}\n' "$user_token" > "$context/signin/user-token.json"
printf '{"refresh_token":"%s"}\n' "$refresh_token" > "$context/signin/refresh-token.json"
printf 'secret=%s\n' "$short_google_secret" > "$context/signin/short-secret.txt"
printf 'key=%s\n' "$ai_key" > "$context/signin/ai-key.txt"
printf 'key=%s\n' "$new_ai_key" > "$context/signin/new-ai-key.txt"
printf 'key=%s\n' "$short_ai_key" > "$context/signin/short-ai-key.txt"
printf 'x\n' > "$context/signin/ai_provider_key"
printf 'x\n' > "$context/signin/google_oauth_client_secret"
printf 'x\n' > "$context/signin/github_app_client_secret"
# The build context must be readable by the Docker daemon's build.
chmod 755 "$context"
chmod 644 "$context"/*.* "$context"/notes.txt
chmod 755 "$context/signin"
chmod 644 "$context/signin"/*

build_case() {
  # $1: case number; the Dockerfile comes on standard input.
  docker build --quiet --file - --tag "${tag_prefix}-$1" "$context" > /dev/null
}

build_case 1 <<EOF
FROM ${base_image}
COPY planted.pem /workspace/planted.pem
EOF

build_case 2 <<EOF
FROM ${base_image}
COPY notes.txt /workspace/notes.txt
EOF

build_case 3 <<EOF
FROM ${base_image}
USER root
COPY leftover.txt /workspace/leftover.txt
RUN rm /workspace/leftover.txt
EOF

build_case 4 <<EOF
FROM ${base_image}
ENV DEVMIRROR_PLANTED_KEY_ID=${aws_key}
EOF

build_case 5 <<EOF
FROM ${base_image}
COPY escaped-lf.json escaped-crlf.json double-escaped.json short-body.txt short-escaped.json /workspace/pem/
EOF

build_case 6 <<EOF
FROM ${base_image}
COPY ops-leftover.txt /workspace/ops-leftover.txt
EOF

build_case 7 <<EOF
FROM ${base_image}
COPY worker-leftover.txt /workspace/worker-leftover.txt
EOF

build_case 8 <<EOF
FROM ${base_image}
COPY signin/ /workspace/signin/
EOF

# Case 3's final file system must not contain the file: the scan has to find
# it in the earlier layer.
if docker run --rm --network none --entrypoint sh "${tag_prefix}-3" -c 'test ! -e /workspace/leftover.txt'; then
  echo "Case 3: the planted file is absent from the final image, as intended."
else
  echo "Case 3: the planted file is unexpectedly present in the final image." >&2
  exit 1
fi

failures=0
# The password files the scan is given; case 6 changes them.
scan_env=(DEVMIRROR_POSTGRES_PASSWORD_FILE= DEVMIRROR_POSTGRES_MIGRATOR_PASSWORD_FILE= DEVMIRROR_POSTGRES_API_PASSWORD_FILE= DEVMIRROR_POSTGRES_WORKER_PASSWORD_FILE= "DEVMIRROR_REDIS_API_PASSWORD_FILE=$password_file" DEVMIRROR_REDIS_OPS_PASSWORD_FILE= DEVMIRROR_REDIS_WORKER_PASSWORD_FILE=)
last_output=""
# $1: case number, $2...: "check=<name> path=<path>" fragments that must be
# in the output, or, when prefixed with "!", must not be.
expect_findings() {
  local case_number="$1" status=0 output fragment
  shift
  output="$(env "${scan_env[@]}" bash "$scanner" "${tag_prefix}-${case_number}" 2>&1)" || status=$?
  last_output="$output"
  printf '%s\n' "$output" | sed "s/^/  case ${case_number} | /"
  if [ "$status" != "1" ]; then
    echo "::error::Scan control case ${case_number}: expected exit 1 (findings), got ${status}." >&2
    failures=$((failures + 1))
  fi
  for fragment in "$@"; do
    if [[ "$fragment" == '!'* ]]; then
      if grep -qF -- "${fragment#!}" <<< "$output"; then
        echo "::error::Scan control case ${case_number}: unexpected finding \"${fragment#!}\"." >&2
        failures=$((failures + 1))
      fi
    elif ! grep -qF -- "$fragment" <<< "$output"; then
      echo "::error::Scan control case ${case_number}: missing finding \"${fragment}\"." >&2
      failures=$((failures + 1))
    fi
  done
  # Matched content must never be printed.
  if grep -qF -e "$github_token" -e "$aws_key" -e "$key_body" -e "$short_body" -e "$ops_password" -e "$worker_password" \
    -e "$google_secret" -e "$google_token" -e "$user_token" -e "$refresh_token" -e "$short_google_secret" -e "$ai_key" -e "$short_ai_key" -e "$new_ai_key" -f "$password_file" <<< "$output" ||
    grep -q -- '-----BEGIN' <<< "$output"; then
    echo "::error::Scan control case ${case_number}: the output contains a planted value." >&2
    failures=$((failures + 1))
  fi
}

expect_findings 1 "check=file-name path=workspace/planted.pem" "check=private-key-pem path=workspace/planted.pem"
expect_findings 2 "check=github-token path=workspace/notes.txt"
expect_findings 3 "check=password-file-contents path=workspace/leftover.txt"
expect_findings 4 "where=image config check=aws-access-key-id" "where=image history check=aws-access-key-id"
expect_findings 5 \
  "check=private-key-pem path=workspace/pem/escaped-lf.json" \
  "check=private-key-pem path=workspace/pem/escaped-crlf.json" \
  "!check=private-key-pem path=workspace/pem/double-escaped.json" \
  "!check=private-key-pem path=workspace/pem/short-body.txt" \
  "!check=private-key-pem path=workspace/pem/short-escaped.json"
scan_env=(DEVMIRROR_POSTGRES_PASSWORD_FILE= DEVMIRROR_POSTGRES_MIGRATOR_PASSWORD_FILE= DEVMIRROR_POSTGRES_API_PASSWORD_FILE= DEVMIRROR_POSTGRES_WORKER_PASSWORD_FILE= DEVMIRROR_REDIS_API_PASSWORD_FILE= "DEVMIRROR_REDIS_OPS_PASSWORD_FILE=$ops_password_file" DEVMIRROR_REDIS_WORKER_PASSWORD_FILE=)
expect_findings 6 "check=password-file-contents path=workspace/ops-leftover.txt"
password_findings="$(grep -c 'check=password-file-contents' <<< "$last_output" || true)"
if [ "$password_findings" != "1" ]; then
  echo "::error::Scan control case 6: expected exactly one password-file-contents finding, got ${password_findings}." >&2
  failures=$((failures + 1))
fi
scan_env=(DEVMIRROR_POSTGRES_PASSWORD_FILE= DEVMIRROR_POSTGRES_MIGRATOR_PASSWORD_FILE= DEVMIRROR_POSTGRES_API_PASSWORD_FILE= DEVMIRROR_POSTGRES_WORKER_PASSWORD_FILE= DEVMIRROR_REDIS_API_PASSWORD_FILE= DEVMIRROR_REDIS_OPS_PASSWORD_FILE= "DEVMIRROR_REDIS_WORKER_PASSWORD_FILE=$worker_password_file")
expect_findings 7 "check=password-file-contents path=workspace/worker-leftover.txt"
password_findings="$(grep -c 'check=password-file-contents' <<< "$last_output" || true)"
if [ "$password_findings" != "1" ]; then
  echo "::error::Scan control case 7: expected exactly one password-file-contents finding, got ${password_findings}." >&2
  failures=$((failures + 1))
fi
# The same leftover, given as each PostgreSQL role's password file.
for role_variable in DEVMIRROR_POSTGRES_MIGRATOR_PASSWORD_FILE DEVMIRROR_POSTGRES_API_PASSWORD_FILE DEVMIRROR_POSTGRES_WORKER_PASSWORD_FILE; do
  scan_env=(DEVMIRROR_POSTGRES_PASSWORD_FILE= DEVMIRROR_POSTGRES_MIGRATOR_PASSWORD_FILE= DEVMIRROR_POSTGRES_API_PASSWORD_FILE= DEVMIRROR_POSTGRES_WORKER_PASSWORD_FILE= DEVMIRROR_REDIS_API_PASSWORD_FILE= DEVMIRROR_REDIS_OPS_PASSWORD_FILE= DEVMIRROR_REDIS_WORKER_PASSWORD_FILE= "${role_variable}=$worker_password_file")
  expect_findings 7 "check=password-file-contents path=workspace/worker-leftover.txt"
done
scan_env=(DEVMIRROR_POSTGRES_PASSWORD_FILE= DEVMIRROR_POSTGRES_MIGRATOR_PASSWORD_FILE= DEVMIRROR_POSTGRES_API_PASSWORD_FILE= DEVMIRROR_POSTGRES_WORKER_PASSWORD_FILE= DEVMIRROR_REDIS_API_PASSWORD_FILE= DEVMIRROR_REDIS_OPS_PASSWORD_FILE= DEVMIRROR_REDIS_WORKER_PASSWORD_FILE=)
expect_findings 8 \
  "check=google-client-secret path=workspace/signin/google-secret.txt" \
  "check=google-access-token path=workspace/signin/google-token.json" \
  "check=github-token path=workspace/signin/user-token.json" \
  "check=github-token path=workspace/signin/refresh-token.json" \
  "check=file-name path=workspace/signin/google_oauth_client_secret" \
  "check=file-name path=workspace/signin/github_app_client_secret" \
  "check=google-api-key path=workspace/signin/ai-key.txt" \
  "check=google-api-key path=workspace/signin/new-ai-key.txt" \
  "check=file-name path=workspace/signin/ai_provider_key" \
  "!check=google-client-secret path=workspace/signin/short-secret.txt" \
  "!check=google-api-key path=workspace/signin/short-ai-key.txt"

if [ "$failures" != "0" ]; then
  echo "Image secret scan negative control: ${failures} check(s) failed." >&2
  exit 1
fi
echo "Image secret scan negative control: all 8 cases behaved as expected (planted values found, near-misses not flagged)."
