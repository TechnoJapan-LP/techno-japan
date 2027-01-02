#!/usr/bin/env bash
# 全検査の分割が、1件も落とさず、失敗や欠けを見逃さないことを確かめる。
set -uo pipefail
cd "$(dirname "$0")/.."
work="$(mktemp -d "${TMPDIR:-/tmp}/preflight-shards.XXXXXX")"
trap 'rm -rf "$work"' EXIT
die() { echo "❌ $1" >&2; exit 1; }

cat > "$work/mini.sh" <<'MINI'
CHECK_TIMEOUT=10; pass=0; fail=0; skipped=0; failed_names=(); timeout_retry_names=()
source scripts/lib/preflight_runner.sh
shard_setup_ || exit 1
for n in 1 2 3 4; do run "検査$n" true; done
run "詳細ページを生成できる" true
run "検査5" "${BREAK:-true}"
exit 0
MINI

shards() { # 出力先 [壊すコマンド]
  mkdir -p "$1"
  for i in 1 2 3; do
    GITHUB_ACTIONS=true BREAK="${2:-true}" PREFLIGHT_SHARD="$i/3" PREFLIGHT_SHARD_REPORT="$1/shard-$i.tsv" \
      bash "$work/mini.sh" >/dev/null &
  done
  wait
}

shards "$work/ok"
python3 scripts/check_preflight_shards.py 3 "$work/ok" | grep -q "全6件 成功" || die "全台成功なのに通らない"
[ "$(grep -l "pass	詳細ページを生成できる" "$work"/ok/*.tsv | wc -l)" -eq 3 ] || die "生成は全台で流れるはず"

shards "$work/broken" false
python3 scripts/check_preflight_shards.py 3 "$work/broken" >/dev/null && die "1件の失敗を見逃した"

cp -r "$work/ok" "$work/missing"; rm "$work/missing/shard-2.tsv"
python3 scripts/check_preflight_shards.py 3 "$work/missing" >/dev/null && die "1台ぶんの欠けを見逃した"

cp -r "$work/ok" "$work/cut"; sed -i.bak '$d' "$work/cut/shard-3.tsv"
python3 scripts/check_preflight_shards.py 3 "$work/cut" >/dev/null && die "途中で止まった台を見逃した"

GITHUB_ACTIONS= PREFLIGHT_SHARD=1/3 PREFLIGHT_SHARD_REPORT="$work/x" bash "$work/mini.sh" >/dev/null 2>&1 && die "手元で分割が使えてしまう"
GITHUB_ACTIONS=true PREFLIGHT_SHARD=4/3 PREFLIGHT_SHARD_REPORT="$work/x" bash "$work/mini.sh" >/dev/null 2>&1 && die "範囲外の番号が通ってしまう"
echo "✅ 全検査の分割: 抜け・失敗・欠け・途中停止を検出し、手元では使えない"
