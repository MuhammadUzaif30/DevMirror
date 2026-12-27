#!/usr/bin/env bash
# CI smoke step 24: the scanner container (ADR 0004) and the read-only source
# mounts of api and frontend.
# Run by .github/workflows/ci.yml (one workflow step per script, in
# number order).
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
source "$(dirname "${BASH_SOURCE[0]}")/scanner-isolation.sh"

scanner_container="$("${compose[@]}" ps --quiet scanner)"
test -n "$scanner_container"
inspect_json="$(docker inspect "$scanner_container")"

# --- Isolation: configuration, and each check fails for a weakened copy ----
scanner_isolation_failures "$inspect_json"
expect_weakened() {
  local change="$1" message="$2" weakened output
  weakened="$(node -e '
    const all = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    new Function("c", process.argv[1])(all[0]);
    process.stdout.write(JSON.stringify(all));
  ' "$change" <<< "$inspect_json")"
  if output="$(scanner_isolation_failures "$weakened")" || ! grep -qF -- "Scanner isolation: ${message}" <<< "$output"; then
    echo "::error::Scanner isolation: the check did not refuse a weakened copy (${change})." >&2
    exit 1
  fi
}
expect_weakened 'c.HostConfig.NetworkMode = "bridge"' 'NetworkMode is "bridge"'
expect_weakened 'c.NetworkSettings.Networks.extra = {}' 'networks is'
expect_weakened 'c.HostConfig.ReadonlyRootfs = false' 'ReadonlyRootfs is false'
expect_weakened 'c.HostConfig.CapDrop = null' 'CapDrop is null'
expect_weakened 'c.HostConfig.CapAdd = ["CAP_NET_RAW"]' 'CapAdd is'
expect_weakened 'c.HostConfig.SecurityOpt = null' 'SecurityOpt is null'
expect_weakened 'c.HostConfig.Privileged = true' 'Privileged is true'
expect_weakened 'c.HostConfig.PidMode = "host"' 'PidMode is "host"'
expect_weakened 'c.Config.User = ""' 'User is ""'
expect_weakened 'c.HostConfig.Memory = 0' 'Memory is 0'
expect_weakened 'c.HostConfig.NanoCpus = 0' 'NanoCpus is 0'
expect_weakened 'c.HostConfig.PidsLimit = null' 'PidsLimit is null'
expect_weakened 'c.HostConfig.Tmpfs = null' 'Tmpfs is null'
expect_weakened 'c.HostConfig.PortBindings = { "1/tcp": [] }' 'PortBindings is'
expect_weakened 'c.Mounts[0].RW = !c.Mounts[0].RW' 'mounts is'
expect_weakened 'c.Mounts.push({ Type: "bind", Destination: "/run/secrets/x", RW: false })' 'mounts is'
expect_weakened 'c.Config.Env.push("DATABASE_URL=x")' 'environment names is'
echo "Scanner isolation: no network, read-only root and source, no capabilities, no secrets, 768 MiB, 1 CPU, 128 pids; 17 weakened copies are refused."

# --- Isolation, live: what the kernel enforces ------------------------------
live="$("${compose[@]}" exec -T scanner node -e '
  const fs = require("node:fs"), net = require("node:net");
  const attempt = (file) => { try { fs.writeFileSync(file, "x"); fs.rmSync(file); return "written"; } catch (e) { return e.code; } };
  const out = [
    "interfaces=" + fs.readdirSync("/sys/class/net").join(),
    "root=" + attempt("/workspace/x"),
    "source=" + attempt("/workspace/apps/api/src/x"),
    "tmp=" + attempt("/tmp/x"),
    "secrets=" + fs.existsSync("/run/secrets"),
  ];
  const socket = net.connect({ host: "1.1.1.1", port: 443, timeout: 3000 });
  const done = (result) => { console.log([...out, "connect=" + result].join(" ")); process.exit(0); };
  socket.on("connect", () => done("CONNECTED")).on("error", (e) => done(e.code)).on("timeout", () => done("timeout"));
