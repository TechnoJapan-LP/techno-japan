#!/usr/bin/env bash

# 同時に古いロックを見つけても、別のプロセスが取り直した owner は消さない。
# サブシェルで元のディレクトリに入り、そこで PID を再確認してから削除する。
preflight_lock_remove_() (
  local pid=
  cd "$LOCK_DIR" 2>/dev/null || return 0
  if [ -f owner ]; then
    IFS= read -r pid 2>/dev/null < owner || true
    [ "$pid" = "$1" ] || return 0
    rm -f owner || return 1
  elif [ -n "$1" ]; then
    return 0
  fi
  # ほかの待機者がすでに回収した場合を除き、削除失敗時の再試行ループを防ぐ。
  if [ . -ef "$LOCK_DIR" ] && ! rmdir "$LOCK_DIR" 2>/dev/null &&
     [ . -ef "$LOCK_DIR" ] && [ ! -e owner ]; then
    echo "preflight のロックを削除できませんでした（${LOCK_DIR}）。" >&2
    return 1
  fi
)

preflight_lock_release() {
  [ -n "${LOCK_DIR:-}" ] || return 0
  preflight_lock_remove_ "$$"
}

preflight_lock_acquire() {
  local common pid worktree started modified elapsed
  local start=$SECONDS max_wait=3600 next_report=0 retry=0 remaining
  if [ -n "${PREFLIGHT_LOCK_DIR:-}" ]; then
    # 自己テストは実行中の preflight と別のロックを使う。
    LOCK_DIR="$PREFLIGHT_LOCK_DIR"
    [[ "$LOCK_DIR" = /* ]] || LOCK_DIR="$PWD/$LOCK_DIR"
  else
    common=$(git rev-parse --git-common-dir) || return 1
    common=$(CDPATH= cd -- "$common" && pwd -P) || return 1
    LOCK_DIR="$common/preflight.lock"
  fi

  while (( SECONDS - start < max_wait )); do
    if mkdir "$LOCK_DIR" 2>/dev/null; then
      # mkdir 直後に長時間停止し、ロックが回収されていても上書きしない。
      if (set -C; printf '%s\n' "$$" "$PWD" "$(date '+%Y-%m-%d %H:%M:%S')" > "$LOCK_DIR/owner"); then
        return 0
      fi
      rmdir "$LOCK_DIR" 2>/dev/null || true
      echo "preflight のロック情報を書き込めませんでした（${LOCK_DIR}）。" >&2
      return 1
    fi

    # mkdir の失敗と確認の間に解放された場合は一度だけ再試行する。
    if [ ! -d "$LOCK_DIR" ]; then
      if [ "$retry" = 1 ]; then
        echo "preflight のロックを作成できませんでした（${LOCK_DIR}）。" >&2
        return 1
      fi
      retry=1
      continue
    fi
    retry=0
    pid= worktree= started=
    {
      IFS= read -r pid
      IFS= read -r worktree
      IFS= read -r started
    } 2>/dev/null < "$LOCK_DIR/owner" || true

    if [ -n "$pid" ]; then
      if ! kill -0 "$pid" 2>/dev/null; then
        preflight_lock_remove_ "$pid" || return 1
        continue
      fi
    else
      # mkdir から owner の書き込みまでは猶予を置く。stat は macOS / Linux 両対応。
      modified=$(stat -c %Y "$LOCK_DIR" 2>/dev/null || stat -f %m "$LOCK_DIR" 2>/dev/null) || continue
      if (( $(date +%s) - modified > 30 )); then
        preflight_lock_remove_ "" || return 1
        continue
      fi
    fi

    elapsed=$((SECONDS - start))
    remaining=$((max_wait - elapsed))
    (( remaining > 0 )) || break
    if (( next_report == 0 )); then
      echo "ほかの preflight（${worktree:-作業場所不明}、開始 ${started:-時刻不明}）の終了を待っています…" >&2
      next_report=120
    elif (( elapsed >= next_report )); then
      echo "ほかの preflight の終了を待っています…（$((elapsed / 60))分経過）" >&2
      next_report=$((next_report + 120))
    fi
    sleep "$((remaining < 10 ? remaining : 10))"
  done
  echo "ほかの preflight を60分待ちましたが、ロックを取得できなかったため検査を中止します（${LOCK_DIR}）。" >&2
  return 1
}
