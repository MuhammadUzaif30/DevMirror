#!/usr/bin/env bash
# Scans Docker image layers for secrets (Docker acceptance criterion 8).
#
# Usage: bash scripts/ci/scan-image-secrets.sh <image> [<image> ...]
#
# Exit codes: 0 no finding, 1 at least one finding, 2 usage or tool error.
#
# How it works:
# - Each image is exported with `docker save` into a fresh scratch directory
#   (under $RUNNER_TEMP, else $TMPDIR, else /tmp) that is always removed.
# - The layers are unpacked and searched inside a throwaway container (the
#   Node image apps/api/Dockerfile pins) with no network, a read-only root
#   filesystem, all capabilities dropped, no-new-privileges, and the host
#   user's uid: only the scratch directory is writable. Layer archives are
#   third-party data (base images), so a symlink in one can never write
#   outside that directory on the host.
# - Every layer is unpacked and searched on its own, so a file that a later
#   layer deletes is still found in the layer that added it.
# - The image configuration (Env, Cmd, Entrypoint, Labels, ...) and the full
#   `docker history --no-trunc` (build steps, including ARG and ENV values)
#   are searched with the same content checks.
#
# Checks (the names printed in findings):
# - file-name: names the ignore files keep out of images: .env and .env.*
#   (except .env.example), *.pem, *.key, *.p12, postgres_password,
#   postgres_*_password (one per PostgreSQL role), redis_password, redis_*_password (one per Redis ACL user),
#   google_oauth_client_secret, github_app_client_secret (the sign-in client
#   secrets), ai_provider_key, and directories named secrets or .git.
# - password-file-contents: the contents of the files named by
#   DEVMIRROR_POSTGRES_PASSWORD_FILE, DEVMIRROR_POSTGRES_MIGRATOR_PASSWORD_FILE,
#   DEVMIRROR_POSTGRES_API_PASSWORD_FILE,
#   DEVMIRROR_POSTGRES_WORKER_PASSWORD_FILE, DEVMIRROR_REDIS_API_PASSWORD_FILE,
#   DEVMIRROR_REDIS_OPS_PASSWORD_FILE and DEVMIRROR_REDIS_WORKER_PASSWORD_FILE,
#   when those variables are set (in CI: the throwaway passwords of the
#   run).
# - private-key-pem: a PEM "PRIVATE KEY" header followed by key data, either
#   on the next line or after an escaped newline (\n or \r\n written as text,
#   as in a key stored in JSON or an environment string).
# - github-token: gh[pousr]_ followed by 36 letters or digits.
# - github-pat: github_pat_ followed by at least 22 characters.
# - aws-access-key-id: AKIA followed by 16 uppercase letters or digits.
# - google-client-secret: GOCSPX- followed by at least 24 letters, digits,
#   "-" or "_" (Google OAuth client secrets).
# - google-access-token: ya29. followed by at least 20 letters, digits, "-"
#   or "_" (Google OAuth access tokens).
# - google-api-key: AIza followed by 35 letters, digits, "-" or "_" (the key
#   of the AI provider).
# GitHub user tokens (ghu_) and refresh tokens (ghr_) are github-token.
# Tokens count only when they stand alone (not inside a longer run of
# letters, digits or base64 characters).
#
# Output names only the image, the layer, the check and the path. Matched
# content is never printed.
#
# Allowlist: scripts/ci/image-secret-scan-allowlist.txt, one entry per line:
#   <check><TAB><exact path inside the layer, without a leading slash><TAB># reason
# Entries are exact paths for one check each; there are no wildcards. Add one
# only after inspecting the file and confirming it holds no real secret.
set -euo pipefail

readonly CHECKS="file-name password-file-contents private-key-pem github-token github-pat aws-access-key-id google-client-secret google-access-token google-api-key"

# ---------------------------------------------------------------------------
# Inside the scanner container.
# ---------------------------------------------------------------------------

# $1: tree or file label kind ("layer N" or "image config"), $2 image, $3 check, $4 path.
report_finding() {
  printf 'FINDING image=%s where=%s check=%s path=%s\n' "$2" "$1" "$3" "$4"
}

