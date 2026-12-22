#!/usr/bin/env python3
"""TECHNO JAPAN DB（Airtable）の承認制更新パイプライン。

■ 何をするものか

  1) apply     : Updates Inbox で review_status=approved の提案を本体へ反映し、
                 出典URL・日本時間の確認日・検証ログを本体に保存する。
                 サイト管理下の提案は needs_site_edit、反映済みは applied に更新する。
                 検証列の確認は承認済み提案がない場合も行う。
  2) fix-dates : Festivals の last_date_start / last_date_end が
                 取り込み時に「選択肢型」になってしまった問題を直す。
                 日付型の新列を作成 → 値をコピー → 旧列を *_legacy に改名 →
                 新列を正式名に改名（API は型変更を許さないため、この手順しかない）

■ 設計の約束（AUDIT §9-92〜）

  - AIも人も、承認（approved）していない変更は本体に書かない
  - 対象の特定は名前ではなく **festival_id / レコードID**（同名フェスが
    実在した: Unsound Festival が日本とポーランドの2レコード）
  - --dry-run が既定。書き込みは --execute を明示したときだけ
  - 変更は1件ずつ内容を印字する（静かな失敗を作らない）

使い方:
  AIRTABLE_TOKEN=... python3 scripts/db/airtable_pipeline.py apply --dry-run
  AIRTABLE_TOKEN=... python3 scripts/db/airtable_pipeline.py apply --execute
  AIRTABLE_TOKEN=... python3 scripts/db/airtable_pipeline.py fix-dates --execute
  AIRTABLE_TOKEN=... python3 scripts/db/airtable_pipeline.py sync-site --input /tmp/site-festivals.json --dry-run
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import urllib.request
import urllib.error
import urllib.parse
import unicodedata
from datetime import date, datetime, timedelta, timezone

BASE_ID = "appv8UbrUuRfoltL1"          # TECHNO JAPAN DB
API = "https://api.airtable.com/v0"

# field_name（Inbox）→ 本体のどの列に書くか
FIELD_MAP = {
    "brand_status": "brand_status",
    "last_date": ("last_date_start", "last_date_end"),
    "official_url": "official_url",
    "instagram": "instagram",
    "venue_status": "venue_status",
    # 2026-08-23 追加: 巡回で見つかる国・地域の空欄/誤記を、notes の「提案」でなく
    # 他の項目と同じ Inbox → 承認 → apply の経路で直せるようにする
    "country": "country",
    "city_region": "city_region",
    # 2026-08-23 追加: 公式のチケット案内ページ（年で変わらない URL を優先）
    "ticket_url": "ticket_url",
}


def token() -> str:
    t = os.environ.get("AIRTABLE_TOKEN", "").strip()
    if not t:
        sys.exit("AIRTABLE_TOKEN が未設定です（GitHub Secrets / 環境変数）")
    return t


class AirtableAPIError(SystemExit):
    def __init__(self, message: str, status: int | None = None):
        super().__init__(message)
        self.status = status


def call(method: str, path: str, payload: dict | None = None) -> dict:
    req = urllib.request.Request(
        f"{API}{path}",
        data=json.dumps(payload).encode() if payload is not None else None,
        headers={"Authorization": f"Bearer {token()}",
                 "Content-Type": "application/json"},
        method=method,
    )
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.loads(r.read().decode())
        except urllib.error.HTTPError as e:
            body = e.read().decode()[:300]
            if e.code == 429:                     # レート制限は待って再試行
                time.sleep(1.2 * (attempt + 1))
                continue
            raise AirtableAPIError(
                f"Airtable API エラー {e.code}: {method} {path}\n  {body}", e.code
            ) from e
    raise AirtableAPIError("レート制限が解消しませんでした", 429)


def list_all(table: str, **params) -> list[dict]:
    out, offset = [], None
    while True:
        q = "&".join(f"{k}={urllib.parse.quote(str(v))}" for k, v in params.items())
        if offset:
            q += f"&offset={offset}"
        d = call("GET", f"/{BASE_ID}/{urllib.parse.quote(table)}?{q}")
        out += d.get("records", [])
        offset = d.get("offset")
        if not offset:
            return out


def schema() -> dict:
    return call("GET", f"/meta/bases/{BASE_ID}/tables")


def parse_date_value(raw: str) -> tuple[str | None, str | None]:
    """'2026-03-21' / '2026-10-02〜2026-10-11' → (start, end)。不明は (None, None)。"""
    s = raw.strip().replace("～", "〜")
    match = re.fullmatch(r"([0-9]{4}-[0-9]{2}-[0-9]{2})(?:\s*[〜\-–]\s*([0-9]{4}-[0-9]{2}-[0-9]{2}))?", s)
    if not match:
        return None, None
    start, end = match[1], match[2] or match[1]
    try:
        if date.fromisoformat(end) >= date.fromisoformat(start):
            return start, end
    except ValueError:
        pass
    return None, None


# ---------------------------------------------------------------- apply
VERIFICATION_FIELDS = {
    "last_verified_at": {"type": "date", "options": {"dateFormat": {"name": "iso"}}},
    "last_source_url": {"type": "url"},
    "verification_log": {"type": "multilineText"},
}


def ensure_verification_fields(execute: bool) -> None:
    table = next(t for t in schema()["tables"] if t["name"] == "Festivals")
    existing = {f["name"]: f["type"] for f in table["fields"]}
    for name, spec in VERIFICATION_FIELDS.items():
        if name in existing and existing[name] != spec["type"]:
            raise AirtableAPIError(
                f"Festivals.{name}: 型が異なります（期待 {spec['type']} / 実際 {existing[name]}）"
            )
    for name, spec in VERIFICATION_FIELDS.items():
        if name in existing:
            continue
        print(f"  Festivals.{name}: {spec['type']} 型フィールドの作成が必要")
        if execute:
            call("POST", f"/meta/bases/{BASE_ID}/tables/{table['id']}/fields",
                 {"name": name, **spec})
            print(f"  Festivals.{name}: 作成")


def first_source_url(raw: str) -> str:
    pattern = r"""https?://[^\s<>"'。、，「」『』【】‘’“”]+"""
    brackets = {")": "(", "]": "[", "}": "{", "）": "（", "］": "［", "｝": "｛"}
    for match in re.finditer(pattern, raw, re.IGNORECASE):
        url = match[0].rstrip(".,;:!?！？；：")
        while url and url[-1] in brackets:
            last = url[-1]
            if url.count(last) <= url.count(brackets[last]):
                break
            url = url[:-1].rstrip(".,;:!?！？；：")
        try:
            if urllib.parse.urlsplit(url).hostname:
                return url
        except ValueError:
            continue
    return ""


