#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/lib/preflight-lock.sh

tmp=$(mktemp -d "${TMPDIR:-/tmp}/preflight-lock-test.XXXXXX")
export PREFLIGHT_LOCK_DIR="$tmp/preflight.lock"
trap 'rm -rf "$tmp"' EXIT

fail() {
  echo "preflight lock: $*" >&2
  exit 1
}

# ( ... ) & では $$ が親と同じになるため、別の bash で保持する。
bash -eu -c '
  source scripts/lib/preflight-lock.sh
  preflight_lock_acquire
  trap preflight_lock_release EXIT
  sleep 3
' &
holder=$!
for ((i=0; i<100; i++)); do
  [ -s "$PREFLIGHT_LOCK_DIR/owner" ] && break
  sleep 0.05
done
[ -s "$PREFLIGHT_LOCK_DIR/owner" ] || fail "先行プロセスがロックを取得できませんでした"
LOCK_DIR="$PREFLIGHT_LOCK_DIR" preflight_lock_release
[ -s "$PREFLIGHT_LOCK_DIR/owner" ] || fail "ほかのプロセスのロックを解放しました"
IFS= read -r pid < "$PREFLIGHT_LOCK_DIR/owner"
[ "$pid" = "$holder" ] || fail "先行プロセスの PID が記録されていません"

start=$SECONDS
preflight_lock_acquire
elapsed=$((SECONDS - start))
(( elapsed >= 2 )) || fail "先行プロセスを待たずに取得しました（${elapsed}秒）"
wait "$holder"
IFS= read -r pid < "$PREFLIGHT_LOCK_DIR/owner"
[ "$pid" = "$$" ] || fail "待機後にロックを取得できませんでした"
preflight_lock_release
[ ! -d "$PREFLIGHT_LOCK_DIR" ] || fail "解放後もロックが残っています"

# wait 済みの PID で、異常終了後に残ったロックを再現する。
mkdir "$PREFLIGHT_LOCK_DIR"
printf '%s\n' "$holder" "$PWD" "2000-01-01 00:00:00" > "$PREFLIGHT_LOCK_DIR/owner"
start=$SECONDS
preflight_lock_acquire
(( SECONDS - start < 2 )) || fail "終了済みのプロセスを待ってしまいました"
IFS= read -r pid < "$PREFLIGHT_LOCK_DIR/owner"
[ "$pid" = "$$" ] || fail "古いロックを取得し直せませんでした"
preflight_lock_release
[ ! -d "$PREFLIGHT_LOCK_DIR" ] || fail "再取得したロックが残っています"
echo "preflight lock: 待機（${elapsed}秒）・古いロックの回収・解放を確認しました"