# Runs grep, treating exit 1 (no match) as success and 2 as a tool error.
grep_paths() {
  local status=0
  grep "$@" || status=$?
  if [ "$status" -gt 1 ]; then
    echo "scan-image-secrets: grep failed (exit ${status})." >&2
    exit 2
  fi
}

# Prints "<check><TAB><path>" for every content match under $1 (a directory
# or a single file). Paths are relative to $2.
content_matches() {
  local target="$1" base="$2" path
  local grep_common=(-r -l -a -D skip --no-messages)
  {
    if [ -s /tmp/password-patterns ]; then
      grep_paths "${grep_common[@]}" -F -f /tmp/password-patterns -- "$target" |
        sed 's/^/password-file-contents\t/'
    fi
    # -z reads each file as one record, so the header and the key data on
    # the next line can be matched together.
    grep_paths "${grep_common[@]}" -z -P -e '-----BEGIN ([A-Z0-9]+ )?PRIVATE KEY-----(\r?\n|(\\r)?\\n)[A-Za-z0-9+/=]{40,}' -- "$target" |
      sed 's/^/private-key-pem\t/'
    # Tokens must stand alone: not inside a longer run of letters, digits or
    # base64 characters (binaries contain such runs, for example Unicode
    # name tables like "...ISAKIAISLAND..."). "=" counts as a boundary: in
    # base64 it is only trailing padding, and keys often follow it (KEY=...).
    grep_paths "${grep_common[@]}" -E -e '(^|[^A-Za-z0-9_])gh[pousr]_[A-Za-z0-9]{36}([^A-Za-z0-9_]|$)' -- "$target" |
      sed 's/^/github-token\t/'
    grep_paths "${grep_common[@]}" -E -e '(^|[^A-Za-z0-9_])github_pat_[A-Za-z0-9_]{22,}' -- "$target" |
      sed 's/^/github-pat\t/'
    grep_paths "${grep_common[@]}" -E -e '(^|[^A-Za-z0-9+/])AKIA[0-9A-Z]{16}([^A-Za-z0-9+/]|$)' -- "$target" |
      sed 's/^/aws-access-key-id\t/'
    grep_paths "${grep_common[@]}" -E -e '(^|[^A-Za-z0-9_-])GOCSPX-[A-Za-z0-9_-]{24,}' -- "$target" |
      sed 's/^/google-client-secret\t/'
    grep_paths "${grep_common[@]}" -E -e '(^|[^A-Za-z0-9_.-])ya29\.[A-Za-z0-9_-]{20,}' -- "$target" |
      sed 's/^/google-access-token\t/'
    grep_paths "${grep_common[@]}" -E -e '(^|[^A-Za-z0-9_-])AIza[A-Za-z0-9_-]{35}([^A-Za-z0-9_-]|$)' -e '(^|[^A-Za-z0-9_.-])AQ\.[A-Za-z0-9_-]{35,}' -- "$target" |
      sed 's/^/google-api-key\t/'
  } | while IFS=$'\t' read -r check path; do
    printf '%s\t%s\n' "$check" "${path#"$base"/}"
  done
}

file_name_matches() {
  local root="$1"
  find "$root" -mindepth 1 \( \
    -name '.env' -o \( -name '.env.*' ! -name '.env.example' \) \
    -o -name '*.pem' -o -name '*.key' -o -name '*.p12' \
    -o -name 'postgres_password' -o -name 'postgres_*_password' -o -name 'redis_password' -o -name 'redis_*_password' \
    -o -name 'google_oauth_client_secret' -o -name 'github_app_client_secret' -o -name 'ai_provider_key' \
    -o \( -type d \( -name 'secrets' -o -name '.git' \) \) \
    \) -print | while IFS= read -r path; do
    printf 'file-name\t%s\n' "${path#"$root"/}"
  done
}

