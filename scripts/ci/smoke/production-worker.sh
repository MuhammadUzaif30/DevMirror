# The production worker for the CI smoke steps (step 19): the production
# image (`docker build --target prod`, apps/api/Dockerfile) running plain
# `node apps/api/dist/worker.js`, never `tsx watch`. Sourced after lib.sh,
# worker-graceful-stop.sh (worker_health_js, worker_monotonic_ms) and
# worker-hardening.sh.
#
# Compose does not manage this container: it is started with docker run on the
# Compose project's network, with the same hardening, secrets and environment
# as the worker service in compose.yaml. Step 19's failure paths never
# remove it (the diagnostics step prints its state and logs); only the
# always-run cleanup step in .github/workflows/ci.yml removes it, before
# `compose down`, which cannot remove the network while it is attached.
# production_worker_write_dir is read by step 19 (SC2034).
# shellcheck shell=bash disable=SC2154,SC2034
production_worker_container=devmirror-ci-prodworker
# CI builds the image as devmirror-api:ci ("Build API production image").
# DEVMIRROR_CI_PRODUCTION_IMAGE is never set in CI; a local run sets it to a
# throwaway tag so that a devmirror-api:ci image already on the machine is
# left untouched.
production_worker_image="${DEVMIRROR_CI_PRODUCTION_IMAGE:-devmirror-api:ci}"
production_worker_network=devmirror-ci_default
production_worker_command=(node apps/api/dist/worker.js)
# In the production image only apps/api/dist belongs to uid 1000.
production_worker_write_dir=/workspace/apps/api/dist
# Measured locally (10 runs of step 19): healthy 10.45-11.49 s after docker run.
production_worker_healthy_limit_ms=60000

# The worker service's settings from compose.yaml, as docker run flags. The
# commas belong to the --tmpfs value (SC2054).
# shellcheck disable=SC2054
production_worker_hardening=(
  --init --restart on-failure:3 --stop-timeout 10
  --read-only --tmpfs /tmp:size=512m,mode=1777,nosuid,nodev
  --user 1000:1000 --cap-drop ALL --security-opt no-new-privileges:true
  --memory 1g --cpus 1 --pids-limit 256
)
# Passwords are mounted read-only from the CI's password files, as Compose
# secrets are; they never appear in arguments or the environment.
production_worker_runtime=(
  --mount "type=bind,source=${DEVMIRROR_POSTGRES_WORKER_PASSWORD_FILE:?},target=/run/secrets/postgres_worker_password,readonly"
  --mount "type=bind,source=${DEVMIRROR_REDIS_WORKER_PASSWORD_FILE:?},target=/run/secrets/redis_worker_password,readonly"
  -e DATABASE_URL=postgresql://devmirror_worker@postgres:5432/devmirror
  -e DATABASE_PASSWORD_FILE=/run/secrets/postgres_worker_password
  -e REDIS_URL=redis://redis:6379/0
  -e REDIS_USERNAME=worker
  -e REDIS_PASSWORD_FILE=/run/secrets/redis_worker_password
  -e DEVMIRROR_SCAN_MAX_ARCHIVE_BYTES=
  -e DEVMIRROR_SCAN_MAX_EXTRACTED_BYTES=
  -e DEVMIRROR_SCAN_MAX_ENTRIES=
  -e DEVMIRROR_SCAN_MAX_FILES=
  -e DEVMIRROR_SCAN_MAX_FILE_BYTES=
  -e DEVMIRROR_SCAN_MAX_PATH_BYTES=
  -e DEVMIRROR_SCAN_MAX_PATH_DEPTH=
  -e DEVMIRROR_SCAN_MAX_FILE_PARSE_MS=
  -e DEVMIRROR_SCAN_MAX_PARSE_MS=
  -e DEVMIRROR_SCAN_MAX_PARSED_BYTES=
  -e DEVMIRROR_SCAN_MAX_KILLED_FILES=
  -e DEVMIRROR_SCAN_MAX_SYMBOLS_PER_FILE=
  -e DEVMIRROR_SCAN_MAX_SYMBOLS=
  -e DEVMIRROR_SCAN_MAX_CONFIG_FILE_BYTES=
  -e DEVMIRROR_SCAN_MAX_CONFIG_BYTES=
  -e DEVMIRROR_SCAN_MAX_RESOLVE_MS=
  -e DEVMIRROR_SCAN_MAX_RELATIONS_PER_FILE=
  -e DEVMIRROR_SCAN_MAX_RELATIONS=
  -e DEVMIRROR_SCAN_MAX_TRACE_MS=
  # MSGPACKR_NATIVE_ACCELERATION_DISABLED=true is not passed: the production
  # image sets it (apps/api/Dockerfile, prod stage), and R1, R5, R6 and R11a
  # prove it reaches the worker. A local run's DEVMIRROR_CI_PRODUCTION_IMAGE
  # must therefore name an image built from this commit's Dockerfile.
)
# docker run stores a health command as CMD-SHELL; compose.yaml stores it as
# CMD. worker_health_js contains no ", $, ` or \, so it can be double-quoted.
production_worker_health=(
  --health-cmd "node -e \"${worker_health_js}\""
  --health-interval 5s --health-timeout 3s --health-retries 3 --health-start-period 30s
)

