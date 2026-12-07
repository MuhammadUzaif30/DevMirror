#!/usr/bin/env bash
# Negative control for scripts/ci/scan-image-secrets.sh: proves that the scan
# finds planted secrets, each check on its own.
#
# Usage: bash tests/ci/scan-image-secrets.test.sh <base-image>
#   (CI passes the API production image, devmirror-api:ci.)
#
# Four throwaway images are built FROM <base-image>, each with one planted
# value, and each must make the scan exit 1 with the expected check:
#   1. a freshly generated private key at /workspace/planted.pem
#      -> file-name and private-key-pem
#   2. a GitHub-token-shaped value in /workspace/notes.txt -> github-token
#   3. a throwaway password, given to the scan through
#      DEVMIRROR_REDIS_PASSWORD_FILE, copied into a file that a later layer
#      deletes -> password-file-contents (in the layer that added it)
#   4. an AWS-key-shaped value set with ENV -> aws-access-key-id in the image
#      configuration and history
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
  for case_number in 1 2 3 4; do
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
aws_key="AKIA$(random_chars 'A-Z0-9' 16)"
# The build context must be readable by the Docker daemon's build.
chmod 755 "$context"
chmod 644 "$context"/*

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

# Case 3's final file system must not contain the file: the scan has to find
# it in the earlier layer.
if docker run --rm --network none --entrypoint sh "${tag_prefix}-3" -c 'test ! -e /workspace/leftover.txt'; then
  echo "Case 3: the planted file is absent from the final image, as intended."
else
  echo "Case 3: the planted file is unexpectedly present in the final image." >&2
  exit 1
fi

failures=0
# $1: case number, $2...: required "check=<name> path=<path>" fragments.
expect_findings() {
  local case_number="$1" status=0 output fragment
  shift
  output="$(
    DEVMIRROR_POSTGRES_PASSWORD_FILE="" DEVMIRROR_REDIS_PASSWORD_FILE="$password_file" \
      bash "$scanner" "${tag_prefix}-${case_number}" 2>&1
  )" || status=$?
  printf '%s\n' "$output" | sed "s/^/  case ${case_number} | /"
  if [ "$status" != "1" ]; then
    echo "::error::Scan control case ${case_number}: expected exit 1 (findings), got ${status}." >&2
    failures=$((failures + 1))
  fi
  for fragment in "$@"; do
    if ! grep -qF -- "$fragment" <<< "$output"; then
      echo "::error::Scan control case ${case_number}: missing finding \"${fragment}\"." >&2
      failures=$((failures + 1))
    fi
  done
  # Matched content must never be printed.
  if grep -qF -e "$github_token" -e "$aws_key" -f "$password_file" <<< "$output" ||
    grep -q -- '-----BEGIN' <<< "$output"; then
    echo "::error::Scan control case ${case_number}: the output contains a planted value." >&2
    failures=$((failures + 1))
  fi
}

expect_findings 1 "check=file-name path=workspace/planted.pem" "check=private-key-pem path=workspace/planted.pem"
expect_findings 2 "check=github-token path=workspace/notes.txt"
expect_findings 3 "check=password-file-contents path=workspace/leftover.txt"
expect_findings 4 "where=image config check=aws-access-key-id" "where=image history check=aws-access-key-id"

if [ "$failures" != "0" ]; then
  echo "Image secret scan negative control: ${failures} check(s) failed." >&2
  exit 1
fi
echo "Image secret scan negative control: all 4 planted cases were found."
