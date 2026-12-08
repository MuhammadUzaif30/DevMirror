#!/usr/bin/env bash
# CI smoke step 12: graceful stop 3 (PostgreSQL stopped, DNS lookup pending).
# Run by .github/workflows/ci.yml (one workflow step per script, in
# number order); moved verbatim from the former single smoke step.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
api_container="${DEVMIRROR_CI_API_CONTAINER:?}"
source "$(dirname "${BASH_SOURCE[0]}")/graceful-stop.sh"

# Graceful shutdown with PostgreSQL stopped while a PostgreSQL DNS
# lookup is pending. The old pg socket resolved the host with the system
# resolver (getaddrinfo); process.exit() waits for such a lookup, so the
# container exited seconds after "shutdown complete" wherever DNS is slow
# to fail. The API now resolves with cancellable DNS queries, which never
# delay exit.
# GitHub's DNS answers at once for the stopped container's name, so this
# phase deliberately creates controlled slow DNS inside the (temporary) API
# container: a local listener that never answers becomes its only name
# server. Both resolvers (glibc and Node's c-ares) read /etc/resolv.conf, so
# the old and new code paths see exactly the same DNS. This does NOT test
# Docker's DNS forwarding itself. The listener and the resolv.conf change
# live only in this API container, which the cleanup removes.
# Sequence: (a) confirm the API's Redis connection on the Redis server (no
# /ready call); (b) start the silent listener; (c) point resolv.conf at it
# and verify both resolvers use it; (1) prove the system resolver is slow
# for the stopped PostgreSQL; control: the pre-fix pool fails the 1 s exit
# limit and the current pool passes it, in this same DNS; (2) send /ready
# straight to the API; (3) wait for the API's log line saying that
# connection's DNS lookup started; (4) only then stop the API; (5) require
# that this lookup was cancelled after SIGTERM and before "shutdown
# complete". Step (4) is the third graceful stop, with the same checks as
# the others; its external 7 s bound on the exit is what fails if a
# pending lookup holds the process after "shutdown complete" (the old
# code: about 10 s from the lookup's start, given timeout:5 attempts:2).
# Redis is started again so only PostgreSQL is missing.
"${compose[@]}" start redis
"${compose[@]}" stop postgres
docker start "$api_container"
test "$(docker inspect --format '{{.State.Running}}' "$("${compose[@]}" ps --all --quiet postgres)")" = "false"
for _ in $(seq 1 60); do
  if curl --silent --fail http://127.0.0.1:5173/api/v1/health > /dev/null; then break; fi
  sleep 0.5
done
curl --fail --silent --show-error http://127.0.0.1:5173/api/v1/health