def proposal_patch(fields: dict, target: dict | None, source: str) -> tuple[dict, str]:
    links = fields.get("target_festival") or []
    field_name = fields.get("field_name")
    mapping = FIELD_MAP.get(field_name)
    value = (fields.get("proposed_value") or "").strip()
    if len(links) != 1:
        return {}, "リンクが1件でない"
    if target is None:
        return {}, "リンク先なし"
    if mapping is None:
        return {}, "未対応 field_name"
    if fields.get("confidence") == "low":
        return {}, "confidence=low"
    if field_name == "brand_status" and value.lower() in {"active", "inactive", "ended"} and not source:
        return {}, "brand_status の出典URLなし"
    if isinstance(mapping, tuple):
        start, end = parse_date_value(value)
        if start is None:
            return {}, "日付を解釈できない"
        return {mapping[0]: start, mapping[1]: end}, ""
    if not value:
        return {}, "提案値が空"
    return {mapping: value}, ""


def patch_record(table: str, record_id: str, fields: dict) -> None:
    call("PATCH", f"/{BASE_ID}/{table}",
         {"records": [{"id": record_id, "fields": fields}], "typecast": True})


def cmd_apply(execute: bool) -> int:
    applied = needs_site_edit = errors = 0
    skipped = {}
    mode = "[実行]" if execute else "[dry-run]"
    try:
        ensure_verification_fields(execute)
        inbox = list_all("Updates Inbox")
        approved = [r for r in inbox if r["fields"].get("review_status") == "approved"]
        print(f"Inbox {len(inbox)}件中、approved は {len(approved)}件")
        fests = {r["id"]: r["fields"].copy() for r in list_all("Festivals")} if approved else {}
        today = datetime.now(timezone(timedelta(hours=9))).date().isoformat()
        for record in approved:
            rid = record["id"]
            fields = record["fields"]
            links = fields.get("target_festival") or []
            target = fests.get(links[0]) if len(links) == 1 else None
            fid = (target or {}).get("festival_id", "?")
            field_name = fields.get("field_name")
            label = f"{mode} festival_id={fid} Inbox={rid} {field_name}"
            source = first_source_url(fields.get("source_url") or "")
            citation = source or "出典なし"
            patch, reason = proposal_patch(fields, target, source)
            if reason:
                skipped.setdefault(reason, []).append(f"{fid} ({rid}, {field_name})")
                print(f"  {label}: スキップ（{reason}） / {citation}")
                continue

            body_saved = False
            try:
                if target.get("site_managed") is True:
                    print(f"  {label}: review_status approved → needs_site_edit / {citation}")
                    if execute:
                        patch_record("Updates%20Inbox", rid, {"review_status": "needs_site_edit"})
                    needs_site_edit += 1
                    continue

                if source:
                    log = target.get("verification_log") or ""
                    line = f"{today} {field_name} {source}"
                    if line not in log.splitlines():
                        separator = "\n" if log and not log.endswith(("\r", "\n")) else ""
                        log += separator + line
                    patch.update(last_source_url=source, last_verified_at=today, verification_log=log)

                for name, value in patch.items():
                    print(f"  {label}: {name} {target.get(name, '')!r} → {value!r} / {citation}")
                if execute:
                    patch_record("Festivals", links[0], patch)
                    body_saved = True
                target.update(patch)
                applied += 1
                if execute:
                    patch_record("Updates%20Inbox", rid, {"review_status": "applied"})
                    print("    Inbox を applied に更新")
            except (AirtableAPIError, urllib.error.URLError, TimeoutError) as exc:
                if body_saved:
                    print(f"  {label}: 本体 PATCH 成功後に Inbox PATCH が失敗")
                if isinstance(exc, AirtableAPIError) and exc.status in (401, 403):
                    raise
                errors += 1
                print(f"  {label}: {exc}", file=sys.stderr)
    except (AirtableAPIError, urllib.error.URLError, TimeoutError) as exc:
        errors += 1
        print(f"  {mode} 中断: {exc}", file=sys.stderr)

    total_skipped = sum(map(len, skipped.values()))
    summary = f"反映 {applied} / needs_site_edit {needs_site_edit} / スキップ {total_skipped} / エラー {errors}"
    print(f"{mode} {summary}")
    for reason, targets in skipped.items():
        print(f"  {reason}: {len(targets)}件 — {', '.join(targets)}")
    if summary_path := os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(summary_path, "a", encoding="utf-8") as out:
            print(summary, file=out)
            for reason, targets in skipped.items():
                print(f"- {reason}: {len(targets)}件", file=out)
    return int(errors > 0)