')"
if [ "$live" != "interfaces=lo root=EROFS source=EROFS tmp=written secrets=false connect=ENETUNREACH" ]; then
  echo "::error::Scanner isolation (live): unexpected result: ${live:-no answer}" >&2
  exit 1
fi
echo "Scanner isolation (live): ${live}."

# Only the scanner may write to the socket's folder; only the worker shares it.
for service in api frontend postgres redis; do
  if docker inspect --format '{{range .Mounts}}{{.Destination}} {{end}}' "$("${compose[@]}" ps --quiet "$service")" | grep -q devmirror-scanner; then
    echo "::error::Scanner isolation: ${service} mounts the scanner's socket folder." >&2
    exit 1
  fi
done
worker_socket="$("${compose[@]}" run --rm --no-deps -T worker node -e '
  try { require("node:fs").writeFileSync("/run/devmirror-scanner/x", "x"); console.log("written"); } catch (e) { console.log(e.code); }')"
if [ "$worker_socket" != EROFS ]; then
  echo "::error::Scanner isolation: the worker's write to the socket folder gave ${worker_socket:-no answer}, expected EROFS." >&2
  exit 1
fi

# --- Archives through the real socket ---------------------------------------
expect_gated_tests "scanner container" 12 \
  "${compose[@]}" run --rm --no-deps -T -e NO_COLOR=1 -e XDG_DATA_HOME=/tmp/vitest-data -e DEVMIRROR_RUN_SCANNER_INTEGRATION=1 \
  worker node_modules/.bin/vitest run --configLoader runner apps/api/tests/scanner.integration.test.ts

# --- The scanner is killed in mid-scan --------------------------------------
# The client sends an incomplete archive and waits; then the scanner's main
# process is killed. The client must fail with SCANNER_FAILED, and Docker must
# restart the scanner, which removes the stale socket file and serves again.
started_before="$(docker inspect --format '{{.State.StartedAt}}' "$scanner_container")"
client_log="$RUNNER_TEMP/devmirror-scanner-client.log"
"${compose[@]}" run --rm --no-deps -T worker node --import tsx --input-type=module -e '
  const { scanWithScanner } = await import("/workspace/apps/api/src/scanner/client.ts");
  const { SCAN_LIMITS } = await import("/workspace/apps/api/src/scanner/limits.ts");
  async function* source() {
    yield Buffer.from([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 3]);
    console.log("sending");
    await new Promise(() => {});
  }
  await scanWithScanner({ source: source(), commitSha: "0".repeat(40), limits: { ...SCAN_LIMITS }, timeoutMs: 60_000 })
    .then(() => console.log("RESULT"), (error) => console.log("refused " + error.code));
  process.exit(0);
' > "$client_log" 2>&1 &
client_pid=$!
trap 'kill "$client_pid" 2> /dev/null || true; rm -f -- "$client_log"' EXIT
for _ in $(seq 1 150); do
  if grep -q '^sending$' "$client_log"; then break; fi
  sleep 0.2
done
grep -q '^sending$' "$client_log"
# The scan's child process exists before the kill.
for _ in $(seq 1 50); do
  children="$("${compose[@]}" exec -T scanner sh -c 'grep -l "scanner/child" /proc/[0-9]*/cmdline 2> /dev/null | wc -l' || true)"
  if [ "${children:-0}" -ge 1 ]; then break; fi
  sleep 0.2
done
test "${children:-0}" -ge 1
"${compose[@]}" exec -T scanner sh -c 'for p in /proc/[0-9]*; do if tr "\0" " " < "$p/cmdline" 2> /dev/null | grep -q "^node --import tsx apps/api/src/scanner/server.ts"; then kill -9 "${p#/proc/}"; fi; done' || true
wait "$client_pid" || true
if ! grep -qxF "refused SCANNER_FAILED" "$client_log"; then
  echo "::error::Scanner crash: expected the client to fail with SCANNER_FAILED; got: $(tail -n 1 "$client_log")" >&2
  exit 1
