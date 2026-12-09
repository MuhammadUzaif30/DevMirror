# Worker hardening checks (Docker acceptance criteria 7 and 13), sourced by
# the CI smoke step 13 and by tests/ci/worker-hardening.test.sh, which runs
# them against weakened copies to prove that each one can fail.
#
# Each check prints one "::error::" line per finding and returns non-zero if
# there was any, so every finding is reported, not only the first one.

# The configuration the worker service must have (compose.yaml). H2 compares
# the /tmp tmpfs options as a set; Docker adds noexec to the live mount on
# its own (checked by H13), so it is not part of the configured set.
worker_hardening_expected_tmpfs="size=512m,mode=1777,nosuid,nodev"
# H14 writes into this directory, which must belong to uid 1000. The Compose
# worker uses /workspace. In the production image only /workspace/apps/api/dist
# belongs to uid 1000 (the rest of /workspace belongs to root), so step 19 sets
# this to that directory after sourcing this file.
worker_hardening_write_dir=/workspace

# H1-H10 and P1: checks the output of `docker inspect <container>` ($1,
# JSON) for one container. $2 labels the messages. Needs only node.
worker_hardening_config_failures() {
  local inspect_json="$1" label="$2"
  node -e '
    const [label, expectedTmpfs] = process.argv.slice(1);
    const parsed = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    const container = Array.isArray(parsed) ? parsed[0] : parsed;
    if (!container || !container.HostConfig || !container.Config) {
      console.log(`::error::Worker hardening (${label}): docker inspect returned no container.`);
      process.exit(1);
    }
    const host = container.HostConfig;
    const show = (value) => (value === undefined ? "missing" : JSON.stringify(value));
    let failures = 0;
    const fail = (path, actual, expected) => {
      console.log(`::error::Worker hardening (${label}): ${path} is ${actual}, expected ${expected}.`);
      failures += 1;
    };
    const same = (path, actual, expected) => {
      if (JSON.stringify(actual) !== JSON.stringify(expected)) fail(path, show(actual), JSON.stringify(expected));
    };
    same("HostConfig.ReadonlyRootfs", host.ReadonlyRootfs, true);
    const tmpfs = host.Tmpfs && host.Tmpfs["/tmp"];
    const options = (value) => (typeof value === "string" ? value.split(",").map((o) => o.trim()).filter(Boolean).sort() : []);
    if (typeof tmpfs !== "string" || JSON.stringify(options(tmpfs)) !== JSON.stringify(options(expectedTmpfs))) {
      fail("HostConfig.Tmpfs[\"/tmp\"]", typeof tmpfs === "string" ? tmpfs : "missing", expectedTmpfs);
    }
    same("HostConfig.CapDrop", host.CapDrop, ["ALL"]);
    if (Array.isArray(host.CapAdd) ? host.CapAdd.length > 0 : host.CapAdd != null) fail("HostConfig.CapAdd", show(host.CapAdd), "none");
    same("HostConfig.SecurityOpt", host.SecurityOpt, ["no-new-privileges:true"]);
    same("HostConfig.Memory", host.Memory, 1073741824);
    same("HostConfig.NanoCpus", host.NanoCpus, 1000000000);
    same("HostConfig.PidsLimit", host.PidsLimit, 256);
    same("Config.User", container.Config.User, "1000:1000");
    same("HostConfig.Privileged", host.Privileged, false);
    same("Config.StopTimeout", container.Config.StopTimeout, 10);
    // P1: no published host port, neither configured nor live. The image
    // exposes 4000/tcp, which inspect lists with a null value: not published.
    for (const [path, ports] of [["HostConfig.PortBindings", host.PortBindings], ["NetworkSettings.Ports", container.NetworkSettings && container.NetworkSettings.Ports]]) {
      for (const [port, bindings] of Object.entries(ports || {})) {
        for (const binding of bindings || []) {
          console.log(`::error::Worker ports (${label}): ${path} publishes ${binding.HostIp || "0.0.0.0"}:${binding.HostPort} for ${port}.`);
          failures += 1;
        }
      }
    }
    process.exit(failures === 0 ? 0 : 1);
  ' "$label" "$worker_hardening_expected_tmpfs" <<< "$inspect_json"
}

# P2: `docker port` must print nothing for the container ($1).
worker_ports_failures() {
  local container="$1" label="$2" output
  output="$(docker port "$container")" || {
    echo "::error::Worker ports (${label}): docker port failed."
    return 1
  }
  if [ -n "$output" ]; then
    echo "::error::Worker ports (${label}): docker port printed: $(tr '\n' ' ' <<< "$output")."
    return 1
  fi
}