# production_worker_start [extra docker run flags]: starts the production
# worker, detached. Prints nothing.
production_worker_start() {
  docker run --detach --name "$production_worker_container" --network "$production_worker_network" \
    "${production_worker_hardening[@]}" "${production_worker_runtime[@]}" "${production_worker_health[@]}" \
    "$@" "$production_worker_image" "${production_worker_command[@]}" > /dev/null
}

# production_worker_wait_healthy <started ms>: waits until the container is
# healthy, at most production_worker_healthy_limit_ms after <started ms>
# (worker_monotonic_ms). Prints the time it took.
production_worker_wait_healthy() {
  local started_ms="$1" status="" elapsed_ms
  while :; do
    status="$(docker inspect --format '{{.State.Health.Status}}' "$production_worker_container" 2> /dev/null || true)"
    elapsed_ms="$(( $(worker_monotonic_ms) - started_ms ))"
    if [ "$status" = "healthy" ]; then break; fi
    if [ "$elapsed_ms" -ge "$production_worker_healthy_limit_ms" ]; then
      echo "::error::Production worker: not healthy within ${production_worker_healthy_limit_ms} ms after it was started (status ${status:-unknown})." >&2
      return 1
    fi
    sleep 0.25
  done
  echo "Production worker: healthy ${elapsed_ms} ms after it was started (limit ${production_worker_healthy_limit_ms} ms, margin $(( production_worker_healthy_limit_ms - elapsed_ms )) ms)."
}