fi
for _ in $(seq 1 60); do
  state="$(docker inspect --format '{{.State.StartedAt}} {{.State.Health.Status}}' "$scanner_container")"
  if [ "${state% *}" != "$started_before" ] && [ "${state##* }" = healthy ]; then break; fi
  sleep 0.5
done
if [ "${state% *}" = "$started_before" ] || [ "${state##* }" != healthy ]; then
  echo "::error::Scanner crash: the scanner did not restart and become healthy within 30 s (${state##* })." >&2
  exit 1
fi
echo "Scanner crash: the client failed with SCANNER_FAILED; the scanner restarted and is healthy."

# --- The production image: a real git archive -------------------------------
production_scanner=devmirror-ci-prodworker-scanner
docker run --detach --rm --name "$production_scanner" --init --network none --read-only --user 1000:1000 \
  --cap-drop ALL --security-opt no-new-privileges:true --memory 768m --pids-limit 128 \
  --tmpfs /tmp:size=64m,nosuid,nodev --tmpfs /run/devmirror-scanner:size=64k,uid=1000,gid=1000,mode=0700 \
  devmirror-api:ci node apps/api/dist/scanner/server.js > /dev/null
trap 'docker rm --force "$production_scanner" > /dev/null 2>&1 || true; rm -f -- "$client_log"' EXIT
head_sha="$(git rev-parse HEAD)"
production_result="$(git archive --format=tar.gz --prefix=repo/ "$head_sha" | docker exec -i "$production_scanner" node --input-type=module -e '
  const { scanWithScanner } = await import("/workspace/apps/api/dist/scanner/client.js");
  const { SCAN_LIMITS } = await import("/workspace/apps/api/dist/scanner/limits.js");
  const { files, summary } = await scanWithScanner({ source: process.stdin, commitSha: process.argv[1], limits: { ...SCAN_LIMITS }, timeoutMs: 60_000 });
  const symbols = files.find((f) => f.path === "apps/api/src/scanner/parsing.ts")?.symbols ?? [];
  const found = symbols.some((s) => s.name === "createFileParser" && s.kind === "function" && s.exported);
  console.log(files.some((f) => f.path === "compose.yaml") && files.length > 100 && found ? "ok" : "bad", summary.commitVerified);
' "$head_sha")"
if [ "$production_result" != "ok true" ]; then
  echo "::error::Production scanner: expected this commit's git archive to be scanned and verified; got: ${production_result:-no answer}." >&2
  exit 1
fi

# --- TypeScript is loaded by the parser process only ------------------------
# With the package hidden, the API and the worker still load every module they
# have and stop only at their missing configuration; the parser cannot start.
without_typescript() {
  docker run --rm --network none --tmpfs /workspace/node_modules/typescript devmirror-api:ci \
    node "apps/api/dist/$1" 2>&1 < /dev/null || true
}
expect_without_typescript() {
  local program="$1" expected="$2" output
  output="$(without_typescript "$program")"
  if ! grep -qF -- "$expected" <<< "$output" || { [ "$program" != scanner/parser.js ] && grep -qi "typescript" <<< "$output"; }; then
    echo "::error::TypeScript isolation: ${program} without the typescript package: expected '${expected}'; got: $(head -c 300 <<< "$output")" >&2
    exit 1
  fi
}
expect_without_typescript server.js "DATABASE_URL"
expect_without_typescript worker.js "DevMirror worker could not start"
expect_without_typescript scanner/parser.js "ERR_MODULE_NOT_FOUND"
echo "TypeScript isolation: api and worker load without the typescript package; the parser process does not."
docker rm --force "$production_scanner" > /dev/null
rm -f -- "$client_log"
trap - EXIT
echo "Production scanner: this commit's git archive was scanned, its commit ID verified and its symbols found."

