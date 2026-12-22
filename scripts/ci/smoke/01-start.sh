#!/usr/bin/env bash
# CI smoke step 01: start the stack, health and readiness.
# Run by .github/workflows/ci.yml (one workflow step per script, in
# number order); moved verbatim from the former single smoke step.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

# Without the role password files, which are optional: the stack must start.
"${compose_without_role_files[@]}" up --build --detach --wait --wait-timeout 180

# The one-shot role setup ran to its end; everything else waited for it.
test "$(docker inspect --format '{{.State.Status}} {{.State.ExitCode}}' "$("${compose[@]}" ps --all --quiet db-roles)")" = "exited 0"

health_response="$(curl --fail --silent --show-error http://127.0.0.1:5173/api/v1/health)"
test "$health_response" = '{"status":"ok","service":"api"}'

ready_response="$(curl --fail --silent --show-error http://127.0.0.1:5173/api/v1/ready)"
test "$ready_response" = '{"status":"ok","service":"api","dependencies":{"postgres":"ok","redis":"ok"}}'

# Docker acceptance criterion 2: exactly the expected services are running
# (sorted and compared whole, so an extra or a missing service fails).
expected_services="api frontend postgres redis worker"
running_services="$("${compose[@]}" ps --services --status running | sort | tr '\n' ' ' | sed 's/ $//')"
if [ "$running_services" != "$expected_services" ]; then
  echo "::error::Docker acceptance criterion 2: expected exactly the running services '${expected_services}'; found '${running_services:-<none>}'." >&2
  exit 1
fi
echo "Docker acceptance criterion 2: the running services are exactly ${expected_services}."

# Docker acceptance criterion 9: in each of those containers the main
# process runs with real, effective and saved uid all non-zero, checked on
# the RUNNING processes (docker top), not on the image's USER: postgres
# starts as root and drops to its own user in its entrypoint. Every service
# runs under Docker's init (init: true), so the main process is the init's
# single child; no other process it started may run as root either. Docker's init
# itself runs as the container's configured user, so it is root where the
# service sets none (postgres); it is reported, not counted.
root_failures=0
summary=""
for service in $expected_services; do
  container="$("${compose[@]}" ps --quiet "$service")"
  init_pid="$(docker inspect --format '{{.State.Pid}}' "$container")"
  processes="$(docker top "$container" -o pid,ppid,ruid,euid,suid,comm | tail -n +2)"
  init_row="$(awk -v p="$init_pid" '$1 == p' <<< "$processes")"
  init_comm="$(awk '{ print $6 }' <<< "$init_row")"
  if [ "$init_comm" = "docker-init" ]; then
    main_rows="$(awk -v p="$init_pid" '$2 == p' <<< "$processes")"
  else
    main_rows="$init_row"
  fi
  if [ "$(grep -c . <<< "$main_rows" || true)" != "1" ]; then
    echo "::error::Docker acceptance criterion 9: ${service}: expected exactly one main process (the only child of docker-init, PID ${init_pid}); found: $(tr '\n' '|' <<< "$main_rows" | sed 's/|$//')." >&2
    root_failures=$((root_failures + 1))
    continue
  fi
  read -r main_pid _ main_ruid main_euid main_suid main_comm <<< "$main_rows"
  if [ "$main_ruid" = 0 ] || [ "$main_euid" = 0 ] || [ "$main_suid" = 0 ]; then
    echo "::error::Docker acceptance criterion 9: ${service}: the main process ${main_comm} (PID ${main_pid}) runs as root (uids real ${main_ruid}, effective ${main_euid}, saved ${main_suid})." >&2
    root_failures=$((root_failures + 1))
  fi
  # Only the init's descendants: docker exec sessions (the health checks,
  # which run as the container's user) are not part of the service.
  other_root="$(awk -v p="$init_pid" '
    { parent[$1] = $2; line[$1] = $0 }
    END {
      for (pid in parent) {
        if (pid == p) continue
        q = pid; hops = 0
        while (q in parent && q != p && hops < 64) { q = parent[q]; hops++ }
        if (q != p) continue
        split(line[pid], f, " ")
        if (f[3] == 0 || f[4] == 0 || f[5] == 0) printf "%s (PID %s) ", f[6], pid
      }
    }' <<< "$processes" | sed 's/ $//')"
  if [ -n "$other_root" ]; then
    echo "::error::Docker acceptance criterion 9: ${service}: processes running as root: ${other_root}." >&2
    root_failures=$((root_failures + 1))
  fi
  summary+="${summary:+; }${service} ${main_comm} uid ${main_euid}$([ "$init_comm" = docker-init ] && echo " (docker-init uid $(awk '{ print $4 }' <<< "$init_row"))")"
done
if [ "$root_failures" != 0 ]; then
  exit 1
fi
echo "Docker acceptance criterion 9: no main process runs as root: ${summary}."