# H11-H14: checks inside the running container ($1) with docker exec, so
# what is enforced is checked, not only what is configured.
# - H11 every process: uid and gid 1000, no capabilities, no_new_privs set;
# - H12 the cgroup v2 limits;
# - H13 / mounted read-only; /tmp a tmpfs with rw,nosuid,nodev,noexec and
#   512 MiB, mode 1777 (other options, such as relatime, are not checked);
# - H14 worker_hardening_write_dir (default /workspace) belongs to uid 1000
#   (so a refused write can only be the
#   read-only file system) and a write there fails with EROFS, while the same
#   write to /tmp succeeds (positive control).
worker_hardening_live_failures() {
  local container="$1" label="$2" output
  # One exec prints facts; the comparison happens here.
  output="$(docker exec -i "$container" sh -s -- "$worker_hardening_write_dir" << 'IN_CONTAINER'
for process in /proc/[0-9]*; do
  status="$(cat "$process/status" 2> /dev/null)" || continue
  printf 'process %s %s' "${process#/proc/}" "$(printf '%s\n' "$status" | sed -n 's/^Name:[[:space:]]*//p')"
  printf '%s\n' "$status" | awk '/^(Uid|Gid|CapInh|CapPrm|CapEff|CapBnd|CapAmb|NoNewPrivs):/ { $1 = $1; printf " %s", $0 } END { printf "\n" }'
done
if [ -f /sys/fs/cgroup/cgroup.controllers ]; then echo "cgroup v2"; else echo "cgroup none"; fi
for file in memory.max cpu.max pids.max; do printf 'cgroup %s %s\n' "$file" "$(cat "/sys/fs/cgroup/$file" 2> /dev/null || echo missing)"; done
awk '$2 == "/" || $2 == "/tmp" { print "mount", $2, $3, $4 }' /proc/mounts
printf 'tmpmode %s\n' "$(stat -c %a /tmp)"
printf 'workspace-owner %s\n' "$(stat -c %u "$1")"
node -e '
  const fs = require("node:fs");
  for (const [name, file] of [["workspace", process.argv[1] + "/.devmirror-ci-rofs-probe"], ["tmp", "/tmp/devmirror-ci-write-probe"]]) {
    try { fs.writeFileSync(file, "x"); fs.rmSync(file); console.log("write", name, "WRITTEN"); }
    catch (error) { console.log("write", name, error.code || "unknown"); }
  }
' "$1"
IN_CONTAINER
)" || {
    echo "::error::Worker hardening (${label}, live): docker exec failed."
    return 1
  }
  awk -v label="$label" -v dir="$worker_hardening_write_dir" '
    function fail(message) { print "::error::Worker hardening (" label ", live): " message; failures++ }
    $1 == "process" {
      processes++
      line = $0
      want["Uid:"] = "1000 1000 1000 1000"; want["Gid:"] = "1000 1000 1000 1000"
      want["CapInh:"] = "0000000000000000"; want["CapPrm:"] = "0000000000000000"; want["CapEff:"] = "0000000000000000"
      want["CapBnd:"] = "0000000000000000"; want["CapAmb:"] = "0000000000000000"; want["NoNewPrivs:"] = "1"
      for (key in want) {
        start = index(line, " " key " ")
        if (start == 0) { fail("process " $2 " (" $3 ") has no " key " line."); continue }
        rest = substr(line, start + length(key) + 2)
        n = split(want[key], parts, " ")
        actual = ""
        split(rest, words, " ")
        for (i = 1; i <= n; i++) actual = actual (i > 1 ? " " : "") words[i]
        if (actual != want[key]) fail("process " $2 " (" $3 ") has " key " " actual ", expected " want[key] ".")
      }
    }
    $1 == "cgroup" && $2 == "none" { fail("/sys/fs/cgroup is not cgroup v2 (no cgroup.controllers); the limits cannot be read.") }
    $1 == "cgroup" && $2 == "memory.max" && $3 != "1073741824" { fail("cgroup memory.max is " $3 ", expected 1073741824.") }
    $1 == "cgroup" && $2 == "cpu.max" && ($3 " " $4) != "100000 100000" { fail("cgroup cpu.max is " $3 " " $4 ", expected 100000 100000.") }
    $1 == "cgroup" && $2 == "pids.max" && $3 != "256" { fail("cgroup pids.max is " $3 ", expected 256.") }
    $1 == "mount" && $2 == "/" {
      root_seen = 1
      split($4, opts, ","); if (opts[1] != "ro") fail("/ is mounted " opts[1] ", expected ro.")
    }
    $1 == "mount" && $2 == "/tmp" {
      tmp_seen = 1
      delete have; n = split($4, opts, ","); for (i = 1; i <= n; i++) have[opts[i]] = 1
      if ($3 != "tmpfs") fail("/tmp is " $3 ", expected tmpfs.")
      split("rw nosuid nodev noexec size=524288k", required, " ")
      for (i in required) if (!(required[i] in have)) fail("/tmp mount options are " $4 ", missing " required[i] ".")
      split("ro suid dev exec", forbidden, " ")
      for (i in forbidden) if (forbidden[i] in have) fail("/tmp mount options are " $4 ", must not include " forbidden[i] ".")
    }
    $1 == "tmpmode" && $2 != "1777" { fail("/tmp mode is " $2 ", expected 1777.") }
    $1 == "workspace-owner" && $2 != "1000" { fail(dir " belongs to uid " $2 ", expected 1000 (a refused write would not prove a read-only file system).") }
    $1 == "write" && $2 == "workspace" { write_seen++; if ($3 != "EROFS") fail("a write to " dir "/.devmirror-ci-rofs-probe was not refused with EROFS (got: " $3 ").") }
    $1 == "write" && $2 == "tmp" { control_seen++; if ($3 != "WRITTEN") fail("the /tmp write control failed (got: " $3 ").") }
    END {
      if (processes < 1) fail("no process was listed.")
      if (!root_seen) fail("no / mount was listed.")
      if (!tmp_seen) fail("no /tmp mount was listed.")
      if (write_seen != 1 || control_seen != 1) fail("the write test did not run.")
      exit failures > 0 ? 1 : 0
    }
  ' <<< "$output"
}