# Reads "<check><TAB><path>" lines, drops allowlisted ones, prints findings.
# $1: where label, $2: image. Writes 1 to /tmp/found when anything remains.
filter_and_report() {
  local where="$1" image="$2" check path
  while IFS=$'\t' read -r check path; do
    if grep -qxF -- "$(printf '%s\t%s' "$check" "$path")" /tmp/allowlist; then
      continue
    fi
    report_finding "$where" "$image" "$check" "$path"
    echo 1 > /tmp/found
  done
}

inside_main() {
  local scan_root="$1" image_dir image layer_list layer_count index layer out
  : > /tmp/found

  # Allowlist entries reduced to "<check><TAB><path>"; comments and blank
  # lines are ignored.
  : > /tmp/allowlist
  if [ -f /allowlist.txt ]; then
    sed -E -e 's/\r$//' -e '/^[[:space:]]*(#|$)/d' /allowlist.txt |
      awk -F '\t' 'NF >= 2 { print $1 "\t" $2 }' > /tmp/allowlist
  fi

  # Password patterns: non-empty lines only (an empty pattern would match
  # every file), each at least 8 characters. A CR before the line end is
  # removed first, as the API and the Redis start script do, so a password
  # file saved with Windows line endings still yields the bare password.
  : > /tmp/password-patterns
  for secret in /secrets/*; do
    [ -e "$secret" ] || continue
    if sed 's/\r$//' "$secret" | grep -v -x '' | awk 'length($0) < 8 { bad = 1 } END { exit bad }'; then
      sed 's/\r$//' "$secret" | grep -v -x '' >> /tmp/password-patterns || true
    else
      echo "scan-image-secrets: a password file has a line shorter than 8 characters; refusing to scan with it." >&2
      exit 2
    fi
  done

  for image_dir in "$scan_root"/image-*; do
    image="$(cat "$image_dir/name")"
    mkdir "$image_dir/saved"
    tar -xf "$image_dir/image.tar" -C "$image_dir/saved"
    rm -f -- "$image_dir/image.tar"

    layer_list="$(node -e '
      const manifest = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
      if (!Array.isArray(manifest) || manifest.length !== 1) throw new Error("expected one image in manifest.json");
      const layers = manifest[0].Layers;
      if (!Array.isArray(layers) || layers.length === 0) throw new Error("manifest.json lists no layers");
      for (const layer of layers) {
        if (typeof layer !== "string" || !/^[A-Za-z0-9._/-]+$/.test(layer) || layer.split("/").includes("..")) {
          throw new Error("unexpected layer path in manifest.json");
        }
        console.log(layer);
      }
    ' "$image_dir/saved/manifest.json")"
    layer_count="$(grep -c . <<< "$layer_list")"
    echo "Scanning ${image}: ${layer_count} layer(s)"

    index=0
    while IFS= read -r layer; do
      index=$((index + 1))
      out="$image_dir/layer"
      mkdir "$out"
      # GNU tar detects gzip itself. Owners and modes from the archive are
      # not applied; afterwards everything is made readable for the search.
      if ! tar --no-same-owner --no-same-permissions --delay-directory-restore \
        -xf "$image_dir/saved/$layer" -C "$out" 2> /tmp/tar-errors; then
        echo "scan-image-secrets: could not unpack layer ${index} of ${image}:" >&2
        head -n 5 /tmp/tar-errors >&2
        exit 2
      fi
      chmod -R u+rwX "$out"
      {
        file_name_matches "$out"
        content_matches "$out" "$out"
      } | filter_and_report "layer ${index}" "$image"
      rm -rf -- "$out"
    done <<< "$layer_list"

    content_matches "$image_dir/config.json" "$image_dir" | filter_and_report "image config" "$image"
    content_matches "$image_dir/history.txt" "$image_dir" | filter_and_report "image history" "$image"
    rm -rf -- "$image_dir/saved"
  done

  # exit, not return: a non-zero return would fire the ERR trap (exit 2).
  if [ -s /tmp/found ]; then
    exit 1
  fi
  exit 0
}

if [ "${1:-}" = "--inside" ]; then
  shift
  # Any unexpected failure is a tool error (exit 2), never "findings" (1).
  # inside_main is called on its own, not in an || list, so set -e applies
  # inside it; -E makes functions and subshells inherit the ERR trap.
  set -E
  trap 'exit 2' ERR
  inside_main "$@"
fi

# ---------------------------------------------------------------------------
# On the host.
# ---------------------------------------------------------------------------

if [ "$#" -eq 0 ]; then
  echo "Usage: bash scripts/ci/scan-image-secrets.sh <image> [<image> ...]" >&2
  echo "Checks: ${CHECKS}" >&2
  exit 2
fi

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
script_path="$repo_root/scripts/ci/scan-image-secrets.sh"
allowlist_path="$repo_root/scripts/ci/image-secret-scan-allowlist.txt"
scanner_image="$(awk '$1 == "FROM" { print $2; exit }' "$repo_root/apps/api/Dockerfile")"
if ! [[ "$scanner_image" =~ ^node:[0-9.]+-bookworm-slim$ ]]; then
  echo "scan-image-secrets: unexpected base image in apps/api/Dockerfile." >&2
  exit 2
fi

for image in "$@"; do
  if ! docker image inspect "$image" > /dev/null 2>&1; then
    echo "scan-image-secrets: image not found locally: ${image}" >&2
    exit 2
  fi
done

secret_mounts=()
for variable in DEVMIRROR_POSTGRES_PASSWORD_FILE DEVMIRROR_POSTGRES_MIGRATOR_PASSWORD_FILE DEVMIRROR_POSTGRES_API_PASSWORD_FILE DEVMIRROR_POSTGRES_WORKER_PASSWORD_FILE DEVMIRROR_REDIS_API_PASSWORD_FILE DEVMIRROR_REDIS_OPS_PASSWORD_FILE DEVMIRROR_REDIS_WORKER_PASSWORD_FILE; do
  secret_file="${!variable:-}"
  if [ -n "$secret_file" ]; then
    if [ ! -f "$secret_file" ] || [ ! -r "$secret_file" ]; then
      echo "scan-image-secrets: ${variable} is set but is not a readable file." >&2
      exit 2
    fi
    secret_mounts+=(--volume "$secret_file:/secrets/${variable}:ro")
  else
    echo "Note: ${variable} is not set; the password-file-contents check skips it."
  fi
done

allowlist_mount=()
if [ -f "$allowlist_path" ]; then
  allowlist_mount=(--volume "$allowlist_path:/allowlist.txt:ro")
fi

temp_parent="${RUNNER_TEMP:-${TMPDIR:-/tmp}}"
work_root="$(mktemp -d "$temp_parent/devmirror-image-scan.XXXXXX")"
cleanup() {
  local exit_code=$?
  trap - EXIT
  if [[ -n "${work_root:-}" && "$work_root" == "$temp_parent"/devmirror-image-scan.* ]]; then
    chmod -R u+rwX "$work_root" 2> /dev/null || true
    rm -rf -- "$work_root"
  fi
  exit "$exit_code"
}
trap cleanup EXIT

index=0
for image in "$@"; do
  index=$((index + 1))
  image_dir="$work_root/image-$index"
  mkdir "$image_dir"
  printf '%s\n' "$image" > "$image_dir/name"
  docker save --output "$image_dir/image.tar" "$image"
  docker image inspect --format '{{json .Config}}' "$image" > "$image_dir/config.json"
  docker history --no-trunc --format '{{.CreatedBy}}' "$image" > "$image_dir/history.txt"
done

status=0
docker run --rm --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges:true \
  --user "$(id -u):$(id -g)" \
  --tmpfs /tmp:size=16m,mode=1777 \
  --volume "$work_root:/scan" \
  --volume "$script_path:/scan-image-secrets.sh:ro" \
  "${allowlist_mount[@]}" "${secret_mounts[@]}" \
  --entrypoint bash "$scanner_image" /scan-image-secrets.sh --inside /scan || status=$?

case "$status" in
  0) echo "Image secret scan: no findings in $# image(s)." ;;
  1) echo "Image secret scan: findings above (matched content is never printed)." >&2 ;;
  *) echo "Image secret scan: tool error (exit ${status})." >&2 ;;
esac
exit "$status"