# R1: production_worker_parity_failures <Compose worker inspect JSON>
# <production worker inspect JSON>. Compares an explicit list of fields, never
# the whole object, and every environment variable's value except NODE_ENV
# (development in the Compose image, production here). The health command and
# the command differ on purpose (CMD-SHELL against CMD, node against tsx) and
# are checked elsewhere. Messages name the field or the variable, never an
# environment value.
production_worker_parity_failures() {
  node -e '
    const fs = require("node:fs");
    const [compose, production] = fs.readFileSync(0, "utf8").split("\n--- production ---\n").map((text) => {
      const parsed = JSON.parse(text);
      return Array.isArray(parsed) ? parsed[0] : parsed;
    });
    if (!compose || !production) {
      console.log("::error::Production worker parity: docker inspect returned no container.");
      process.exit(1);
    }
    const show = (value) => (value === undefined ? "missing" : JSON.stringify(value));
    const health = (c) => c.Config.Healthcheck || {};
    const secretMounts = (c) => (c.Mounts || [])
      .filter((m) => typeof m.Destination === "string" && m.Destination.startsWith("/run/secrets/"))
      .map((m) => ({ type: m.Type, destination: m.Destination, readOnly: m.RW === false }))
      .sort((a, b) => a.destination.localeCompare(b.destination));
    const fields = [
      ["HostConfig.ReadonlyRootfs", (c) => c.HostConfig.ReadonlyRootfs],
      ["HostConfig.Tmpfs", (c) => c.HostConfig.Tmpfs],
      ["HostConfig.CapDrop", (c) => c.HostConfig.CapDrop],
      ["HostConfig.CapAdd", (c) => c.HostConfig.CapAdd],
      ["HostConfig.SecurityOpt", (c) => c.HostConfig.SecurityOpt],
      ["HostConfig.Memory", (c) => c.HostConfig.Memory],
      ["HostConfig.MemorySwap", (c) => c.HostConfig.MemorySwap],
      ["HostConfig.NanoCpus", (c) => c.HostConfig.NanoCpus],
      ["HostConfig.PidsLimit", (c) => c.HostConfig.PidsLimit],
      ["Config.User", (c) => c.Config.User],
      ["HostConfig.Privileged", (c) => c.HostConfig.Privileged],
      ["HostConfig.Init", (c) => c.HostConfig.Init],
      ["HostConfig.RestartPolicy", (c) => c.HostConfig.RestartPolicy],
      ["Config.StopTimeout", (c) => c.Config.StopTimeout],
      ["Config.StopSignal", (c) => c.Config.StopSignal],
      ["Config.Healthcheck.Interval", (c) => health(c).Interval],
      ["Config.Healthcheck.Timeout", (c) => health(c).Timeout],
      ["Config.Healthcheck.StartPeriod", (c) => health(c).StartPeriod],
      ["Config.Healthcheck.Retries", (c) => health(c).Retries],
      ["secret mounts (type, destination, read-only)", secretMounts],
    ];
    let failures = 0;
    for (const [name, read] of fields) {
      const expected = read(compose);
      const actual = read(production);
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        console.log(`::error::Production worker parity: ${name} is ${show(actual)}; the Compose worker has ${show(expected)}.`);
        failures += 1;
      }
    }
    const environment = (c) => new Map((c.Config.Env || []).map((entry) => {
      const at = entry.indexOf("=");
      return at < 0 ? [entry, ""] : [entry.slice(0, at), entry.slice(at + 1)];
    }));
    const composeEnv = environment(compose);
    const productionEnv = environment(production);
    const names = [...new Set([...composeEnv.keys(), ...productionEnv.keys()])].filter((name) => name !== "NODE_ENV").sort();
    for (const name of names) {
      if (!productionEnv.has(name)) {
        console.log(`::error::Production worker parity: environment variable ${name} is not set; the Compose worker sets it.`);
        failures += 1;
      } else if (!composeEnv.has(name)) {
        console.log(`::error::Production worker parity: environment variable ${name} is set; the Compose worker does not set it.`);
        failures += 1;
      } else if (productionEnv.get(name) !== composeEnv.get(name)) {
        console.log(`::error::Production worker parity: environment variable ${name} differs from the Compose worker (value not shown).`);
        failures += 1;
      }
    }
    process.exit(failures === 0 ? 0 : 1);
  ' <<< "$1
--- production ---
$2"
}

