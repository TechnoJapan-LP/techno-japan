#!/usr/bin/env bash

# preflight の検査ランナー。preflight.sh と自己テストから source する。

kill_headless_children() {
  local root child command
  root="${1:-$$}"
  for child in $(pgrep -P "$root" 2>/dev/null || true); do
    kill_headless_children "$child"
    command="$(ps -p "$child" -o command= 2>/dev/null || true)"
    case " $command " in
      *" --headless"*|*" headless "*|*--remote-debugging-port=*)
        kill "$child" 2>/dev/null || true
        ;;
    esac
  done
}

preflight_load_() {
  if command -v sysctl >/dev/null 2>&1 && sysctl -n vm.loadavg >/dev/null 2>&1; then
    # macOS: { 1-minute 5-minute 15-minute }
    sysctl -n vm.loadavg | awk '{gsub(/[{},]/, ""); print $2}'
  elif [ -r /proc/loadavg ]; then
    # Linux: 1-minute 5-minute 15-minute ...
    awk '{print $1}' /proc/loadavg
  else
    echo ""
  fi
}

preflight_cpu_count_() {
  if command -v sysctl >/dev/null 2>&1 && sysctl -n hw.ncpu >/dev/null 2>&1; then
    sysctl -n hw.ncpu
  elif command -v nproc >/dev/null 2>&1; then
    nproc
  else
    echo ""
  fi
}

# load が CPU 数未満になるまで待つ。待った秒数を WAIT_FOR_LOW_LOAD_SECONDS に残す。
wait_for_low_load_() {
  local max_wait load cpu waited start
  max_wait="${PREFLIGHT_LOAD_WAIT_MAX:-180}"
  WAIT_FOR_LOW_LOAD_SECONDS=0
  [ "$max_wait" -gt 0 ] 2>/dev/null || return 0
  load="$(preflight_load_)"
  cpu="$(preflight_cpu_count_)"
  [ -n "$load" ] && [ -n "$cpu" ] || return 0
  if awk -v now="$load" -v cpu="$cpu" 'BEGIN { exit !(now < cpu) }'; then
    return 0
  fi

  start=$(date +%s)
  waited=0
  while [ "$waited" -lt "$max_wait" ]; do
    sleep 10
    waited=$(( $(date +%s) - start ))
    load="$(preflight_load_)"
    cpu="$(preflight_cpu_count_)"
    if [ -n "$load" ] && [ -n "$cpu" ] && awk -v now="$load" -v cpu="$cpu" 'BEGIN { exit !(now < cpu) }'; then
      break
    fi
  done
  WAIT_FOR_LOW_LOAD_SECONDS="$waited"
  if [ "$waited" -gt 0 ]; then
    echo "  パソコンが混んでいるため ${waited} 秒待ちました（load ${load} / CPU ${cpu}）"
  fi
}

# 検査を1回だけ実行する。成功=0、通常失敗=終了コード、時間切れ=124。
run_once_() {
  local timeout="$1"; shift
  local name="$1"; shift
  local started now elapsed pid status out_file lines=12
  # クラウドでは手元でやり直して確かめにくいので、落ちた検査の出力を長めに残す。
  [ "${GITHUB_ACTIONS:-}" = "true" ] && lines=200
  RUN_ONCE_TIMED_OUT=0
  RUN_ONCE_ELAPSED=0
  started=$(date +%s)
  echo "  ▶ $name"
  out_file="${TMPDIR:-/tmp}/preflight-$$-${RANDOM}.out"
  ("$@") >"$out_file" 2>&1 &
  pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    now=$(date +%s); elapsed=$((now - started))
    if [ "$elapsed" -ge "$timeout" ]; then
      kill_headless_children "$pid"
      kill "$pid" 2>/dev/null || true
      wait "$pid" 2>/dev/null || true
      echo "  ❌ $name — TIMEOUT after ${elapsed}s (limit ${timeout}s)"
      tail -"$lines" "$out_file" | sed 's/^/      /'
      rm -f "$out_file"
      RUN_ONCE_TIMED_OUT=1
      RUN_ONCE_ELAPSED="$elapsed"
      return 124
    fi
    sleep 1
  done
  wait "$pid"; status=$?
  now=$(date +%s); elapsed=$((now - started))
  RUN_ONCE_ELAPSED="$elapsed"
  if [ "$status" -eq 0 ]; then
    if [ "${RUN_ONCE_RETRY:-0}" = "1" ]; then
      rm -f "$out_file"
      return 0
    fi
    echo "  ✅ $name (${elapsed}s)"
  else
    echo "  ❌ $name (${elapsed}s)"
    tail -"$lines" "$out_file" | sed 's/^/      /'
  fi
  rm -f "$out_file"
  return "$status"
}