# ------------------------------------------------------------ fix-dates
def cmd_fix_dates(execute: bool) -> int:
    meta = schema()
    fest = next(t for t in meta["tables"] if t["name"] == "Festivals")
    fields = {f["name"]: f for f in fest["fields"]}
    todo = [n for n in ("last_date_start", "last_date_end")
            if fields.get(n, {}).get("type") == "singleSelect"]
    if not todo:
        print("✅ 日付列はすでに日付型です（作業不要）")
        return 0
    print(f"選択肢型のままの日付列: {todo}")
    if not execute:
        for name in todo:
            print(f"  [dry-run] {name}: 日付型の新列を作成 → 値コピー → 改名")
        return 0

    records = list_all("Festivals")
    for name in todo:
        tmp = f"{name}__new"
        if tmp not in fields:
            call("POST", f"/meta/bases/{BASE_ID}/tables/{fest['id']}/fields",
                 {"name": tmp, "type": "date",
                  "options": {"dateFormat": {"name": "iso"}}})
            print(f"  作成: {tmp}（日付型）")
        # 値のコピー（10件ずつ = API 上限）
        pending, copied, bad = [], 0, []
        for r in records:
            raw = r["fields"].get(name)
            if not raw:
                continue
            # 形だけでなく「実在する日付か」まで検証する。
            # 移行データに "2026-00-01"（0月）が実在し、形式チェックだけでは
            # Airtable 側で INVALID_VALUE_FOR_COLUMN になった（CI実測）
            try:
                import datetime
                datetime.date.fromisoformat(str(raw))
            except ValueError:
                bad.append((r["fields"].get("festival_id", r["id"]), str(raw)))
                continue
            pending.append({"id": r["id"], "fields": {tmp: raw}})
        for i in range(0, len(pending), 10):
            call("PATCH", f"/{BASE_ID}/Festivals",
                 {"records": pending[i:i + 10]})
            copied += len(pending[i:i + 10])
            time.sleep(0.25)                                  # 5req/s 制限
        print(f"  コピー: {copied}件（不正な日付でスキップ {len(bad)}件）")
        for fid, raw in bad:
            print(f"    ⚠️ {fid}: '{raw}' — needs_review として残置。元値は select 側にあり")
        # 改名: 旧 → legacy、新 → 正式名
        call("PATCH",
             f"/meta/bases/{BASE_ID}/tables/{fest['id']}/fields/{fields[name]['id']}",
             {"name": f"{name}_legacy"})
        fest2 = next(t for t in schema()["tables"] if t["name"] == "Festivals")
        new_id = next(f["id"] for f in fest2["fields"] if f["name"] == tmp)
        call("PATCH",
             f"/meta/bases/{BASE_ID}/tables/{fest['id']}/fields/{new_id}",
             {"name": name})
        print(f"  改名: {name} → {name}_legacy / {tmp} → {name}")
    print("✅ 完了。_legacy 列は確認後に Airtable 上で削除してください")
    return 0


