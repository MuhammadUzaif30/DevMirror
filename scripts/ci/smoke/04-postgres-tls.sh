#!/usr/bin/env bash
# CI smoke step 04: PostgreSQL TLS.
# Run by .github/workflows/ci.yml (one workflow step per script, in
# number order); moved verbatim from the former single smoke step.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
cleanup_postgres_tls() {
  local exit_code=$?
  trap - EXIT
  # The throwaway TLS server is not part of the Compose project:
  # remove it with its anonymous data volume, and its certificate files.
  docker rm --force --volumes devmirror-ci-postgres-tls > /dev/null 2>&1 || true
  if [[ -n "${tls_dir:-}" && "$tls_dir" == "$RUNNER_TEMP"/devmirror-postgres-tls.* ]]; then
    rm -rf -- "$tls_dir"
  fi
  exit "$exit_code"
}
trap cleanup_postgres_tls EXIT

# PostgreSQL TLS through the API's socket: a throwaway server on the
# project network, reachable as postgres-tls (the name in its
# certificate) and postgres-tls-wrong-name (not in it). The CA and
# server certificate are made for this run only; the private keys
# stay in $RUNNER_TEMP and only the public CA certificate is passed
# to the test. The server trusts connections without a password:
# it holds no data and is reachable only on this network.
tls_dir="$(mktemp -d "$RUNNER_TEMP/devmirror-postgres-tls.XXXXXX")"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=DevMirror CI test CA" \
  -keyout "$tls_dir/ca.key" -out "$tls_dir/ca.crt" 2> /dev/null
openssl req -newkey rsa:2048 -nodes -subj "/CN=postgres-tls" \
  -keyout "$tls_dir/server.key" -out "$tls_dir/server.csr" 2> /dev/null
printf 'subjectAltName=DNS:postgres-tls\n' > "$tls_dir/server.ext"
openssl x509 -req -in "$tls_dir/server.csr" -CA "$tls_dir/ca.crt" -CAkey "$tls_dir/ca.key" \
  -CAcreateserial -days 1 -extfile "$tls_dir/server.ext" -out "$tls_dir/server.crt" 2> /dev/null
# Readable by the container's root user, which copies the key for
# the postgres user (PostgreSQL requires a key only it can read).
chmod 644 "$tls_dir/server.crt" "$tls_dir/server.key"
project_network="$(docker inspect --format '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}}{{end}}' "$("${compose[@]}" ps --quiet api)")"
docker run --detach --name devmirror-ci-postgres-tls --network "$project_network" \
  --network-alias postgres-tls --network-alias postgres-tls-wrong-name \
  -e POSTGRES_HOST_AUTH_METHOD=trust \
  -v "$tls_dir/server.crt:/tls/server.crt:ro" -v "$tls_dir/server.key:/tls/server.key:ro" \
  --entrypoint sh postgres:18.7-bookworm -c 'cp /tls/server.crt /tls/server.key /tmp/ && chown postgres:postgres /tmp/server.crt /tmp/server.key && chmod 600 /tmp/server.key && exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/tmp/server.crt -c ssl_key_file=/tmp/server.key' > /dev/null
for _ in $(seq 1 60); do
  if docker exec devmirror-ci-postgres-tls pg_isready -U postgres -h 127.0.0.1 > /dev/null 2>&1; then break; fi
  sleep 0.5
done
test "$(docker exec devmirror-ci-postgres-tls psql -U postgres -h 127.0.0.1 -tA -c 'SHOW ssl')" = "on"
"${compose[@]}" exec -T \
  -e DEVMIRROR_RUN_POSTGRES_TLS_INTEGRATION=1 \
  -e DEVMIRROR_POSTGRES_TLS_HOST=postgres-tls \
  -e DEVMIRROR_POSTGRES_TLS_WRONG_HOST=postgres-tls-wrong-name \
  -e DEVMIRROR_POSTGRES_TLS_CA_BASE64="$(base64 -w 0 "$tls_dir/ca.crt")" \
  api npm test -- apps/api/tests/postgres-tls.integration.test.ts
docker rm --force --volumes devmirror-ci-postgres-tls > /dev/null
rm -rf -- "$tls_dir"
