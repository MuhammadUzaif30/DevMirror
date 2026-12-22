#!/usr/bin/env bash
# Negative controls for the worker hardening checks (proofs H1-H14, P1).
#
# Sources scripts/ci/smoke/worker-hardening.sh, the same file the CI smoke
# step 13 sources, and runs its checks against weakened copies:
# - configuration (H1-H10, P1): scratch copies of the resolved compose.yaml,
#   each with one worker setting changed, created (never started) with
#   `docker compose create`;
# - live (H11-H14): containers from the same image started with docker run,
#   each with one hardening flag changed.
# The unchanged copy and the fully hardened container must pass (positive
# controls); every weakened one must fail with the expected message.
#
# Usage: bash tests/ci/worker-hardening.test.sh <worker image>
#   (CI: devmirror-ci-worker, after the smoke steps built it). Needs Docker
#   and node. It creates its own throwaway password files (never the real
#   ones), one Compose project devmirror-hardening-<pid> and containers named
#   devmirror-hardening-live-<pid>, and removes all of them and the files.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
image="${1:?Usage: bash tests/ci/worker-hardening.test.sh <worker image>}"
docker image inspect "$image" > /dev/null
if ! grep -qxF 'source "$(dirname "${BASH_SOURCE[0]}")/worker-hardening.sh"' "$repo_root/scripts/ci/smoke/13-worker-hardening.sh"; then
  echo "scripts/ci/smoke/13-worker-hardening.sh does not source worker-hardening.sh" >&2
  exit 1
fi
source "$repo_root/scripts/ci/smoke/worker-hardening.sh"

project="devmirror-hardening-$$"
live_container="devmirror-hardening-live-$$"
work_dir="$(mktemp -d)"
cleanup() {
  docker rm --force "$live_container" > /dev/null 2>&1 || true
  if [ -f "$work_dir/scratch.json" ]; then
    docker compose -f "$work_dir/scratch.json" -p "$project" down --volumes --remove-orphans > /dev/null 2>&1 || true
  fi
  rm -rf -- "${work_dir:?}"
}
trap cleanup EXIT

# Throwaway password files, only so that Compose can resolve the secrets.
mkdir -m 700 "$work_dir/secrets"
for name in postgres_password postgres_migrator_password postgres_api_password postgres_worker_password redis_api_password redis_ops_password redis_worker_password; do
  ( umask 077; openssl rand -hex 32 > "$work_dir/secrets/$name" )
done
export DEVMIRROR_POSTGRES_PASSWORD_FILE="$work_dir/secrets/postgres_password"
export DEVMIRROR_POSTGRES_MIGRATOR_PASSWORD_FILE="$work_dir/secrets/postgres_migrator_password"
export DEVMIRROR_POSTGRES_API_PASSWORD_FILE="$work_dir/secrets/postgres_api_password"
export DEVMIRROR_POSTGRES_WORKER_PASSWORD_FILE="$work_dir/secrets/postgres_worker_password"
export DEVMIRROR_REDIS_API_PASSWORD_FILE="$work_dir/secrets/redis_api_password"
export DEVMIRROR_REDIS_OPS_PASSWORD_FILE="$work_dir/secrets/redis_ops_password"
export DEVMIRROR_REDIS_WORKER_PASSWORD_FILE="$work_dir/secrets/redis_worker_password"

# The resolved compose.yaml, reduced to the worker service, which runs the
# given image instead of building one and depends on nothing.
docker compose --project-directory "$repo_root" -f "$repo_root/compose.yaml" -p "$project" config --format json |
  node -e '
    const config = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    const worker = config.services.worker;
    worker.image = process.argv[1];
    delete worker.build;
    delete worker.depends_on;
    config.services = { worker };
    process.stdout.write(JSON.stringify(config));
  ' "$image" > "$work_dir/base.json"

passed=0
failed=0
# record <description> <pass|fail> <status> <output> [message the output must contain]
# The message is matched as fixed text; a message starting with "re:" is an
# extended regular expression instead, used only where part of the text is
# a host default (Docker version, runner) and not set by the case itself.
record() {
  local description="$1" expected="$2" status="$3" output="$4" message="${5:-}" got verdict
  got=pass
  [ "$status" -eq 0 ] || got=fail
  verdict=OK
  if [ "$got" != "$expected" ]; then
    verdict=UNEXPECTED
  elif [ "$expected" = fail ] && [ -z "$message" ]; then
    verdict="UNEXPECTED (no expected message given)"
  elif [[ "$message" == re:* ]] && ! grep -qE -- "${message#re:}" <<< "$output"; then
    verdict="UNEXPECTED (wrong reason)"
  elif [ -n "$message" ] && [[ "$message" != re:* ]] && ! grep -qF -- "$message" <<< "$output"; then
    verdict="UNEXPECTED (wrong reason)"
  fi
  if [ "$verdict" = OK ]; then passed=$((passed + 1)); else failed=$((failed + 1)); fi
  printf '[%s] %s: expected %s, got %s\n' "$verdict" "$description" "$expected" "$got"
  [ -z "$output" ] || sed 's/^/      /' <<< "$output" | cut -c1-220
}

