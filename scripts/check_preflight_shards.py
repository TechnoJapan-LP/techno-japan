#!/usr/bin/env python3
"""分けて流した全検査の結果を突き合わせる。

使い方: python3 scripts/check_preflight_shards.py <台数> <結果のフォルダ>

どの台も同じ番号と名前の一覧を出す。全台がそろい、一覧が一致し、
すべての検査がどこかの台で成功し、失敗が1件も無いときだけ成功にする。
"""
import sys
from pathlib import Path


def verify(count, folder):
    """問題の一覧と、検査の総数を返す。"""
    problems, lists, results = [], {}, {}
    for shard in range(1, count + 1):
        path = Path(folder) / f"shard-{shard}.tsv"
        if not path.is_file():
            problems.append(f"{shard}台目の結果が無い")
            continue
        rows = [line.split("\t") for line in path.read_text(encoding="utf-8").splitlines()]
        lists[shard] = [(row[0], row[2]) for row in rows]
        for number, state, name in rows:
            if state == "fail":
                problems.append(f"失敗: {name}（{shard}台目）")
            if state != "other":
                results.setdefault((number, name), []).append(state)
    longest = max(lists.values(), key=len, default=[])
    if not longest:
        problems.append("検査が1件も流れていない")
    for shard, names in lists.items():
        if names != longest:
            problems.append(f"{shard}台目の一覧がほかと違う（{len(names)}件 / {len(longest)}件）。途中で止まった可能性")
    for key in longest:
        if "pass" not in results.get(key, []):
            problems.append(f"どの台でも成功していない: {key[1]}")
    return problems, len(longest)


if __name__ == "__main__":
    found, total = verify(int(sys.argv[1]), sys.argv[2])
    if found:
        print(f"❌ 全検査は通っていません（{len(found)}件）")
        for line in found:
            print(f"  ・{line}")
        sys.exit(1)
    print(f"✅ 全{total}件 成功（{sys.argv[1]}台に分けて実行）")