# R5 and R6 (the process half): production_worker_process_failures
# <container>. PID 1 must be docker-init (--init), exactly one process must
# run `node apps/api/dist/worker.js`, no process may run tsx, and that
# process's environment must have NODE_ENV=production and
# MSGPACKR_NATIVE_ACCELERATION_DISABLED=true. Only those two values are read.
production_worker_process_failures() {
  local container="$1" output
  output="$(docker exec -i "$container" sh -s << 'IN_CONTAINER'
for process in /proc/[0-9]*; do
  [ -r "$process/cmdline" ] || continue
  command="$(tr '\0' ' ' < "$process/cmdline" 2> /dev/null | sed 's/ $//')"
  [ -n "$command" ] || continue
  printf 'process %s %s\n' "${process#/proc/}" "$command"
  if [ "$command" = "node apps/api/dist/worker.js" ]; then
    for name in NODE_ENV MSGPACKR_NATIVE_ACCELERATION_DISABLED; do
      printf 'environ %s %s\n' "$name" "$(tr '\0' '\n' < "$process/environ" | sed -n "s/^${name}=//p")"
    done
  fi
done
IN_CONTAINER
)" || {
    echo "::error::Production worker: docker exec failed while listing processes."
    return 1
  }
  awk '
    function fail(message) { print "::error::Production worker: " message; failures++ }
    # The listing shell and its children are not the worker.
    $1 == "process" && $3 == "sh" && $4 == "-s" { next }
    $1 == "process" {
      command = $0; sub(/^process [0-9]+ /, "", command)
      if ($2 == "1") { pid1 = $3; n = split(pid1, parts, "/"); pid1 = parts[n] }
      if (command == "node apps/api/dist/worker.js") workers++
      if (command ~ /(^|[ \/])tsx( |$)/) fail("a process runs tsx: " command ".")
    }
    $1 == "environ" { value = $0; sub(/^environ [A-Z_]+ ?/, "", value); env[$2] = value; env_seen[$2] = 1 }
    END {
      if (pid1 != "docker-init") fail("PID 1 is " (pid1 == "" ? "unknown" : pid1) ", expected docker-init (--init, as in compose.yaml).")
      if (workers + 0 != 1) fail("expected exactly 1 process running \"node apps/api/dist/worker.js\"; found " workers + 0 ".")
      if (workers + 0 == 1) {
        if (env["NODE_ENV"] != "production") fail("NODE_ENV is \"" env["NODE_ENV"] "\" in the worker process, expected \"production\".")
        if (env["MSGPACKR_NATIVE_ACCELERATION_DISABLED"] != "true") fail("MSGPACKR_NATIVE_ACCELERATION_DISABLED is \"" env["MSGPACKR_NATIVE_ACCELERATION_DISABLED"] "\" in the worker process, expected \"true\".")
      }
      exit failures > 0 ? 1 : 0
    }
  ' <<< "$output"
}

# R6 (msgpackr itself): with the container's environment msgpackr must report
# native acceleration off; the positive control, with the variable set to
# false for that one exec only, must report it on, so the add-on is really in
# the image and "off" is not just a missing add-on.
production_worker_msgpackr_failures() {
  local container="$1" off on failures=0
  off="$(docker exec "$container" node -e 'process.stdout.write(String(require("msgpackr").isNativeAccelerationEnabled))' 2>&1 || true)"
  on="$(docker exec -e MSGPACKR_NATIVE_ACCELERATION_DISABLED=false "$container" node -e 'process.stdout.write(String(require("msgpackr").isNativeAccelerationEnabled))' 2>&1 || true)"
  if [ "$off" != "false" ]; then
    echo "::error::Production worker: msgpackr native acceleration is ${off:-<no output>} with the worker's environment, expected false."
    failures=$((failures + 1))
  fi
  if [ "$on" != "true" ]; then
    echo "::error::Production worker: msgpackr native acceleration is ${on:-<no output>} with MSGPACKR_NATIVE_ACCELERATION_DISABLED=false, expected true (the native add-on must be in the image, or \"false\" proves nothing)."
    failures=$((failures + 1))
  fi
  [ "$failures" = 0 ]
}

# R7 control: runs the health command stored in the running container
# (docker inspect, the CMD-SHELL string) exactly as Docker does, /bin/sh -c,
# in one-off containers of the production image with no network: no
# heartbeat file must exit 1 and a file 21 s old must exit 1, each beside a
# fresh file that must exit 0. The file's age is set with the container's
# own clock.
production_worker_health_control_container=devmirror-ci-prodworker-health-control
production_worker_health_case() {
  local health_command="$1" age="$2"
  docker run --rm --name "$production_worker_health_control_container" --network none \
    --read-only --tmpfs /tmp:size=64m,mode=1777,nosuid,nodev --user 1000:1000 --cap-drop ALL \
    --security-opt no-new-privileges:true --entrypoint /bin/sh "$production_worker_image" -c '
      if [ "$2" != none ]; then
        mkdir -p /tmp/devmirror-worker && touch -d "@$(( $(date +%s) - $2 ))" /tmp/devmirror-worker/heartbeat || exit 99
      fi
      exec /bin/sh -c "$1"' sh "$health_command" "$age" > /dev/null 2>&1
}
production_worker_health_control_failures() {
  local health_command="$1" failures=0 label age expected status
  for check in "a fresh heartbeat file:0:0" "no heartbeat file:none:1" "a fresh heartbeat file:0:0" "a heartbeat file 21 s old:21:1"; do
    IFS=: read -r label age expected <<< "$check"
    status=0
    production_worker_health_case "$health_command" "$age" || status=$?
    if [ "$status" != "$expected" ]; then
      echo "::error::Production worker health control: the stored health command exited ${status} with ${label}, expected ${expected}."
      failures=$((failures + 1))
    else
      echo "Production worker health control: the stored health command exited ${status} with ${label}, as expected."
    fi
  done
  [ "$failures" = 0 ]
}

