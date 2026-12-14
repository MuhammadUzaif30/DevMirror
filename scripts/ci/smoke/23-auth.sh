#!/usr/bin/env bash
# CI smoke step 23: sign-in sessions, cookies, CSRF and the owner-only gate
# (Phase 1c PR1, ADR 0002). No identity-provider calls. CI's owner values are
# dummies (owner@example.test, 12345678, set in the workflow); nothing here
# prints a session cookie value: sessions are created by the gated test,
# inside its own process, never on this script's command line.
# Run by .github/workflows/ci.yml (one workflow step per script, in number
# order).
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

wait_for_ready

# Through the frontend's proxy, as a browser reaches the API.
auth_url="http://127.0.0.1:5173/api/v1/auth"
web_origin="http://localhost:5173"
clear_cookie="set-cookie: __Host-dm_session=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Strict"
# A well-formed value of an unknown session (not a real session; all zero bits).
unknown_value="$(printf 'A%.0s' $(seq 1 43))"

# Runs curl and checks the status, the JSON body and the Set-Cookie headers
# ($4: "none" or "clear"). Prints only statuses and error codes.
expect_response() {
  local label="$1" expected_status="$2" expected_body="$3" expected_cookie="$4"
  shift 4
  local headers body status cookies
  headers="$(mktemp)"
  body="$(curl --silent --show-error --dump-header "$headers" "$@")"
  status="$(head -n 1 "$headers" | cut -d ' ' -f 2)"
  cookies="$(grep -i '^set-cookie:' "$headers" | tr -d '\r' || true)"
  rm -f "$headers"
  if [ "$status" != "$expected_status" ] || [ "$body" != "$expected_body" ]; then
    echo "::error::Auth smoke: ${label}: expected ${expected_status} ${expected_body}; got ${status} $(cut -c1-80 <<< "$body")" >&2
    return 1
  fi
  case "$expected_cookie" in
    none)
      if [ -n "$cookies" ]; then
        echo "::error::Auth smoke: ${label}: expected no Set-Cookie header; got $(wc -l <<< "$cookies") line(s)." >&2
        return 1
      fi
      ;;
    clear)
      if [ "$(tr '[:upper:]' '[:lower:]' <<< "${cookies%%:*}"):${cookies#*:}" != "$clear_cookie" ]; then
        echo "::error::Auth smoke: ${label}: expected exactly the clearing Set-Cookie header." >&2
        return 1
      fi
      ;;
  esac
  echo "Auth smoke: ${label}: ${status} as expected."
}

unauthenticated='{"error":{"code":"UNAUTHENTICATED"}}'
invalid_cookie='{"error":{"code":"INVALID_COOKIE"}}'
csrf_rejected='{"error":{"code":"CSRF_REJECTED"}}'

# --- Sessions and cookies ---
expect_response "me without a cookie" 401 "$unauthenticated" none "$auth_url/me"
expect_response "me with an unknown session" 401 "$unauthenticated" clear \
  --cookie "__Host-dm_session=${unknown_value}" "$auth_url/me"
expect_response "me with a badly encoded session value" 401 "$unauthenticated" clear \
  --cookie "__Host-dm_session=not-a-session-id" "$auth_url/me"
expect_response "me with the session cookie twice" 400 "$invalid_cookie" none \
  --header "Cookie: __Host-dm_session=${unknown_value}; __Host-dm_session=${unknown_value}" "$auth_url/me"
expect_response "me with a malformed Cookie header" 400 "$invalid_cookie" none \
  --header "Cookie: a=1;b=2" "$auth_url/me"
expect_response "me with a Cookie header over 4096 bytes" 400 "$invalid_cookie" none \
  --header "Cookie: pad=$(head -c 4100 /dev/zero | tr '\0' a)" "$auth_url/me"

# --- CSRF: checked before the session, so no session is needed ---
logout=(--request POST --header "Content-Type: application/json" --data '{}' "$auth_url/logout")
expect_response "logout without Origin" 403 "$csrf_rejected" none "${logout[@]}"
expect_response "logout from a foreign Origin" 403 "$csrf_rejected" none \
  --header "Origin: https://attacker.example.test" "${logout[@]}"
expect_response "logout with Sec-Fetch-Site cross-site" 403 "$csrf_rejected" none \
  --header "Origin: ${web_origin}" --header "Sec-Fetch-Site: cross-site" "${logout[@]}"
expect_response "revoke-all from a foreign Origin" 403 "$csrf_rejected" none \
  --request POST --header "Origin: https://attacker.example.test" \
  --header "Content-Type: application/json" --data '{}' "$auth_url/sessions/revoke-all"
expect_response "logout from the web origin without a session" 401 "$unauthenticated" none \
  --header "Origin: ${web_origin}" --header "Sec-Fetch-Site: same-origin" "${logout[@]}"

# --- Allowlist command (owner-only gate) ---
allowlist() {
  "${compose[@]}" exec -T "$@"
}
expect_exit() {
  local label="$1" expected="$2" actual
  shift 2
  set +e
  "$@" > /dev/null 2>&1
  actual=$?
  set -e
  if [ "$actual" != "$expected" ]; then
    echo "::error::Allowlist command: ${label}: expected exit ${expected}; got ${actual}." >&2
    return 1
  fi
  echo "Allowlist command: ${label}: exit ${actual} as expected."
}
expect_exit "refuses a non-owner email" 1 allowlist api npm run --silent allowlist -- add email someone-else@example.test
expect_exit "refuses a non-owner GitHub ID" 1 allowlist api npm run --silent allowlist -- add github-id 87654321
expect_exit "refuses everything when the owner settings are blank" 1 \
  allowlist -e DEVMIRROR_OWNER_EMAIL= -e DEVMIRROR_OWNER_GITHUB_ID= api npm run --silent allowlist -- add email owner@example.test
