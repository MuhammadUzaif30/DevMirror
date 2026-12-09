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
  --mount "type=bind,source=${DEVMIRROR_POSTGRES_PASSWORD_FILE:?},target=/run/secrets/postgres_password,readonly"
  --mount "type=bind,source=${DEVMIRROR_REDIS_WORKER_PASSWORD_FILE:?},target=/run/secrets/redis_worker_password,readonly"
  -e DATABASE_URL=postgresql://devmirror@postgres:5432/devmirror
  -e DATABASE_PASSWORD_FILE=/run/secrets/postgres_password
  -e REDIS_URL=redis://redis:6379/0
  -e REDIS_USERNAME=worker
  -e REDIS_PASSWORD_FILE=/run/secrets/redis_worker_password
  # The production image does not set this yet (C2c); passed explicitly.
  -e MSGPACKR_NATIVE_ACCELERATION_DISABLED=true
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
