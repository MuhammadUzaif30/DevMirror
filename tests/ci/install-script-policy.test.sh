#!/usr/bin/env bash
# Negative control for the dependency install-script policy: proves that the
# guard (scripts/ci/check-install-script-policy.mjs) and npm itself fail when
# the policy is weakened or a dependency brings an unapproved install script.
#
# Usage: bash tests/ci/install-script-policy.test.sh
#   Needs node and npm 11.21.3 on PATH; no network and no node_modules.
#
# Cases (each must behave exactly as stated):
#   0. the guard passes on the repository as committed
#   1. the guard fails when .npmrc loses strict-allow-scripts=true
#   2. the guard fails when .npmrc sets dangerously-allow-all-scripts
#   3. the guard fails when allowScripts gains an unapproved entry
#   4. the guard fails when an approved deny is flipped to true
#   5. the guard fails when an approved entry is removed
#   6. the guard fails when a workspace package.json declares allowScripts
#   7. the guard fails when npm_config_strict_allow_scripts=false
#   8. the guard fails when npm_config_dangerously_allow_all_scripts=true
#   9. npm ci FAILS (ESTRICTALLOWSCRIPTS) for a project with the repository's
#      .npmrc and allowScripts and a scratch dependency whose postinstall
#      writes a marker file; the marker is never written
#  10. positive control: the same npm ci with --dangerously-allow-all-scripts
#      runs the scratch postinstall and writes the marker, so case 9 passes
#      because of the policy, not because the script cannot run
#  11. the guard fails, without checking npm's configuration, when
#      `npm --version` is not exactly 11.21.3 (a PATH shim reports 11.21.2)
#  12. the guard fails when the root package.json engines.npm changes
# The scratch package is generated here and installed from a local tarball
# (nothing from the registry). All files live in one temporary directory that
# is always removed.
set -euo pipefail

if [ "$#" -ne 0 ]; then
  echo "Usage: bash tests/ci/install-script-policy.test.sh" >&2
  exit 2
fi
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
guard="$repo_root/scripts/ci/check-install-script-policy.mjs"

work_dir="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/devmirror-install-script-policy.XXXXXX")"
cleanup() {
  rm -rf -- "$work_dir"
}
trap cleanup EXIT

failures=0
fail() {
  echo "FAIL: $*" >&2
  failures=$((failures + 1))
}

# A copy of the files the guard reads: .npmrc and every package.json.
make_copy() {
  local dest="$work_dir/$1"
  mkdir -p "$dest"
  cp "$repo_root/.npmrc" "$repo_root/package.json" "$dest/"
  for workspace in apps/web apps/api packages/shared; do
    mkdir -p "$dest/$workspace"
    cp "$repo_root/$workspace/package.json" "$dest/$workspace/package.json"
  done
  printf '%s\n' "$dest"
}

# Rewrites a JSON file with a JavaScript expression applied to `p`.
edit_json() {
  node -e '
    const fs = require("node:fs");
    const [file, expression] = process.argv.slice(1);
    const p = JSON.parse(fs.readFileSync(file, "utf8"));
    new Function("p", expression)(p);
    fs.writeFileSync(file, JSON.stringify(p, null, 2) + "\n");
  ' "$1" "$2"
}

# $1: case label, $2: expected message fragment, rest: command.
expect_guard_failure() {
  local label="$1" expected="$2" output status
  shift 2
  set +e
  output="$("$@" 2>&1)"
  status=$?
  set -e
  if [ "$status" -ne 1 ]; then
    fail "$label: guard exit code $status, expected 1"
  elif ! grep -qF -- "$expected" <<< "$output"; then
    fail "$label: guard output lacks \"$expected\": $output"
  else
    echo "ok: $label"
  fi
}

# Case 0.
if output="$(node "$guard" 2>&1)"; then
  echo "ok: 0 guard passes on the repository"
else
  fail "0 guard fails on the repository: $output"
fi

# Case 1.
copy="$(make_copy case1)"
sed -i '/^strict-allow-scripts=true$/d' "$copy/.npmrc"
expect_guard_failure "1 strict line removed" "exactly one strict-allow-scripts=true line" node "$guard" "$copy"

# Case 2.
copy="$(make_copy case2)"
printf 'dangerously-allow-all-scripts=true\n' >> "$copy/.npmrc"
expect_guard_failure "2 .npmrc bypass" ".npmrc must not set dangerously-allow-all-scripts" node "$guard" "$copy"

# Case 3.
copy="$(make_copy case3)"
edit_json "$copy/package.json" 'p.allowScripts["scratch-pkg@1.0.0"] = true;'
expect_guard_failure "3 unapproved entry" '"scratch-pkg@1.0.0": true is not approved' node "$guard" "$copy"

# Case 4.
copy="$(make_copy case4)"
edit_json "$copy/package.json" 'p.allowScripts.esbuild = true;'
expect_guard_failure "4 deny flipped" 'allowScripts entry "esbuild" must be false' node "$guard" "$copy"

# Case 5.
copy="$(make_copy case5)"
edit_json "$copy/package.json" 'delete p.allowScripts["msgpackr-extract"];'
expect_guard_failure "5 entry removed" 'allowScripts entry "msgpackr-extract" is missing' node "$guard" "$copy"