# R11 (C2c): the msgpackr start guard on the production image. The worker
# must refuse to start unless MSGPACKR_NATIVE_ACCELERATION_DISABLED is exactly
# "true" (apps/api/src/config/msgpackr-guard.ts), the image must set it, and
# the guard must run before msgpackr is evaluated. Each case is a one-off
# container of the production image: --rm, no network, the worker's hardening
# without its restart policy and stop timeout (--rm refuses a restart
# policy), no secrets or credentials, and `timeout 30`. The name starts with
# devmirror-ci-prodworker, so the cleanup step removes any leftover.
production_worker_guard_container=devmirror-ci-prodworker-guard
production_worker_guard_not_set="DevMirror worker could not start: MSGPACKR_NATIVE_ACCELERATION_DISABLED is not set; it must be \"true\" so that msgpackr's native add-on stays off."
production_worker_guard_not_exact="DevMirror worker could not start: MSGPACKR_NATIVE_ACCELERATION_DISABLED must be exactly \"true\" so that msgpackr's native add-on stays off."
# The worker's next check after the guard (worker.ts, loadRedisConfig).
production_worker_guard_next="DevMirror worker could not start: REDIS_URL is required."
# R11c: a preload that prints this marker if anything resolves
# msgpackr-extract, which msgpackr does only while it is evaluated with its
# native add-on enabled (node_modules/msgpackr/node-index.js).
production_worker_guard_marker="R11c-marker:msgpackr-extract-resolved"
production_worker_guard_hook="data:text/javascript,import{registerHooks}from\"node:module\";registerHooks({resolve(s,c,n){if(s===\"msgpackr-extract\")process.stderr.write(\"${production_worker_guard_marker}\\n\");return n(s,c)}});"

# production_worker_guard_run <docker run flags...> -- <command...>: runs one
# case and prints its combined output; the exit code is the case's.
production_worker_guard_run() {
  local flags=() hardening=() skip=0 flag
  while [ "$1" != "--" ]; do flags+=("$1"); shift; done
  shift
  for flag in "${production_worker_hardening[@]}"; do
    if [ "$skip" = 1 ]; then skip=0; continue; fi
    case "$flag" in --restart | --stop-timeout) skip=1; continue ;; esac
    hardening+=("$flag")
  done
  timeout 30 docker run --rm --name "$production_worker_guard_container" --network none \
    "${hardening[@]}" "${flags[@]}" "$production_worker_image" "$@" 2>&1
}