# クラウドで全検査を n 台に分けるときだけ使う（PREFLIGHT_SHARD=i/n）。
# 検査に 1 から番号を振り、担当の分だけを流す。省いた検査は「成功」に数えない。
# 番号と結果は PREFLIGHT_SHARD_REPORT に残し、scripts/check_preflight_shards.py が
# 全台ぶんを突き合わせて、1件でも流れていなければ失敗にする。
shard_index=0; shard_count=0; run_index=0; other_shards=0

shard_setup_() {
  [ -n "${PREFLIGHT_SHARD:-}" ] || return 0
  # 手元の push 前の検査を、分割で軽くする抜け道にしない。
  if [ "${GITHUB_ACTIONS:-}" != "true" ]; then
    echo "PREFLIGHT_SHARD は GitHub Actions の中でだけ使えます。手元では全件を流してください。" >&2
    return 1
  fi
  if ! [[ "$PREFLIGHT_SHARD" =~ ^([1-9][0-9]*)/([1-9][0-9]*)$ ]] || [ "${BASH_REMATCH[1]}" -gt "${BASH_REMATCH[2]}" ]; then
    echo "PREFLIGHT_SHARD の形が正しくありません: $PREFLIGHT_SHARD" >&2
    return 1
  fi
  if [ -z "${PREFLIGHT_SHARD_REPORT:-}" ]; then
    echo "PREFLIGHT_SHARD_REPORT がありません" >&2
    return 1
  fi
  shard_index="${BASH_REMATCH[1]}"; shard_count="${BASH_REMATCH[2]}"
  : > "$PREFLIGHT_SHARD_REPORT"
}

# 次の検査を受け持つ台を shard_owner に入れる。それまでの目安の合計がいちばん小さい台に渡す。
# どの台も同じ順番で同じ計算をするので、割り振りは全台で一致する。
shard_loads=()
shard_assign_() {
  local weight n least
  weight="$(awk -F '\t' -v name="$1" '$2 == name { print $1; exit }' "${PREFLIGHT_WEIGHTS:-scripts/preflight-weights.tsv}")"
  shard_owner=1; least="${shard_loads[1]:-0}"
  for (( n = 2; n <= shard_count; n++ )); do
    if [ "${shard_loads[$n]:-0}" -lt "$least" ]; then shard_owner="$n"; least="${shard_loads[$n]:-0}"; fi
  done
  shard_loads[$shard_owner]=$((least + ${weight:-3}))
}

shard_report_() {
  [ "$shard_count" -gt 0 ] || return 0
  printf '%s\t%s\t%s\n' "$1" "$2" "$3" >> "$PREFLIGHT_SHARD_REPORT"
}

run_timeout() {
  local name="$2" failed_before="$fail"
  run_index=$((run_index+1))
  # 詳細ページの生成は、ほかの検査の土台なので全台で流す。
  if [ "$shard_count" -gt 0 ] && [ "$name" != "詳細ページを生成できる" ]; then
    shard_assign_ "$name"
    if [ "$shard_owner" -ne "$shard_index" ]; then
      other_shards=$((other_shards+1))
      shard_report_ "$run_index" other "$name"
      return 0
    fi
  fi
  run_checked_ "$@"
  if [ "$fail" -gt "$failed_before" ]; then
    shard_report_ "$run_index" fail "$name"
  else
    shard_report_ "$run_index" pass "$name"
  fi
}

run_checked_() {
  local timeout="$1"; shift
  local name="$1"; shift
  local status
  RUN_ONCE_RETRY=0
  run_once_ "$timeout" "$name" "$@"
  status=$?
  if [ "$status" -eq 0 ]; then
    pass=$((pass+1))
    return 0
  fi
  if [ "$RUN_ONCE_TIMED_OUT" -eq 1 ] && [ "${PREFLIGHT_TIMEOUT_RETRY:-1}" != "0" ]; then
    wait_for_low_load_
    RUN_ONCE_RETRY=1
    run_once_ "$timeout" "$name" "$@"
    status=$?
    RUN_ONCE_RETRY=0
    if [ "$status" -eq 0 ]; then
      echo "  ✅ $name (${RUN_ONCE_ELAPSED}s, 時間切れ→再試行で成功)"
      pass=$((pass+1))
      timeout_retry_names+=("$name")
      return 0
    fi
  fi
  fail=$((fail+1))
  if [ "$RUN_ONCE_TIMED_OUT" -eq 1 ]; then
    failed_names+=("$name (timeout)")
  else
    failed_names+=("$name")
  fi
  return 0
}

run() {
  run_timeout "${CHECK_TIMEOUT}" "$@"
}