expect_exit "adds the owner email" 0 allowlist api npm run --silent allowlist -- add email owner@example.test
expect_exit "adds the owner GitHub ID" 0 allowlist api npm run --silent allowlist -- add github-id 12345678
allowlist_rows="$("${compose[@]}" exec -T postgres psql -U devmirror -d devmirror -v ON_ERROR_STOP=1 -tA -c "SELECT identifier_type || ' ' || identifier FROM access_allowlist ORDER BY 1;")"
if [ "$allowlist_rows" != $'email owner@example.test\ngithub_id 12345678' ]; then
  echo "::error::Allowlist command: expected exactly the two owner rows; got $(wc -l <<< "$allowlist_rows") row(s)." >&2
  exit 1
fi
expect_exit "removes the owner email" 0 allowlist api npm run --silent allowlist -- remove email owner@example.test
expect_exit "removes the owner GitHub ID" 0 allowlist api npm run --silent allowlist -- remove github-id 12345678
test "$("${compose[@]}" exec -T postgres psql -U devmirror -d devmirror -v ON_ERROR_STOP=1 -tA -c "SELECT count(*) FROM access_allowlist;")" = "0"

# --- Real PostgreSQL and the running API (sessions created by the service) ---
# The gated test must run, not skip: its live part drives the running API.
# NO_COLOR, plus removing any remaining ANSI colour codes, so the summary
# line can be matched as plain text.
test_output="$("${compose[@]}" exec -T -e NO_COLOR=1 -e DEVMIRROR_RUN_POSTGRES_INTEGRATION=1 -e DEVMIRROR_AUTH_LIVE_URL=http://127.0.0.1:4000 api npm test -- apps/api/tests/auth.integration.test.ts 2>&1)" || {
  echo "$test_output" | tail -n 40 >&2
  echo "::error::Auth smoke: the PostgreSQL auth integration test failed." >&2
  exit 1
}
test_output="$(sed -E 's/\x1b\[[0-9;]*m//g' <<< "$test_output")"
if grep -qi "skipped" <<< "$test_output" || ! grep -qE "Tests +[0-9]+ passed" <<< "$test_output"; then
  echo "$test_output" | tail -n 20 >&2
  echo "::error::Auth smoke: the auth integration test skipped tests or reported no passes." >&2
  exit 1
fi
grep -E "Tests +[0-9]+ passed" <<< "$test_output"

# --- Fail closed: a second API process in the api container, owner blank ---
fail_closed_result="$("${compose[@]}" exec -T -e DEVMIRROR_OWNER_EMAIL= -e DEVMIRROR_OWNER_GITHUB_ID= -e API_PORT=4100 api sh -c '
  node_modules/.bin/tsx apps/api/src/server.ts > /tmp/fail-closed.log 2>&1 &
  server=$!
  node --input-type=module -e "
    const base = \"http://127.0.0.1:4100/api/v1\";
    let up = false;
    for (let i = 0; i < 60 && !up; i += 1) {
      try { up = (await fetch(base + \"/health\")).ok; } catch { await new Promise((r) => setTimeout(r, 500)); }
    }
    if (!up) { console.log(\"not-started\"); process.exit(0); }
    const me = await fetch(base + \"/auth/me\");
    const logout = await fetch(base + \"/auth/logout\", { method: \"POST\", headers: { Origin: \"http://localhost:5173\", \"Content-Type\": \"application/json\" }, body: \"{}\" });
    const ready = await fetch(base + \"/ready\");
    console.log([me.status, JSON.stringify(await me.json()), logout.status, ready.status].join(\" \"));
  "
  kill "$server"
  wait "$server" 2> /dev/null || true
  grep -c "authentication not configured" /tmp/fail-closed.log
  rm -f /tmp/fail-closed.log
')"
expected_fail_closed=$'503 {"error":{"code":"AUTH_NOT_CONFIGURED"}} 503 200\n1'
if [ "$fail_closed_result" != "$expected_fail_closed" ]; then
  echo "::error::Auth smoke: fail closed: expected me 503, logout 503, ready 200 and one startup line; got: $(tr '\n' ' ' <<< "$fail_closed_result" | cut -c1-160)" >&2
  exit 1
fi
echo "Auth smoke: fail closed: with blank owner settings /auth/me and /auth/logout answer 503 AUTH_NOT_CONFIGURED; /ready stays 200."

# --- The real API logged the gate's state and never the owner values ---
api_log="$("${compose[@]}" logs --no-color api)"
if ! grep -qF "DevMirror API: authentication configured, owner-only gate active (owner email set, owner GitHub ID set)." <<< "$api_log"; then
  echo "::error::Auth smoke: the API did not log that the owner-only gate is active." >&2
  exit 1
fi
if grep -qF -e "owner@example.test" -e "12345678" <<< "$api_log"; then
  echo "::error::Auth smoke: an owner value appears in the API log." >&2
  exit 1
fi
echo "Auth smoke: the API logged the owner-only gate as active, without the owner values."
