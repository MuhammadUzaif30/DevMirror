#!/usr/bin/env bash
# CI smoke step 23: sign-in sessions, cookies, CSRF and the owner-only gate
# (Phase 1c PR1, ADR 0002), and the sign-in provider routes with dummy client
# IDs and generated dummy secrets (PR2). No identity-provider calls: a
# separate API process proves the start routes and refused callbacks, and
# that it logged no provider call. CI's owner values are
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

# --- The analysis routes are behind the same guards ---
api_url="${auth_url%/auth}"
run_id="00000000-0000-4000-8000-000000000001"
for path in analysis "analysis/${run_id}" "analysis/${run_id}/files" \
  "analysis/${run_id}/symbols?file=${run_id}"; do
  expect_response "GET /${path} without a session" 401 "$unauthenticated" none "$api_url/$path"
done
for request in "POST repositories" "DELETE repositories/${run_id}" "POST analysis/${run_id}/cancel"; do
  change=(--request "${request%% *}" --header "Content-Type: application/json" --data '{}' "$api_url/${request#* }")
  expect_response "${request} without Origin" 403 '{"error":{"code":"CSRF_REJECTED"}}' none "${change[@]}"
  expect_response "${request} without a session" 401 "$unauthenticated" none \
    --header "Origin: ${web_origin}" "${change[@]}"
done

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
  "${compose[@]}" run --rm --no-deps -T "$@"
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
expect_exit "refuses a non-owner email" 1 allowlist migrate npm run --silent allowlist -- add email someone-else@example.test
expect_exit "refuses a non-owner GitHub ID" 1 allowlist migrate npm run --silent allowlist -- add github-id 87654321
expect_exit "refuses everything when the owner settings are blank" 1 \
  allowlist -e DEVMIRROR_OWNER_EMAIL= -e DEVMIRROR_OWNER_GITHUB_ID= migrate npm run --silent allowlist -- add email owner@example.test
# Exit 1 alone could also be a Compose failure: the refusals must have come
# from the command itself, and nothing may have been added.
blank_owner_output="$(allowlist -e DEVMIRROR_OWNER_EMAIL= -e DEVMIRROR_OWNER_GITHUB_ID= migrate npm run --silent allowlist -- add email owner@example.test 2>&1 || true)"
grep -qF "Refused: the owner-only gate is not configured." <<< "$blank_owner_output"
test "$("${compose[@]}" exec -T postgres psql -U devmirror -d devmirror -v ON_ERROR_STOP=1 -tA -c "SELECT count(*) FROM access_allowlist;")" = "0"
expect_exit "adds the owner email" 0 allowlist migrate npm run --silent allowlist -- add email owner@example.test
expect_exit "adds the owner GitHub ID" 0 allowlist migrate npm run --silent allowlist -- add github-id 12345678
allowlist_rows="$("${compose[@]}" exec -T postgres psql -U devmirror -d devmirror -v ON_ERROR_STOP=1 -tA -c "SELECT identifier_type || ' ' || identifier FROM access_allowlist ORDER BY 1;")"
if [ "$allowlist_rows" != $'email owner@example.test\ngithub_id 12345678' ]; then
  echo "::error::Allowlist command: expected exactly the two owner rows; got $(wc -l <<< "$allowlist_rows") row(s)." >&2
  exit 1
fi
expect_exit "removes the owner email" 0 allowlist migrate npm run --silent allowlist -- remove email owner@example.test
expect_exit "removes the owner GitHub ID" 0 allowlist migrate npm run --silent allowlist -- remove github-id 12345678
test "$("${compose[@]}" exec -T postgres psql -U devmirror -d devmirror -v ON_ERROR_STOP=1 -tA -c "SELECT count(*) FROM access_allowlist;")" = "0"

# --- Real PostgreSQL and the running API (sessions created by the service) ---
# The gated test must run, not skip: its live part drives the running API.
# NO_COLOR, plus removing any remaining ANSI colour codes, so the summary
# line can be matched as plain text. It runs in the db-roles container: the
# code under test logs in as devmirror_api, and the superuser is only the admin
# path for test rows that devmirror_api may not write or delete.
test_output="$("${compose[@]}" run --rm --no-deps -T -e NO_COLOR=1 -e XDG_DATA_HOME=/tmp/vitest-data -e DEVMIRROR_RUN_POSTGRES_INTEGRATION=1 -e DEVMIRROR_AUTH_LIVE_URL=http://api:4000 db-roles node_modules/.bin/vitest run --configLoader runner apps/api/tests/auth.integration.test.ts apps/api/tests/auth-providers.integration.test.ts 2>&1)" || {
  echo "$test_output" | tail -n 40 >&2
  echo "::error::Auth smoke: the PostgreSQL auth integration tests failed." >&2
  exit 1
}
test_output="$(sed -E 's/\x1b\[[0-9;]*m//g' <<< "$test_output")"
if grep -qi "skipped" <<< "$test_output" || ! grep -qE "Tests +[0-9]+ passed" <<< "$test_output"; then
  echo "$test_output" | tail -n 20 >&2
  echo "::error::Auth smoke: the auth integration test skipped tests or reported no passes." >&2
  exit 1
