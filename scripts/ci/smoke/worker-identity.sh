# Worker Redis identity check (proof I1/I2), sourced by the CI smoke step 14
# and by tests/ci/worker-identity.test.sh, which feeds it wrong connection
# lists to prove that it can fail.
#
# Measured on the Compose worker (Slice C spike, 2026-12-08; BullMQ 6.7.13),
# three samples, all identical: five connections, all user=worker. Two are
# the blocking connections that wait for jobs, named by BullMQ after the
# queue (base64 of "analysis" and "cleanup"); three are unnamed: the two
# BullMQ main connections and the heartbeat's health connection.
worker_identity_expected_count=5
worker_identity_expected_names="devmirror:bull:YW5hbHlzaXM= devmirror:bull:Y2xlYW51cA=="
worker_identity_expected_unnamed=3

# Prints the command that shows what the check counts, for the red message.
worker_identity_remeasure_hint() {
  local ip="$1"
  printf '%s' "If a BullMQ or worker change altered this on purpose, re-measure with: node scripts/dev-compose.mjs --project-name devmirror-ci exec -T redis sh -c 'redis-cli --user ops --askpass client list < /run/secrets/redis_ops_password' | grep -F ' addr=${ip}:' (three samples, worker healthy, nothing else running in it), then update scripts/ci/smoke/worker-identity.sh."
}

# $1: CLIENT LIST output (as the ops user), $2: the worker container's IPv4
# address. Requires exactly worker_identity_expected_count connections from
# that address, all user=worker, with exactly the expected names, and no
# user=worker connection from any other address. Equality with a fixed
# count, so zero connections can never pass.
worker_identity_failures() {
  local client_list="$1" ip="$2"
  if ! [[ "$ip" =~ ^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$ ]]; then
    echo "::error::Worker identity: \"${ip}\" is not an IPv4 address."
    return 1
  fi
  awk -v ip="$ip" -v expected_count="$worker_identity_expected_count" \
    -v expected_names="$worker_identity_expected_names" -v expected_unnamed="$worker_identity_expected_unnamed" \
    -v hint="$(worker_identity_remeasure_hint "$ip")" '
    function field(name,   i, prefix) {
      prefix = name "="
      for (i = 1; i <= NF; i++) if (index($i, prefix) == 1) return substr($i, length(prefix) + 1)
      return "<none>"
    }
    NF == 0 { next }
    {
      addr = field("addr"); user = field("user"); name = field("name")
      # The address is compared as text up to the port, never as a regex:
      # 172.18.0.5 does not match 172.18.0.50.
      if (index(addr, ip ":") == 1 && length(addr) > length(ip) + 1) {
        count++
        if (user == "worker") workers++; else others = others (others == "" ? "" : ",") user
        if (name == "") unnamed++; else { names[name]++; named = named (named == "" ? "" : ",") name }
      } else if (user == "worker") {
        elsewhere++; elsewhere_addrs = elsewhere_addrs (elsewhere_addrs == "" ? "" : ",") addr
      }
    }
    END {
      failures = 0
      n = split(expected_names, wanted, " ")
      names_ok = (unnamed + 0 == expected_unnamed)
      for (i = 1; i <= n; i++) if (names[wanted[i]] != 1) names_ok = 0
      if (count + 0 != expected_count || workers + 0 != expected_count || !names_ok) {
        printf "::error::Worker identity: expected %d connections from %s, all user=worker (named %s once each, %d unnamed); found %d (user=worker: %d; other users: %s; named: %s; unnamed: %d). %s\n", \
          expected_count, ip, expected_names, expected_unnamed, count, workers, (others == "" ? "none" : others), (named == "" ? "none" : named), unnamed, hint
        failures++
      }
      if (elsewhere > 0) {
        printf "::error::Worker identity: %d user=worker connection(s) from addresses other than the worker container (%s): %s.\n", elsewhere, ip, elsewhere_addrs
        failures++
      }
      exit failures > 0 ? 1 : 0
    }
  ' <<< "$client_list"
}