# config_case <description> <pass|fail> <JavaScript changing `w`, the worker service> [message]
config_case() {
  local description="$1" expected="$2" change="$3" message="${4:-}" container output status
  node -e '
    const config = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
    const w = config.services.worker;
    new Function("w", process.argv[2])(w);
    process.stdout.write(JSON.stringify(config));
  ' "$work_dir/base.json" "$change" > "$work_dir/scratch.json"
  docker compose -f "$work_dir/scratch.json" -p "$project" create --no-build --pull never --force-recreate worker > /dev/null 2>&1
  container="$(docker compose -f "$work_dir/scratch.json" -p "$project" ps --all --quiet worker)"
  set +e
  output="$(worker_hardening_config_failures "$(docker inspect "$container")" copy 2>&1)"
  status=$?
  set -e
  record "config: ${description}" "$expected" "$status" "$output" "$message"
}

config_case "unchanged compose.yaml worker (positive control)" pass ''
config_case "read_only false" fail 'w.read_only = false' 'HostConfig.ReadonlyRootfs is false, expected true.'
config_case "tmpfs size 1g" fail 'w.tmpfs = ["/tmp:size=1g,mode=1777,nosuid,nodev"]' 'HostConfig.Tmpfs["/tmp"] is size=1g,mode=1777,nosuid,nodev, expected size=512m,mode=1777,nosuid,nodev.'
config_case "tmpfs without nosuid" fail 'w.tmpfs = ["/tmp:size=512m,mode=1777,nodev"]' 'HostConfig.Tmpfs["/tmp"] is size=512m,mode=1777,nodev, expected'
config_case "tmpfs without nodev" fail 'w.tmpfs = ["/tmp:size=512m,mode=1777,nosuid"]' 'HostConfig.Tmpfs["/tmp"] is size=512m,mode=1777,nosuid, expected'
config_case "tmpfs with exec" fail 'w.tmpfs = ["/tmp:size=512m,mode=1777,nosuid,nodev,exec"]' 'HostConfig.Tmpfs["/tmp"] is size=512m,mode=1777,nosuid,nodev,exec, expected'
config_case "tmpfs removed" fail 'delete w.tmpfs' 'HostConfig.Tmpfs["/tmp"] is missing, expected'
config_case "cap_drop removed" fail 'delete w.cap_drop' 'HostConfig.CapDrop is '
config_case "cap_add NET_RAW" fail 'w.cap_add = ["NET_RAW"]' 'HostConfig.CapAdd is ["CAP_NET_RAW"], expected none.'
config_case "security_opt removed" fail 'delete w.security_opt' 'HostConfig.SecurityOpt is '
config_case "mem_limit 2g" fail 'w.mem_limit = "2147483648"' 'HostConfig.Memory is 2147483648, expected 1073741824.'
config_case "cpus 2" fail 'w.cpus = 2' 'HostConfig.NanoCpus is 2000000000, expected 1000000000.'
config_case "pids_limit removed" fail 'delete w.pids_limit' 'HostConfig.PidsLimit is '
config_case "user removed (image default)" fail 'delete w.user' 'Config.User is "node", expected "1000:1000".'
config_case "user 0:0" fail 'w.user = "0:0"' 'Config.User is "0:0", expected "1000:1000".'
config_case "privileged" fail 'w.privileged = true' 'HostConfig.Privileged is true, expected false.'
config_case "stop_grace_period 30s" fail 'w.stop_grace_period = "30s"' 'Config.StopTimeout is 30, expected 10.'
config_case "a published port" fail 'w.ports = [{ target: 4000, published: "4001", host_ip: "127.0.0.1", protocol: "tcp" }]' 'Worker ports (copy): HostConfig.PortBindings publishes 127.0.0.1:4001 for 4000/tcp.'
docker compose -f "$work_dir/scratch.json" -p "$project" down --volumes --remove-orphans > /dev/null 2>&1