fi
grep -E "Tests +[0-9]+ passed" <<< "$test_output"
passed_tests="$(sed -nE 's/^ *Tests +([0-9]+) passed.*/\1/p' <<< "$test_output")"
if [ "${passed_tests:-0}" -lt 28 ]; then
  echo "::error::Auth smoke: expected at least 28 auth integration tests; got ${passed_tests:-0}." >&2
  exit 1
fi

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

# --- Sign-in providers (PR2): dummy client IDs, generated dummy secrets ---
# The Compose wrapper: with the provider settings exported, it adds the two
# overlays (secret mounted into api only) and refuses a secret file that is
# not mode 600. `config` only renders; nothing starts, nothing is printed.
oauth_dir="$(mktemp -d "${RUNNER_TEMP:-/tmp}/devmirror-oauth-dummy.XXXXXX")"
trap 'rm -rf -- "$oauth_dir"' EXIT
(umask 077; openssl rand -hex 32 > "$oauth_dir/google_oauth_client_secret"; openssl rand -hex 32 > "$oauth_dir/github_app_client_secret")
dummy_google_id="000000000000-cidummyclientid.apps.googleusercontent.com"
dummy_github_id="Iv23ciDummyClientId0000"
provider_env=(
  "GOOGLE_OAUTH_CLIENT_ID=${dummy_google_id}"
  "DEVMIRROR_GOOGLE_OAUTH_CLIENT_SECRET_FILE=${oauth_dir}/google_oauth_client_secret"
  "GITHUB_APP_CLIENT_ID=${dummy_github_id}"
  "DEVMIRROR_GITHUB_APP_CLIENT_SECRET_FILE=${oauth_dir}/github_app_client_secret"
)
rendered="$(env "${provider_env[@]}" "${compose[@]}" config 2> /dev/null)" || {
  echo "::error::Auth smoke: the Compose wrapper refused the dummy sign-in provider settings." >&2
  exit 1
}
for expected in "GOOGLE_OAUTH_CLIENT_SECRET_FILE: /run/secrets/google_oauth_client_secret" \
  "GITHUB_APP_CLIENT_SECRET_FILE: /run/secrets/github_app_client_secret"; do
  if ! grep -qF "$expected" <<< "$rendered"; then
    echo "::error::Auth smoke: the rendered Compose config lacks the sign-in secret wiring." >&2
    exit 1
  fi
done
if [ "$(grep -cE 'source: (google_oauth_client_secret|github_app_client_secret)$' <<< "$rendered")" != "2" ]; then
  echo "::error::Auth smoke: each sign-in secret must be mounted into exactly one service (api)." >&2
  exit 1
fi
unset rendered
chmod 644 "$oauth_dir/google_oauth_client_secret"
if env "${provider_env[@]}" "${compose[@]}" config > /dev/null 2>&1; then
  echo "::error::Auth smoke: the Compose wrapper accepted a sign-in secret file with mode 644." >&2
  exit 1
fi
rm -rf -- "$oauth_dir"
trap - EXIT
echo "Auth smoke: the Compose wrapper adds both sign-in overlays (api only) and refuses a secret file that is not mode 600."

