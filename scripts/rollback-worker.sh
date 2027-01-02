#!/usr/bin/env bash
# Cloudflare の Worker を、1つ前に公開していた版へ戻す（作り直しも検査もしないので数十秒で終わる）。
# 使い方: bash scripts/rollback-worker.sh <Worker の名前>
# 戻したあとに本当にその版になったかを読み直し、違えば失敗にする。
set -euo pipefail
worker="$1"
wrangler() { npx --yes wrangler@4.177.0 "$@"; }

versions() { # 公開した版を、新しい順に1行ずつ（続けて同じ版は1つにまとめる）
  wrangler deployments list --name "$worker" --json | python3 -c '
import json, sys
text = sys.stdin.read()
rows = sorted(json.loads(text[text.index("["):]), key=lambda row: row["created_on"], reverse=True)
last = None
for row in rows:
    version = max(row["versions"], key=lambda item: item["percentage"])["version_id"]
    if version != last:
        print(version)
    last = version
'
}

list="$(versions)"
current="$(sed -n 1p <<<"$list")"
previous="$(sed -n 2p <<<"$list")"
if [ -z "$current" ] || [ -z "$previous" ]; then
  echo "戻せる前の版がありません（$worker）" >&2
  exit 1
fi
echo "いまの版: $current"
echo "戻す先  : $previous"
wrangler rollback "$previous" --name "$worker" --message "1つ前の版に戻す" --yes
list="$(versions)"
now="$(sed -n 1p <<<"$list")"
[ "$now" = "$previous" ] || { echo "戻っていません（いまの版: $now）" >&2; exit 1; }
echo "✅ $worker を前の版に戻しました"