# --- api and frontend cannot write to the checkout --------------------------
expect_read_only() {
  local service="$1" result
  shift
  result="$("${compose[@]}" exec -T "$service" node -e '
    const fs = require("node:fs");
    for (const folder of process.argv.slice(1)) {
      const file = folder + "/.devmirror-ci-write";
      try { fs.writeFileSync(file, "x"); fs.rmSync(file); console.log(folder, "WRITTEN"); } catch (e) { console.log(folder, e.code); }
    }
    try { fs.writeFileSync("/tmp/.devmirror-ci-write", "x"); console.log("control WRITTEN"); } catch (e) { console.log("control", e.code); }
  ' "$@")"
  if [ "$result" != "$(for folder in "$@"; do echo "$folder EROFS"; done; echo "control WRITTEN")" ]; then
    echo "::error::Read-only source: ${service}: unexpected write results: $(tr '\n' ',' <<< "$result")" >&2
    return 1
  fi
  # No other host folder is mounted at all: not the checkout, not .git.
  result="$(docker inspect --format '{{range .Mounts}}{{if eq .Type "bind"}}{{.Destination}} {{.RW}}{{"\n"}}{{end}}{{end}}' "$("${compose[@]}" ps --quiet "$service")" | grep -v '^/run/secrets/' | grep . | sort)"
  if [ "$result" != "$(for folder in "$@"; do echo "$folder false"; done | sort)" ]; then
    echo "::error::Read-only source: ${service}: unexpected bind mounts: $(tr '\n' ',' <<< "$result")" >&2
    return 1
  fi
  echo "Read-only source: ${service} mounts only $* and cannot write there."
}
expect_read_only api /workspace/apps /workspace/packages
expect_read_only frontend /workspace/apps/web/src /workspace/packages

# --- Edits on the host still reload -----------------------------------------
# Two files of the checkout get one extra line and are restored on every exit.
marker="devmirror-reload-$(openssl rand -hex 6)"
backup_dir="$(mktemp -d "$RUNNER_TEMP/devmirror-reload.XXXXXX")"
cp -p apps/api/src/server.ts "$backup_dir/server.ts"
cp -p apps/web/src/navigation.ts "$backup_dir/navigation.ts"
restore_sources() {
  # Written in place, as an editor would: the inode stays the same.
  cat "$backup_dir/server.ts" > apps/api/src/server.ts
  cat "$backup_dir/navigation.ts" > apps/web/src/navigation.ts
  rm -rf -- "$backup_dir"
}
trap restore_sources EXIT
served() { curl --silent http://127.0.0.1:5173/src/navigation.ts || true; }
wait_for_ready
if grep -qF "$marker" <<< "$(served)"; then exit 1; fi
printf '\nconsole.info("%s");\n' "$marker" >> apps/api/src/server.ts
printf '\nexport const reloadMarker = "%s";\n' "$marker" >> apps/web/src/navigation.ts
api_reloaded=no
web_reloaded=no
for _ in $(seq 1 60); do
  if [ "$api_reloaded" = no ] && grep -qF "$marker" <<< "$("${compose[@]}" logs --no-color --tail 50 api)"; then api_reloaded=yes; fi
  if [ "$web_reloaded" = no ] && grep -qF "$marker" <<< "$(served)"; then web_reloaded=yes; fi
  if [ "$api_reloaded$web_reloaded" = yesyes ]; then break; fi
  sleep 0.5
done
restore_sources
trap - EXIT
if [ "$api_reloaded$web_reloaded" != yesyes ]; then
  echo "::error::Reload: an edit on the host did not reload within 30 s (api ${api_reloaded}, frontend ${web_reloaded})." >&2
  exit 1
fi
git diff --quiet -- apps/api/src/server.ts apps/web/src/navigation.ts
wait_for_ready
echo "Reload: an edit on the host reached the running API and the frontend; both files are restored."