# live_case <description> <pass|fail> <message or ""> <docker run hardening flags...>
live_case() {
  local description="$1" expected="$2" message="$3" output status
  shift 3
  docker rm --force "$live_container" > /dev/null 2>&1 || true
  docker run --detach --name "$live_container" --network none --init "$@" \
    --entrypoint node "$image" -e 'setInterval(() => {}, 1 << 30)' > /dev/null
  set +e
  output="$(worker_hardening_live_failures "$live_container" copy 2>&1)"
  status=$?
  set -e
  record "live: ${description}" "$expected" "$status" "$output" "$message"
}
tmpfs_ok="/tmp:size=512m,mode=1777,nosuid,nodev"
hardened=(--read-only --tmpfs "$tmpfs_ok" --user 1000:1000 --cap-drop ALL --security-opt no-new-privileges:true --memory 1g --cpus 1 --pids-limit 256)
# Replaces one flag (with its value) of the hardened set: $1 the flag, then
# the replacement words (none to drop it).
hardened_except() {
  local flag="$1" i=0
  shift
  replaced=()
  while [ "$i" -lt "${#hardened[@]}" ]; do
    if [ "${hardened[$i]}" = "$flag" ]; then
      replaced+=("$@")
      [ "$flag" = "--read-only" ] || i=$((i + 1))
    else
      replaced+=("${hardened[$i]}")
    fi
    i=$((i + 1))
  done
}

live_case "fully hardened, as compose.yaml (positive control)" pass "" "${hardened[@]}"
hardened_except --cap-drop --cap-drop ALL --cap-add NET_RAW
live_case "cap_add NET_RAW" fail "has CapBnd: 0000000000002000, expected 0000000000000000." "${replaced[@]}"
hardened_except --cap-drop
# Without cap_drop the bounding set is Docker's default, which depends on
# the Docker version: any 16-digit hex value, as long as it is reported.
live_case "no cap_drop" fail "re:has CapBnd: [0-9a-f]{16}, expected 0000000000000000\\.$" "${replaced[@]}"
hardened_except --security-opt
live_case "no no-new-privileges" fail "has NoNewPrivs: 0, expected 1." "${replaced[@]}"
hardened_except --user --user 0:0
live_case "user 0:0" fail "has Uid: 0 0 0 0, expected 1000 1000 1000 1000." "${replaced[@]}"
hardened_except --memory --memory 2g
live_case "memory 2g" fail "cgroup memory.max is 2147483648, expected 1073741824." "${replaced[@]}"
hardened_except --cpus --cpus 2
live_case "cpus 2" fail "cgroup cpu.max is 200000 100000, expected 100000 100000." "${replaced[@]}"
# An explicit wrong value. Neither a missing --pids-limit nor --pids-limit -1
# is used: GitHub runners report a host-set pids.max even for an explicitly
# unlimited container (17436 and 16765 seen), not "max". A missing
# pids_limit stays covered by the config case "pids_limit removed".
hardened_except --pids-limit --pids-limit 512
live_case "pids limit 512" fail "cgroup pids.max is 512, expected 256." "${replaced[@]}"
hardened_except --read-only
live_case "no read-only root" fail "/ is mounted rw, expected ro." "${replaced[@]}"
hardened_except --read-only
live_case "no read-only root (the write outside /tmp succeeds)" fail "a write to /workspace/.devmirror-ci-rofs-probe was not refused with EROFS (got: WRITTEN)." "${replaced[@]}"
# Docker mounts a tmpfs nosuid,nodev,noexec unless told otherwise, so only an
# explicit suid (or dev, exec) option weakens the live mount.
hardened_except --tmpfs --tmpfs "/tmp:size=512m,mode=1777,nodev,suid"
live_case "tmpfs with suid" fail "missing nosuid." "${replaced[@]}"
hardened_except --tmpfs --tmpfs "/tmp:size=512m,mode=1777,nosuid,dev"
live_case "tmpfs with dev" fail "missing nodev." "${replaced[@]}"
hardened_except --tmpfs --tmpfs "/tmp:size=512m,mode=1777,nosuid,nodev,exec"
live_case "tmpfs with exec" fail "missing noexec." "${replaced[@]}"
hardened_except --tmpfs --tmpfs "/tmp:size=1g,mode=1777,nosuid,nodev"
live_case "tmpfs size 1g" fail "missing size=524288k." "${replaced[@]}"
docker rm --force "$live_container" > /dev/null 2>&1 || true

echo "=== ${passed} as expected, ${failed} unexpected"
[ "$failed" -eq 0 ]
