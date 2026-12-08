#!/usr/bin/env bash
# CI smoke step 05: Redis access control.
# Run by .github/workflows/ci.yml (one workflow step per script, in
# number order); moved verbatim from the former single smoke step.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

# Redis: each user's login works (positive controls for the refusal
# checks below).
expect_redis_reply "PING as the ops user" PONG redis_cli ping
expect_redis_reply "PING as the api user" PONG redis_cli_as api redis_api_password ping

# Redis access control (owner-approved least privilege; README
# "Redis access-control users").
# (1) Structure: the ACL file on the redis tmpfs holds exactly these
# rules. Every 64-digit password hash is replaced by #<hash> inside
# the container, so no hash leaves it; the raw file is only searched
# for the plaintext passwords, never printed.
acl_file_check="$("${compose[@]}" exec -T redis sh -c 'stat -c "%a %U" /run/redis/users.acl')"
test "$acl_file_check" = "600 redis"
assert_no_secrets "the Redis ACL file" "$("${compose[@]}" exec -T redis cat /run/redis/users.acl)"
acl_structure="$("${compose[@]}" exec -T redis sh -c 'sed -E "s/#[0-9a-f]{64}( |$)/#<hash>\1/g" /run/redis/users.acl')"
expected_acl_structure="$(cat <<'ACL'
user default off resetpass resetkeys resetchannels -@all
user api on #<hash> resetkeys resetchannels -@all +ping +info +client|setinfo
user ops on #<hash> resetkeys resetchannels ~devmirror:ci:* -@all +ping +config|get +client|list +get +set +del
user worker on #<hash> resetkeys resetchannels ~devmirror:bull:* -@all +ping +info +client|setname +client|setinfo +evalsha +eval +bzpopmin +exists +zscore +xadd +hset +zrem +hget +zadd +del +set +lrem +llen +lrange +get +hmget +incr +zrange +srem +sadd +pttl +pexpire +hincrby +hdel +zrangebyscore +zcard +zrangebylex +scard +pexpireat +hmset +hgetall +zremrangebyscore +zcount +ltrim +lpush +lpos +xtrim +lindex +zrevrange +xrange +xlen +unlink +smembers +rpoplpush +rpop +hexists +zrevrangebyscore +type +time +sismember +rpush +hlen +zremrangebyrank +zpopmin +zlexcount +xread +xdel +rename +persist +lset +lpop +incrby
ACL
)"
expected_acl_structure="$(sed -E 's/^ +//' <<< "$expected_acl_structure")"
if [ "$acl_structure" != "$expected_acl_structure" ]; then
  echo "::error::The Redis ACL file does not match the approved rules (hashes masked):" >&2
  diff <(printf '%s\n' "$expected_acl_structure") <(printf '%s\n' "$acl_structure" | sed -E 's/[0-9a-f]{64}/<hash>/g') >&2 || true
  exit 1
fi
echo "Redis ACL file matches the approved rules (default off; api, ops and worker only, no +@all)."
# (2) Live checks against the running server: Redis itself must
# refuse each of these with the exact error prefix. Each refusal
# comes right after a positive control through the same path.
expect_redis_reply "PING as the api user" PONG \
  redis_cli_as api redis_api_password ping
expect_redis_refused "SET as the api user" '^NOPERM ' \
  redis_cli_as api redis_api_password set devmirror:ci:acl-probe denied
# ops may write its own devmirror:ci:* keys, but no other key.
expect_redis_reply "SET devmirror:ci:* as the ops user" OK \
  redis_cli set devmirror:ci:acl-probe allowed
expect_redis_reply "DEL devmirror:ci:* as the ops user" 1 \
  redis_cli del devmirror:ci:acl-probe
expect_redis_refused "a write to devmirror:bull:* as the ops user" '^NOPERM ' \
  redis_cli set devmirror:bull:acl-probe denied
expect_redis_reply "PING as the ops user" PONG \
  redis_cli ping
expect_redis_refused "ACL LIST as the ops user" '^NOPERM ' \
  redis_cli acl list
# worker (the BullMQ worker, not running yet): only devmirror:bull:*
# keys, and no KEYS, SCAN or ACL commands.
expect_redis_reply "PING as the worker user" PONG \
  redis_cli_as worker redis_worker_password ping
expect_redis_reply "SET devmirror:bull:* as the worker user" OK \
  redis_cli_as worker redis_worker_password set devmirror:bull:acl-probe allowed
expect_redis_reply "DEL devmirror:bull:* as the worker user" 1 \
  redis_cli_as worker redis_worker_password del devmirror:bull:acl-probe
expect_redis_refused "a write to devmirror:ci:* as the worker user" '^NOPERM ' \
  redis_cli_as worker redis_worker_password set devmirror:ci:acl-probe denied
expect_redis_reply "PING as the worker user" PONG \
  redis_cli_as worker redis_worker_password ping
expect_redis_refused "KEYS as the worker user" '^NOPERM ' \
  redis_cli_as worker redis_worker_password keys '*'
expect_redis_reply "PING as the worker user" PONG \
  redis_cli_as worker redis_worker_password ping
expect_redis_refused "SCAN as the worker user" '^NOPERM ' \
  redis_cli_as worker redis_worker_password scan 0
expect_redis_reply "PING as the worker user" PONG \
  redis_cli_as worker redis_worker_password ping
expect_redis_refused "ACL LIST as the worker user" '^NOPERM ' \
  redis_cli_as worker redis_worker_password acl list
# The old setup authenticated as default with a password only. That
# user is now off, so even a currently valid password is refused.
# Control: the same command and file, with the api user named.
expect_redis_reply "the api password with the user named" PONG \
  "${compose[@]}" exec -T redis sh -c 'exec redis-cli --user api --askpass ping < /run/secrets/redis_api_password'
expect_redis_refused "the default user (password-only AUTH)" '^AUTH failed: WRONGPASS ' \
  "${compose[@]}" exec -T redis sh -c 'exec redis-cli --askpass ping < /run/secrets/redis_api_password'
# Control: the same helper, with the ops user named.
expect_redis_reply "the ops password with the ops user" PONG \
  redis_cli_as ops redis_ops_password ping
expect_redis_refused "the default user (named)" '^AUTH failed: WRONGPASS ' \
  redis_cli_as default redis_ops_password ping
# Control: a password sent from the runner on standard input, as the
# wrong-password check below does.
expect_redis_reply "the ops password sent on standard input" PONG \
  "${compose[@]}" exec -T redis redis-cli --user ops --askpass ping < "$DEVMIRROR_REDIS_OPS_PASSWORD_FILE"
expect_redis_refused "a wrong password" '^AUTH failed: WRONGPASS ' \
  redis_cli_wrong_password
# Control: Redis answers through this exec path (ops PING above);
# without credentials, it must refuse.
expect_redis_reply "PING as the ops user" PONG \
  redis_cli ping
expect_redis_refused "a connection without credentials" '^NOAUTH ' \
  "${compose[@]}" exec -T redis redis-cli ping
