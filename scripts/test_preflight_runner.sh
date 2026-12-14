#!/usr/bin/env bash
set -uo pipefail
cd "$(dirname "$0")/.."

CHECK_TIMEOUT=2
PREFLIGHT_LOAD_WAIT_MAX=0
pass=0; fail=0; skipped=0
failed_names=()
timeout_retry_names=()
source scripts/lib/preflight_runner.sh

test_counter="$(mktemp "${TMPDIR:-/tmp}/preflight-runner-test.XXXXXX")"
trap 'rm -f "$test_counter"' EXIT

count_once_() { printf '%s\n' "$(($(cat "$test_counter") + 1))" > "$test_counter"; }
success_() { return 0; }
failure_() { count_once_; return 1; }
slow_then_success_() { count_once_; [ "$(cat "$test_counter")" -gt 1 ] || sleep 5; }
always_slow_() { count_once_; sleep 5; }

printf '0\n' > "$test_counter"
run_timeout 2 "runner self-test: success" success_
[ "$pass" -eq 1 ] || fail=$((fail+1))

printf '0\n' > "$test_counter"
run_timeout 2 "runner self-test: ordinary failure" failure_
[ "$(cat "$test_counter")" -eq 1 ] || fail=$((fail+1))

printf '0\n' > "$test_counter"
run_timeout 2 "runner self-test: timeout retry" slow_then_success_
[ "$(cat "$test_counter")" -eq 2 ] && [ "${#timeout_retry_names[@]}" -eq 1 ] || fail=$((fail+1))

printf '0\n' > "$test_counter"
run_timeout 2 "runner self-test: repeated timeout" always_slow_
[ "$(cat "$test_counter")" -eq 2 ] && [ "${failed_names[1]}" = "runner self-test: repeated timeout (timeout)" ] || fail=$((fail+1))

printf '0\n' > "$test_counter"
PREFLIGHT_TIMEOUT_RETRY=0 run_timeout 2 "runner self-test: retry disabled" slow_then_success_
[ "$(cat "$test_counter")" -eq 1 ] || fail=$((fail+1))

if [ "$pass" -ne 2 ] || [ "$fail" -ne 3 ]; then
  echo "runner self-test: expected pass=2 fail=3, got pass=$pass fail=$fail" >&2
  exit 1
fi
echo "runner self-test: all assertions passed (pass=$pass fail=$fail)"