# (a) The API's Redis connection, seen from the Redis server (by the API
# container's address). /ready is not used here: it would also start a
# PostgreSQL lookup before the DNS is configured. (Docker's own health
# check still calls /ready; step (3) only uses a connection opened after
# this script's own request.)
api_ip="$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$api_container")"
[[ "$api_ip" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]
redis_client=""
for _ in $(seq 1 50); do
  redis_client="$(redis_cli client list | grep -F " addr=${api_ip}:" | head -n 1 || true)"
  if [ -n "$redis_client" ]; then break; fi
  sleep 0.2
done
test -n "$redis_client"
# Every Redis connection from the API container authenticates as
# the least-privilege api user, never as default. A connection is
# the API's when its client address (" addr=", not "laddr=") is the
# API container's IP address; the trailing ":" stops 10.0.0.1 from
# matching 10.0.0.10. At least one such connection must exist.
api_connections="$(redis_cli client list | grep -F " addr=${api_ip}:" || true)"
api_connection_count="$(grep -c . <<< "$api_connections" || true)"
api_user_connection_count="$(grep -cF " user=api " <<< "$api_connections" || true)"
if [ "$api_connection_count" -lt 1 ] || [ "$api_user_connection_count" != "$api_connection_count" ]; then
  echo "::error::Redis: expected at least one connection from the API container, all as user=api; found ${api_connection_count}, of which ${api_user_connection_count} as api." >&2
  exit 1
fi
echo "Redis: ${api_connection_count} connection(s) from the API container, all as user=api."
redis_client_id="$(sed -E 's/^id=([0-9]+) .*/\1/' <<< "$redis_client")"
[[ "$redis_client_id" =~ ^[0-9]+$ ]]

# (b) A UDP listener on 127.0.0.2:53 that receives queries and never
# answers. It runs as the container's node user (the container allows
# unprivileged binds to low ports) and writes its PID once bound; the
# step fails unless it is running and bound.
"${compose[@]}" exec -T api rm -f /tmp/devmirror-silent-dns.pid
"${compose[@]}" exec -d api node -e "const s=require('node:dgram').createSocket('udp4');s.on('message',()=>{});s.bind(53,'127.0.0.2',()=>require('node:fs').writeFileSync('/tmp/devmirror-silent-dns.pid',String(process.pid)));"
for _ in $(seq 1 50); do
  if "${compose[@]}" exec -T api test -s /tmp/devmirror-silent-dns.pid; then break; fi
  sleep 0.1
done
"${compose[@]}" exec -T api test -s /tmp/devmirror-silent-dns.pid
"${compose[@]}" exec -T api sh -c 'kill -0 "$(cat /tmp/devmirror-silent-dns.pid)"'
"${compose[@]}" exec -T api grep -q " 0200007F:0035 " /proc/net/udp

# (c) Make the listener this container's only name server. Root is needed
# only for this write; the file is rewritten in place because Docker
# mounts it into the container. Then verify the exact contents, and that
# Node's c-ares resolver picks up the same server (glibc is verified by
# the precondition below).
"${compose[@]}" exec -T -u root api sh -c 'printf "nameserver 127.0.0.2\noptions timeout:5 attempts:2\n" > /etc/resolv.conf'
test "$("${compose[@]}" exec -T api cat /etc/resolv.conf)" = "$(printf 'nameserver 127.0.0.2\noptions timeout:5 attempts:2')"
test "$("${compose[@]}" exec -T api node -e "console.log(JSON.stringify(new (require('node:dns').Resolver)().getServers()))")" = '["127.0.0.2"]'

# (1) The system resolver must still be waiting for "postgres" after 4 s
# (timeout exits 124). The old code's lookup started with the readiness
# request and "shutdown complete" follows about 2 s later (pg's connection
# timeout), so its exit would come at least about 2 s after that line.
getent_status=0
"${compose[@]}" exec -T api timeout 4 getent ahosts postgres > /dev/null 2>&1 || getent_status=$?
if [ "$getent_status" != "124" ]; then
  echo "Precondition failed: the system resolver answered for the stopped PostgreSQL within 4 s (exit ${getent_status}), so this check could not tell the fix from the old behavior." >&2
  exit 1
fi

# Control, in this same container and DNS: two short-lived Node processes.
# "old" is the pre-fix pool (db/pool.ts before CancellableDnsSocket:
# new Pool(loadDatabaseConfig()), pg's default socket and the system
# resolver); "new" is the current createDatabasePool(). Each queries the
# stopped PostgreSQL, ends its pool after pg's 2 s connection timeout, and
# calls process.exit(0). The parent prints how long the process took to
# end after that call, and how many system DNS lookups were still pending
# at that moment. The old pool must fail the 1 s limit, the new one pass.
control_script="$(cat <<'CONTROL'
import { spawn } from "node:child_process";
const pools = {
  old: 'const pg = (await import("pg")).default; const { loadDatabaseConfig } = await import("/workspace/apps/api/src/config/database.ts"); const pool = new pg.Pool(loadDatabaseConfig());',
  new: 'const { createDatabasePool } = await import("/workspace/apps/api/src/db/pool.ts"); const pool = createDatabasePool();',
};
const variant = process.env.DEVMIRROR_CONTROL_VARIANT ?? "";
if (!Object.hasOwn(pools, variant)) throw new Error("Unknown control variant.");
const childScript = pools[variant] + `
pool.on("error", () => {});
await pool.query("SELECT 1").catch(() => {});
await pool.end();
const pending = process.getActiveResourcesInfo().filter((name) => name === "GetAddrInfoReqWrap").length;
process.stdout.write("exit-called " + pending + "\\n");
process.exit(0);
`;
const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", childScript], {
  cwd: "/workspace",
  stdio: ["ignore", "pipe", "inherit"],
});
let output = "";
let calledAt;
let pending;
child.stdout.on("data", (chunk) => {
  output += chunk;
  const match = /exit-called (\d+)/.exec(output);
  if (match && calledAt === undefined) {
    calledAt = performance.now();
    pending = Number(match[1]);
  }
});
child.on("exit", (code) => {
  if (code !== 0 || calledAt === undefined) {
    console.error("Control process failed (exit " + code + ").");
    process.exit(1);
  }
  console.log(Math.floor(performance.now() - calledAt) + " " + pending);
});
CONTROL
)"
for variant in old new; do
  control_result="$("${compose[@]}" exec -T -e DEVMIRROR_CONTROL_VARIANT="$variant" api node --input-type=module -e "$control_script")"
  [[ "$control_result" =~ ^[0-9]+\ [0-9]+$ ]]
  read -r control_exit_ms control_pending <<< "$control_result"
  echo "Control: ${variant} pool exited ${control_exit_ms} ms after process.exit(0), with ${control_pending} system DNS lookup(s) pending"
  if [ "$variant" = "old" ]; then
    test "$control_pending" -ge 1
    test "$control_exit_ms" -ge 1000
  else
    test "$control_pending" = "0"
    test "$control_exit_ms" -lt 1000
  fi