# A third API process in the api container with both providers configured
# (dummy client IDs; dummy secrets generated there, mode 600, never printed).
# Start routes must redirect to the exact provider URL with the right
# parameters and cookie; bogus callbacks must be refused; /auth/me stays 401;
# and the API must log no provider call at all (every call logs one line).
provider_result="$("${compose[@]}" exec -T -e API_PORT=4101 \
  -e GOOGLE_OAUTH_CLIENT_ID="$dummy_google_id" -e GITHUB_APP_CLIENT_ID="$dummy_github_id" api sh -c '
  umask 077
  dir="$(mktemp -d /tmp/dm-oauth.XXXXXX)"
  node -e "process.stdout.write(require(\"crypto\").randomBytes(32).toString(\"hex\"))" > "$dir/google"
  node -e "process.stdout.write(require(\"crypto\").randomBytes(32).toString(\"hex\"))" > "$dir/github"
  GOOGLE_OAUTH_CLIENT_SECRET_FILE="$dir/google" GITHUB_APP_CLIENT_SECRET_FILE="$dir/github" \
    node_modules/.bin/tsx apps/api/src/server.ts > "$dir/api.log" 2>&1 &
  server=$!
  node --input-type=module -e "
    const base = \"http://127.0.0.1:4101/api/v1\";
    const origin = \"http://localhost:5173\";
    const results = [];
    const fail = (label) => { console.log(\"FAIL \" + label); process.exit(0); };
    let up = false;
    for (let i = 0; i < 60 && !up; i += 1) {
      try { up = (await fetch(base + \"/health\")).ok; } catch { await new Promise((r) => setTimeout(r, 500)); }
    }
    if (!up) fail(\"not-started\");
    const cookieForm = /^__Host-dm_oauth=([A-Za-z0-9_-]{43}); Max-Age=600; Path=\/; HttpOnly; Secure; SameSite=Lax$/;
    const clear = \"__Host-dm_oauth=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax\";
    const expected = {
      google: [\"https://accounts.google.com/o/oauth2/v2/auth\", { client_id: process.env.GOOGLE_OAUTH_CLIENT_ID, response_type: \"code\", scope: \"openid email\" }, [\"client_id\", \"redirect_uri\", \"response_type\", \"scope\", \"state\", \"nonce\", \"code_challenge\", \"code_challenge_method\"]],
      github: [\"https://github.com/login/oauth/authorize\", { client_id: process.env.GITHUB_APP_CLIENT_ID, allow_signup: \"false\" }, [\"client_id\", \"redirect_uri\", \"state\", \"code_challenge\", \"code_challenge_method\", \"allow_signup\"]],
    };
    for (const provider of [\"google\", \"github\"]) {
      const [url, fixed, keys] = expected[provider];
      const start = await fetch(base + \"/auth/\" + provider, { redirect: \"manual\" });
      if (start.status !== 302) fail(provider + \"-start-status\");
      const location = new URL(start.headers.get(\"location\"));
      if (location.origin + location.pathname !== url) fail(provider + \"-start-url\");
      if ([...location.searchParams.keys()].join() !== keys.join()) fail(provider + \"-start-parameters\");
      for (const [key, value] of Object.entries(fixed)) if (location.searchParams.get(key) !== value) fail(provider + \"-start-\" + key);
      if (location.searchParams.get(\"redirect_uri\") !== origin + \"/api/v1/auth/\" + provider + \"/callback\") fail(provider + \"-redirect-uri\");
      if (location.searchParams.get(\"code_challenge_method\") !== \"S256\") fail(provider + \"-pkce-method\");
      for (const key of [\"state\", \"code_challenge\"].concat(provider === \"google\" ? [\"nonce\"] : [])) {
        if (!/^[A-Za-z0-9_-]{43}$/.test(location.searchParams.get(key) ?? \"\")) fail(provider + \"-start-\" + key);
      }
      const cookies = start.headers.getSetCookie();
      if (cookies.length !== 1 || !cookieForm.test(cookies[0])) fail(provider + \"-start-cookie\");
      if (start.headers.get(\"cache-control\") !== \"no-store\") fail(provider + \"-start-cache\");
      const oauthCookie = cookies[0].split(\";\")[0];
      const callback = base + \"/auth/\" + provider + \"/callback\";
      const bogus = [
        [callback + \"?state=bogus&code=bogus\", {}],
        [callback + \"?state=\" + \"A\".repeat(43) + \"&code=bogus\", { Cookie: oauthCookie }],
        [callback + \"?state=\" + location.searchParams.get(\"state\") + \"&code=bogus\", { Cookie: oauthCookie }],
      ];
      for (const [index, [target, headers]] of bogus.entries()) {
        const response = await fetch(target, { redirect: \"manual\", headers });
        const ok = response.status === 302 && response.headers.get(\"location\") === origin + \"/sign-in?error=sign_in_failed\" && response.headers.getSetCookie().join() === clear;
        if (!ok) fail(provider + \"-bogus-callback-\" + index);
      }
      results.push(provider + \"-ok\");
    }
    const me = await fetch(base + \"/auth/me\");
    if (me.status !== 401) fail(\"me-status\");
    console.log(results.join(\" \") + \" me-401\");
  "
  kill "$server"
  wait "$server" 2> /dev/null || true
  grep -c "sign-in configured\." "$dir/api.log"
  grep -c "auth provider call" "$dir/api.log"
  grep -c -F -f "$dir/google" -f "$dir/github" "$dir/api.log"
  rm -rf "$dir"
')"
expected_provider_result=$'google-ok github-ok me-401\n2\n0\n0'
if [ "$provider_result" != "$expected_provider_result" ]; then
  echo "::error::Auth smoke: sign-in providers: expected both start routes correct, bogus callbacks refused, me 401, two configured lines, no provider call and no secret in the log; got: $(tr '\n' ' ' <<< "$provider_result" | cut -c1-160)" >&2
  exit 1
fi
echo "Auth smoke: sign-in providers: both start routes redirect to the exact provider URL (S256 PKCE, state, Google nonce, __Host-dm_oauth cookie), bogus callbacks go to /sign-in?error=sign_in_failed, /auth/me stays 401, and no provider call was made."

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