# ------------------------------------------------------------ sync-site
def normalized_name(value: object) -> str:
    return unicodedata.normalize("NFC", str(value or "")).casefold()


def cmd_sync_site(input_path: str, execute: bool) -> int:
    with open(input_path, encoding="utf-8") as fh:
        site_festivals = json.load(fh)
    if not isinstance(site_festivals, list):
        sys.exit("sync-site の入力は配列JSONである必要があります")

    meta = schema()
    festivals_table = next(t for t in meta["tables"] if t["name"] == "Festivals")
    table_fields = festivals_table["fields"]
    field_names = {field["name"] for field in table_fields}
    print(f"Festivalsのフィールド: {', '.join(sorted(field_names))}")
    primary_field_id = festivals_table.get("primaryFieldId")
    name_field = next((field["name"] for field in table_fields
                       if field["id"] == primary_field_id), None)
    if not name_field:
        sys.exit("Festivals の primaryFieldId に対応する名前フィールドが見つかりません")
    # 2026-09-11、名前列を Name と決め打ちして422 UNKNOWN_FIELD_NAMEになった。
    # Airtable側の都市列は city_region（2026-09-11 実スキーマ確認）。

    required_fields = {"festival_id", "country", "city_region", "official_url",
                       "brand_status", "last_date_start", "last_date_end", name_field}
    missing_fields = sorted(required_fields - field_names)
    site_managed_missing = "site_managed" not in field_names
    if missing_fields:
        print(f"存在しないフィールド: {', '.join(missing_fields)}")
        sys.exit(1)

    records = list_all("Festivals")
    by_id = {}
    by_name = {}
    for record in records:
        fields = record.get("fields", {})
        festival_id = str(fields.get("festival_id", "")).strip()
        if festival_id:
            by_id[festival_id] = record
        name = normalized_name(fields.get(name_field, ""))
        if name:
            by_name.setdefault(name, []).append(record)

    if site_managed_missing:
        print("site_managed: checkbox 型フィールドの作成が必要")
        if execute:
            call("POST", f"/meta/bases/{BASE_ID}/tables/{festivals_table['id']}/fields",
                 {"name": "site_managed", "type": "checkbox",
                  "options": {"icon": "check", "color": "greenBright"}})
            print("site_managed: 作成")

    creates = []
    updates = []
    unchanged = 0
    same_name_skips = 0
    status_map = {"active": "active", "ended": "inactive", "inactive": "inactive"}
    for item in site_festivals:
        festival_id = str(item.get("festival_id", "")).strip()
        if not festival_id:
            print("  ⚠️ festival_id が空の入力をスキップ")
            continue
        name_value = str(item.get("name", ""))
        # 2026-09-14: 国を JP 固定で書いていたため、海外フェスをサイトに載せると
        # Airtable 上で日本のフェスに化けていた。サイト側の COUNTRY を使い、
        # 空欄のときは country を送らない（Airtable 側の既存値を壊さない）。
        fields = {"festival_id": festival_id, "site_managed": True}
        country = str(item.get("country", "")).strip().upper()
        if country:
            fields["country"] = country
        if name_value:
            fields[name_field] = name_value
        for input_name, airtable_name in (("city", "city_region"),
                                          ("official_url", "official_url"),
                                          ("last_date_start", "last_date_start"),
                                          ("last_date_end", "last_date_end")):
            value = str(item.get(input_name, ""))
            if value:
                fields[airtable_name] = value
        status = str(item.get("status", "")).strip().lower()
        if status in status_map:
            fields["brand_status"] = status_map[status]

        existing = by_id.get(festival_id)
        if not existing:
            same_name = by_name.get(normalized_name(name_value), [])
            if same_name:
                print(f"  ⚠️ {festival_id}: 同名レコードがあるためスキップ（ID不一致）")
                same_name_skips += 1
                continue
            creates.append(fields)
            for name, value in fields.items():
                print(f"  {festival_id}: {name} （空→{value}） {'[実行]' if execute else '[dry-run]'}")
            continue

        changed = {}
        old_fields = existing.get("fields", {})
        for name, value in fields.items():
            if old_fields.get(name) != value:
                changed[name] = value
                print(f"  {festival_id}: {name} {old_fields.get(name, '')}→{value} "
                      f"{'[実行]' if execute else '[dry-run]'}")
        if changed:
            updates.append({"id": existing["id"], "fields": changed, "festival_id": festival_id})
        else:
            unchanged += 1

    if execute:
        for i in range(0, len(creates), 10):
            batch = creates[i:i + 10]
            call("POST", f"/{BASE_ID}/Festivals",
                 {"records": [{"fields": fields} for fields in batch], "typecast": True})
            time.sleep(0.25)
        for i in range(0, len(updates), 10):
            batch = updates[i:i + 10]
            call("PATCH", f"/{BASE_ID}/Festivals",
                 {"records": [{"id": row["id"], "fields": row["fields"]} for row in batch],
                  "typecast": True})
            time.sleep(0.25)

    print(f"作成 {len(creates)} / 更新 {len(updates)} / 変更なし {unchanged} / 同名スキップ {same_name_skips}")
    return 0


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("task", choices=["apply", "fix-dates", "sync-site"])
    p.add_argument("--input", help="sync-site の入力JSON")
    g = p.add_mutually_exclusive_group()
    g.add_argument("--dry-run", action="store_true", default=True)
    g.add_argument("--execute", action="store_true")
    a = p.parse_args()
    execute = bool(a.execute)
    print(f"=== {a.task} {'（本実行）' if execute else '（dry-run・書き込みなし）'} ===")
    if a.task == "apply":
        return cmd_apply(execute)
    if a.task == "fix-dates":
        return cmd_fix_dates(execute)
    if not a.input:
        p.error("sync-site には --input が必要です")
    return cmd_sync_site(a.input, execute)


if __name__ == "__main__":
    sys.exit(main())