# production_worker_guard_case <label> <expected exit> <expected line>
# <expected marker count> <docker run flags...> -- <command...>
production_worker_guard_case() {
  local label="$1" expected_status="$2" expected_line="$3" expected_markers="$4" output status=0 lines=1 markers guard_lines=0
  shift 4
  output="$(production_worker_guard_run "$@")" || status=$?
  if [ -n "$expected_line" ]; then
    lines="$(grep -cxF -- "$expected_line" <<< "$output" || true)"
  fi
  markers="$(grep -cxF -- "$production_worker_guard_marker" <<< "$output" || true)"
  # Cases that must pass the guard must not print either guard line.
  if [ "$expected_line" != "$production_worker_guard_not_set" ] && [ "$expected_line" != "$production_worker_guard_not_exact" ]; then
    guard_lines="$(grep -cxF -e "$production_worker_guard_not_set" -e "$production_worker_guard_not_exact" <<< "$output" || true)"
  fi
  if [ "$status" != "$expected_status" ] || [ "$lines" != 1 ] || [ "$markers" != "$expected_markers" ] || [ "$guard_lines" != 0 ]; then
    echo "::error::Production worker guard: ${label}: exit ${status} (expected ${expected_status}), ${lines} expected line(s) (expected 1: \"${expected_line:-none required}\"), ${markers} msgpackr-extract marker(s) (expected ${expected_markers}), ${guard_lines} guard line(s) where none may appear."
    echo "Output (first 5 lines): $(head -n 5 <<< "$output" | cut -c1-300)"
    return 1
  fi
  echo "Production worker guard: ${label}: exit ${status}${expected_line:+, exactly one \"${expected_line}\" line}, ${markers} msgpackr-extract marker(s), as expected."
}

# R11a: the image's environment holds exactly one
# MSGPACKR_NATIVE_ACCELERATION_DISABLED entry, and it is "true".
production_worker_image_env_failures() {
  local entries
  entries="$(docker image inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$production_worker_image" | grep -c '^MSGPACKR_NATIVE_ACCELERATION_DISABLED=' || true)"
  if [ "$entries" != 1 ] || ! docker image inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$production_worker_image" | grep -qxF 'MSGPACKR_NATIVE_ACCELERATION_DISABLED=true'; then
    echo "::error::Production worker guard: the image ${production_worker_image} has ${entries} MSGPACKR_NATIVE_ACCELERATION_DISABLED entries in Config.Env, expected exactly one, MSGPACKR_NATIVE_ACCELERATION_DISABLED=true (apps/api/Dockerfile, prod stage)."
    return 1
  fi
  echo "Production worker guard: R11a: the image's Config.Env has exactly one MSGPACKR_NATIVE_ACCELERATION_DISABLED entry, =true."
}

# R11b and R11c: every case reports; fails if any case failed.
production_worker_guard_failures() {
  local failures=0
  production_worker_image_env_failures || failures=$((failures + 1))
  # R11b: refusals, unset (env -u, because docker run -e cannot remove an
  # image ENV) and "false", each with exit 1 and exactly one guard line.
  production_worker_guard_case "R11b unset" 1 "$production_worker_guard_not_set" 0 \
    --entrypoint env -- -u MSGPACKR_NATIVE_ACCELERATION_DISABLED node "${production_worker_command[@]:1}" || failures=$((failures + 1))
  production_worker_guard_case "R11b false" 1 "$production_worker_guard_not_exact" 0 \
    -e MSGPACKR_NATIVE_ACCELERATION_DISABLED=false -- "${production_worker_command[@]}" || failures=$((failures + 1))
  # R11b control: the image's own value passes the guard; the worker stops at
  # its next check (no Redis settings here) and prints no guard line.
  production_worker_guard_case "R11b control (the image's value)" 1 "$production_worker_guard_next" 0 \
    -- "${production_worker_command[@]}" || failures=$((failures + 1))
  # R11c: with "false" and the preload, the refused worker must never have
  # evaluated msgpackr (no marker); the control imports bullmq itself, the
  # worker's real path to msgpackr, and must show the marker once.
  production_worker_guard_case "R11c refused worker, preload, false" 1 "$production_worker_guard_not_exact" 0 \
    -e MSGPACKR_NATIVE_ACCELERATION_DISABLED=false -- node --import "$production_worker_guard_hook" "${production_worker_command[@]:1}" || failures=$((failures + 1))
  production_worker_guard_case "R11c control: import bullmq, preload, false" 0 "" 1 \
    -e MSGPACKR_NATIVE_ACCELERATION_DISABLED=false -- node --import "$production_worker_guard_hook" --input-type=module -e 'await import("bullmq");' || failures=$((failures + 1))
  [ "$failures" = 0 ]
}