# Case 6.
copy="$(make_copy case6)"
edit_json "$copy/apps/api/package.json" 'p.allowScripts = { esbuild: true };'
expect_guard_failure "6 workspace allowScripts" "apps/api/package.json declares allowScripts" node "$guard" "$copy"

# Case 7.
expect_guard_failure "7 strict off via environment" "Effective npm config strict-allow-scripts is false" \
  env npm_config_strict_allow_scripts=false node "$guard"

# Case 8.
expect_guard_failure "8 bypass via environment" "Effective npm config dangerously-allow-all-scripts is true" \
  env npm_config_dangerously_allow_all_scripts=true node "$guard"

# Cases 9 and 10: a scratch dependency with a marker-writing postinstall.
scratch_src="$work_dir/scratch-src"
marker="$work_dir/SCRIPT_RAN"
mkdir -p "$scratch_src"
SCRATCH_DIR="$scratch_src" MARKER="$marker" node -e '
  const fs = require("node:fs");
  const dir = process.env.SCRATCH_DIR;
  fs.writeFileSync(dir + "/write-marker.js",
    `require("node:fs").writeFileSync(${JSON.stringify(process.env.MARKER)}, "ran");\n`);
  fs.writeFileSync(dir + "/package.json", JSON.stringify({
    name: "devmirror-scratch-install-script",
    version: "1.0.0",
    scripts: { postinstall: "node write-marker.js" },
  }, null, 2) + "\n");
'
tarball="$work_dir/$(cd "$scratch_src" && npm pack --silent --pack-destination "$work_dir")"

project="$work_dir/project"
mkdir -p "$project"
cp "$repo_root/.npmrc" "$project/.npmrc"
ROOT_PACKAGE="$repo_root/package.json" PROJECT_PACKAGE="$project/package.json" TARBALL="$tarball" node -e '
  const fs = require("node:fs");
  const root = JSON.parse(fs.readFileSync(process.env.ROOT_PACKAGE, "utf8"));
  fs.writeFileSync(process.env.PROJECT_PACKAGE, JSON.stringify({
    name: "devmirror-install-script-policy-test",
    version: "0.0.0",
    private: true,
    allowScripts: root.allowScripts,
    devDependencies: { "devmirror-scratch-install-script": "file:" + process.env.TARBALL },
  }, null, 2) + "\n");
'
# Write the lockfile without running any script (as a contributor would after
# `npm install --ignore-scripts`), then install from it as CI does.
(cd "$project" && npm install --ignore-scripts --no-audit --no-fund > "$work_dir/lock.log" 2>&1) ||
  { cat "$work_dir/lock.log" >&2; fail "9 could not write the scratch lockfile"; }
if [ -e "$marker" ]; then
  fail "9 the scratch postinstall ran while writing the lockfile"
fi
rm -rf "$project/node_modules"

set +e
ci_output="$(cd "$project" && npm ci --no-audit --no-fund 2>&1)"
ci_status=$?
set -e
if [ "$ci_status" -eq 0 ]; then
  fail "9 npm ci succeeded with an unapproved install script"
elif ! grep -qF "ESTRICTALLOWSCRIPTS" <<< "$ci_output" ||
  ! grep -qF "devmirror-scratch-install-script@1.0.0" <<< "$ci_output"; then
  fail "9 npm ci failed for another reason: $ci_output"
elif [ -e "$marker" ]; then
  fail "9 npm ci failed but the scratch postinstall ran"
elif [ -e "$project/node_modules/devmirror-scratch-install-script" ]; then
  fail "9 npm ci failed but installed the scratch package"
else
  echo "ok: 9 npm ci fails with ESTRICTALLOWSCRIPTS; the script did not run"
fi

# Case 10.
rm -rf "$project/node_modules"
if ! (cd "$project" && npm ci --no-audit --no-fund --dangerously-allow-all-scripts > "$work_dir/bypass.log" 2>&1); then
  cat "$work_dir/bypass.log" >&2
  fail "10 npm ci with --dangerously-allow-all-scripts failed"
elif [ "$(cat "$marker" 2> /dev/null)" != "ran" ]; then
  fail "10 the scratch postinstall did not write the marker even when allowed"
else
  echo "ok: 10 positive control: the scratch postinstall writes the marker when allowed"
fi

# Case 11: an `npm` earlier on PATH that reports another version and
# delegates everything else to the real npm.
real_npm="$(command -v npm)"
shim_dir="$work_dir/npm-shim"
mkdir -p "$shim_dir"
cat > "$shim_dir/npm" << SHIM
#!/bin/sh
if [ "\$1" = "--version" ]; then echo 11.21.2; exit 0; fi
exec "$real_npm" "\$@"
SHIM
chmod 755 "$shim_dir/npm"
expect_guard_failure "11 wrong npm version" \
  "npm --version is 11.21.2, expected exactly 11.21.3; the effective npm configuration was not checked." \
  env PATH="$shim_dir:$PATH" node "$guard"

# Case 12.
copy="$(make_copy case12)"
edit_json "$copy/package.json" 'p.engines.npm = "11.21.2";'
expect_guard_failure "12 engines.npm changed" 'engines.npm is "11.21.2", expected "11.21.3"' node "$guard" "$copy"

if [ "$failures" -ne 0 ]; then
  echo "install-script policy test: $failures failure(s)" >&2
  exit 1
fi
echo "install-script policy test: all cases passed"