done
# The API's Redis connection from (a) survived the resolver change.
redis_cli client list | grep -qE "^id=${redis_client_id} "

# (2) Readiness request straight to the API: it opens a new PostgreSQL
# connection, whose DNS lookup waits for the stopped container's name.
# Steps (3) and (5) read only log lines after this boundary (the log's
# line count), so no earlier line can count.
dns_phase_boundary="$(api_log_lines | wc -l)"
curl --silent --output "$RUNNER_TEMP/devmirror-ready-pg-down.json" --write-out '%{http_code}' \
  http://127.0.0.1:4000/api/v1/ready > "$RUNNER_TEMP/devmirror-ready-pg-down.status" &
ready_request=$!

# (3) Wait (up to 10 s) for the lookup-start line of a connection opened
# after the boundary, and note that connection's number.
lookup_line=""
for _ in $(seq 1 100); do
  lookup_line="$(api_log_lines | tail -n "+$(( dns_phase_boundary + 1 ))" | grep -F "PostgreSQL DNS lookup started (connection " | head -n 1 || true)"
  if [ -n "$lookup_line" ]; then break; fi
  sleep 0.1
done
test -n "$lookup_line"
lookup_connection="$(sed -E 's/.*PostgreSQL DNS lookup started \(connection ([0-9]+)\)\..*/\1/' <<< "$lookup_line")"
[[ "$lookup_connection" =~ ^[0-9]+$ ]]

# (4) Stop only now, while that lookup is known to have started.
stop_api_gracefully 3
wait "$ready_request"
test "$(cat "$RUNNER_TEMP/devmirror-ready-pg-down.status")" = "503"
test "$(cat "$RUNNER_TEMP/devmirror-ready-pg-down.json")" = '{"status":"unavailable","service":"api","dependencies":{"postgres":"unavailable","redis":"ok"}}'

# (5) The log since the boundary: exactly one lookup start for that
# connection, one SIGTERM, one cancellation of that lookup and one
# "shutdown complete". A cancellation line is written only when the socket
# closed before its lookup finished, and each socket makes one lookup, so
# the lookup was pending from its start line until its cancellation line.
# Order, by line position in the API's single output stream:
# lookup start < SIGTERM < cancellation < shutdown complete.
dns_phase_log="$(api_log_lines | tail -n "+$(( dns_phase_boundary + 1 ))")"
# $1: grep's match options (-xF or -xE), $2: the pattern, $3: a label.
# Prints the line's position after the boundary.
single_line_number() {
  local matches
  matches="$(grep -n "$1" -e "$2" <<< "$dns_phase_log" || true)"
  if [ "$(grep -c . <<< "$matches")" != "1" ]; then
    echo "::error::PostgreSQL-stopped shutdown: expected exactly one log line matching: $3 (found $(grep -c . <<< "$matches"))." >&2
    return 1
  fi
  printf '%s\n' "${matches%%:*}"
}
start_at="$(single_line_number -xF "PostgreSQL DNS lookup started (connection ${lookup_connection})." "lookup started (connection ${lookup_connection})")"
sigterm_at="$(single_line_number -xF "DevMirror API received SIGTERM; shutting down." "received SIGTERM")"
cancel_at="$(single_line_number -xF "PostgreSQL DNS lookup cancelled (connection ${lookup_connection}): the connection closed before it finished." "lookup cancelled (connection ${lookup_connection})")"
complete_at="$(single_line_number -xE "DevMirror API shutdown complete in [0-9]+ ms" "shutdown complete in <N> ms")"
echo "PostgreSQL-stopped shutdown, log lines after the boundary: lookup started ${start_at}, SIGTERM ${sigterm_at}, lookup cancelled ${cancel_at}, shutdown complete ${complete_at}"
test "$start_at" -lt "$sigterm_at"
test "$sigterm_at" -lt "$cancel_at"
test "$cancel_at" -lt "$complete_at"
# All three graceful stops, and no other shutdown, completed.
test "$("${compose[@]}" logs --no-color api | grep -cE "DevMirror API shutdown complete in [0-9]+ ms$")" = "3"
