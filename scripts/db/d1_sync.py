#!/usr/bin/env python3
"""LP と選択済みの原本から、D1 の公開用データを同期する SQL を生成する。"""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
import json
import math
import os
from pathlib import Path
import re
import sqlite3
import sys
import tempfile
import unicodedata
from urllib.parse import urlsplit
from uuid import uuid4

if __package__:
    from . import airtable_pipeline
else:
    import airtable_pipeline

MIGRATION = Path(__file__).resolve().parents[2] / "migrations/0001_init.sql"
GENRE_GROUPS = json.loads((MIGRATION.parents[1] / "cloudflare/genre-groups.json").read_text(encoding="utf-8"))
JST = timezone(timedelta(hours=9))
TICKET_STATUSES = {"announced", "on-sale", "soldout"}
REPORT_TIERS = {"editorial", "directory", "skip"}
EVENT_STATUSES = {"scheduled", "held", "postponed", "cancelled", "unknown"}
KEYS = {
    "festivals": ("festival_id",),
    "editions": ("edition_id",),
    "lineups": ("edition_id", "seq"),
    "articles_links": ("article_id", "festival_id"),
}
STATEMENT_LIMIT = 50_000


class SyncError(Exception):
    def __init__(self, reason, row_id=None):
        super().__init__(reason)
        self.row_id = row_id


@dataclass
class Diagnostics:
    missing_festival_id_names: list[str] = field(default_factory=list)
    excluded: Counter = field(default_factory=Counter)
    warnings: Counter = field(default_factory=Counter)
    upcoming_excluded: Counter = field(default_factory=Counter)
    details: dict = field(default_factory=lambda: defaultdict(list))

    def record(self, category, reason, row_id):
        getattr(self, category)[reason] += 1
        if row_id is not None:
            self.details[f"{category}.{reason}"].append(row_id)


def clean(value):
    return (value.strip() or None) if isinstance(value, str) else value


def json_text(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def mapped(fields, **columns):
    return {column: clean(fields.get(key)) for column, key in columns.items()}


def fields_of(record):
    fields = record["fields"]
    # API が両方を返す場合は BOM なしの列を優先する。
    normalized = {key.lstrip("\ufeff"): value for key, value in fields.items()}
    normalized.update({key: value for key, value in fields.items() if not key.startswith("\ufeff")})
    return normalized


def check_ids(rows, key, source):
    seen = set()
    for row in rows:
        row_id = clean(row.get(key))
        if row_id is None:
            continue
        if row_id in seen:
            raise SyncError(f"duplicate_{source}_{key}", row_id)
        seen.add(row_id)


def number(value, kind, warn, key):
    value = clean(value)
    if value is None:
        return None
    try:
        result = kind(value)
        if math.isfinite(result) and (kind != int or result == float(value)):
            return result
    except (ValueError, TypeError, OverflowError):
        pass
    warn(f"invalid_{key}")
    return None


def url(value, warn, key):
    value = clean(value)
    if value is None:
        return None
    try:
        parsed = urlsplit(value)
        if parsed.scheme in {"http", "https"} and parsed.hostname and not any(
            ch.isspace() or ord(ch) < 32 for ch in value
        ):
            return value
    except ValueError:
        pass
    warn(f"invalid_{key}")
    return None


def valid_date(value, warn, key):
    value = clean(value)
    if value is None:
        return None
    if isinstance(value, str) and re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        try:
            return date.fromisoformat(value).isoformat()
        except ValueError:
            pass
    warn(f"invalid_{key}")
    return None


def log_name(value):
    return "".join(
        char for char in value
        if not unicodedata.category(char).startswith("C") and char not in "\u2028\u2029"
    ).strip()


def festival(fields, festival_id, owner, diagnostics, record_id=None):
    warn = lambda reason: diagnostics.record("warnings", reason, festival_id)
    if owner == "lp":
        row = mapped(fields, name="NAME", name_ja="name_ja", country="COUNTRY",
                     city="CITY", type="TYPE", official_url="URL", instagram="INSTAGRAM")
        english = clean(fields.get("name_en"))
        aliases = [english] if english and english != row["name"] else []
        genres = [part.strip() for part in re.split(
            r"[,・·、/]", clean(fields.get("GENRE")) or ""
        ) if part.strip()]
        row["coverage_tier"] = "editorial"
    else:
        row = mapped(fields, name="Name", country="country", region="region",
                     city="city_region", brand_status="brand_status", official_url="official_url",
                     instagram="instagram", coverage_tier="coverage_tier")
        if not row["coverage_tier"]:
            raise SyncError("missing_coverage_tier", festival_id)
        aliases = []
        genres = fields.get("genres") or []
        verified = clean(fields.get("last_verified_at")) or clean(fields.get("last_checked"))
        row["last_verified_at"] = valid_date(verified, warn, "last_verified_at")

    genre_groups = list(dict.fromkeys(GENRE_GROUPS.get(genre.upper(), genre) for genre in genres))
    for key in ("official_url", "instagram"):
        row[key] = url(row[key], warn, key)
    return dict.fromkeys(("name_ja", "region", "timezone", "type", "size_band", "setting",
                          "founded_year", "brand_status", "ra_promoter_id", "merged_into",
                          "last_verified_at")) | row | {
        "festival_id": festival_id, "owner": owner, "source_record_id": record_id,
        "aliases": json_text(aliases), "genres": json_text(genres),
        "genre_groups": json_text(genre_groups),
    }


def edition(fields, edition_id, festival_id, owner, today, diagnostics):
    warn = lambda reason: diagnostics.record("warnings", reason, edition_id)
    if owner == "lp":
        row = mapped(fields, date_start="DATE_START", date_end="DATE_END",
                     city="PREF", location="LOCATION", location_ja="LOCATION_JA",
                     lat="LAT", lng="LNG", ticket_url="TICKETURL")
        for key in ("lat", "lng"):
            row[key] = number(row[key], float, warn, key)
    else:
        row = mapped(fields, date_start="date_start_d", date_end="date_end_d",
                     country="country", city="city", location="location", source_url="source_url")
    start = row["date_start"] = valid_date(row["date_start"], warn, "date_start")
    end = row["date_end"] = valid_date(row["date_end"], warn, "date_end")
    if start and end and end < start:
        warn("end_before_start")
    last_day = end or start
    future = last_day is not None and last_day >= today

    ticket = None
    if owner == "lp":
        precision = "day" if start else None
        status = clean(fields.get("STATUS"))
        if status in TICKET_STATUSES:
            event = "scheduled" if future else "unknown"
            ticket = status if future else None
        elif status == "finished":
            event = "held"
        elif status == "cancelled":
            event = "cancelled"
        else:
            event = "unknown"
            warn("lp_unknown_status")
    else:
        raw_precision = clean(fields.get("date_precision"))
        precision = {"confirmed": "day", "month-only": "month"}.get(raw_precision)
        if raw_precision is None and start:
            precision = "day"
            warn("airtable_inferred_day")
        event = clean(fields.get("event_status"))
        if event not in EVENT_STATUSES:
            event = "unknown"
            warn("airtable_unknown_status")
        if event == "scheduled" and last_day and not future:
            warn("airtable_past_scheduled")
        ticket = clean(fields.get("ticket_status"))
        if ticket is not None and ticket not in TICKET_STATUSES:
            ticket = None
            warn("airtable_invalid_ticket_status")
    for key in ("ticket_url", "source_url"):
        row[key] = url(row.get(key), warn, key)
    return dict.fromkeys(("edition_no", "country", "location_ja", "lat", "lng")) | row | {
        "edition_id": edition_id, "festival_id": festival_id, "owner": owner,
        "date_precision": precision, "event_status": event, "ticket_status": ticket,
    }


def convert(site, airtable_festivals, airtable_editions, today):
    """入力を変更せず、正規化した行と件数を返す。"""
    diagnostics = Diagnostics()
    rows = {table: [] for table in KEYS}
    cms = airtable_festivals is None and airtable_editions is None
    for source, festivals, editions in (
        ("lp", site["festivals"], site["editions"]),
        ("airtable", airtable_festivals, airtable_editions),
    ):
        for kind, items in (("festivals", festivals), ("editions", editions)):
            if not items and (source == "lp" or not cms):
                raise SyncError(f"empty_{source}_{kind}")

    airtable_festivals = airtable_festivals or []
    airtable_editions = airtable_editions or []
    air_festivals = [fields_of(rec) for rec in airtable_festivals]
    air_editions = [fields_of(rec) for rec in airtable_editions]
    check_ids(site["festivals"], "ID", "lp")
    check_ids(site["editions"], "EDITION_ID", "lp")
    check_ids(air_festivals, "festival_id", "airtable")
    check_ids(air_editions, "edition_id", "airtable")

    lp_ids = set()
    for fields in site["festivals"]:
        festival_id = clean(fields.get("ID"))
        if not festival_id or not clean(fields.get("NAME")):
            raise SyncError("missing_lp_festival_id_or_name", festival_id)
        lp_ids.add(festival_id)
        rows["festivals"].append(festival(fields, festival_id, "lp", diagnostics))

    air_parents = {}
    for record, fields in zip(airtable_festivals, air_festivals):
        festival_id = clean(fields.get("festival_id"))
        air_parents[record["id"]] = None
        if fields.get("site_managed") is True:
            reason = "site_managed"
        elif festival_id in lp_ids:
            reason = "lp_festival_id"
        elif clean(fields.get("coverage_tier")) == "skip":
            reason = "skip_tier"
        elif clean(fields.get("merged_into")):
            reason = "merged"
        elif not festival_id:
            reason = "missing_festival_id"
            name = log_name(fields.get("Name") or "")
            diagnostics.missing_festival_id_names.append(name or log_name(record["id"]))
        elif not clean(fields.get("Name")):
            reason = "missing_name"
        else:
            air_parents[record["id"]] = festival_id
            rows["festivals"].append(festival(fields, festival_id, "airtable", diagnostics, record["id"]))
            continue
        diagnostics.record("excluded", reason, festival_id)

    lp_edition_ids = set()
    for fields in site["editions"]:
        edition_id = clean(fields.get("EDITION_ID"))
        festival_id = clean(fields.get("FESTIVAL_ID"))
        if not edition_id:
            raise SyncError("missing_lp_edition_id")
        if festival_id not in lp_ids:
            raise SyncError("missing_lp_edition_parent", edition_id)
        lp_edition_ids.add(edition_id)
        rows["editions"].append(edition(fields, edition_id, festival_id, "lp", today, diagnostics))

    for fields in air_editions:
        edition_id = clean(fields.get("edition_id"))
        links = fields.get("Festival")
        if not edition_id:
            reason = "missing_edition_id"
        elif edition_id in lp_edition_ids:
            reason = "lp_edition_id"
        elif not isinstance(links, list) or len(links) != 1:
            reason = "edition_link_count"
        elif links[0] not in air_parents:
            raise SyncError("missing_airtable_edition_parent", edition_id)
        elif air_parents[links[0]] is None:
            reason = "excluded_festival_edition"
        else:
            rows["editions"].append(edition(
                fields, edition_id, air_parents[links[0]], "airtable", today, diagnostics
            ))
            continue
        diagnostics.record("excluded", reason, edition_id)

    for table in ("festivals", "editions"):
        if not cms and not any(row["owner"] == "airtable" for row in rows[table]):
            raise SyncError(f"empty_airtable_{table}_after_filter")

    by_edition = defaultdict(list)
    for fields in site["lineups"]:
        edition_id = clean(fields.get("EDITION_ID"))
        if edition_id not in lp_edition_ids:
            raise SyncError("missing_lineup_parent", edition_id)
        row = mapped(fields, artist_id="ARTIST_ID", act_label="ACT_LABEL", set_type="SET_TYPE",
                     stage="STAGE", day="DAY", start="START", end="END", program_id="PROGRAM_ID")
        row["sort"] = number(fields.get("SORT"), int, lambda reason: diagnostics.record(
            "warnings", reason, edition_id
        ), "lineup_sort")
        by_edition[edition_id].append(row)

    for edition_id, acts in by_edition.items():
        acts.sort(key=lambda row: (row["sort"] is None, row["sort"]))
        rows["lineups"].extend(dict(row, edition_id=edition_id, seq=seq)
                               for seq, row in enumerate(acts, 1))

    festivals_by_id = {row["festival_id"]: row for row in rows["festivals"]}
    article_keys = set()
    for fields in site["articles"]:
        article_id = clean(fields.get("id"))
        if not article_id:
            raise SyncError("missing_article_id")
        if article_id in article_keys:
            raise SyncError("duplicate_article_link", article_id)
        article_keys.add(article_id)
        festival_id = clean(fields.get("festivalId"))
        if not festival_id:
            continue
        if not cms and festival_id not in festivals_by_id:
            diagnostics.record("warnings", "missing_article_parent", article_id)
            continue
        rows["articles_links"].append({
            "article_id": article_id, "festival_id": festival_id, "edition_id": None,
        })
    return rows, diagnostics


def counts(rows):
    return {table: len(items) for table, items in rows.items()}


def check_shrink(current, previous, allow_shrink=False, *, inclusive=False):
    for table, old in previous.items():
        if table not in current or type(old) is not int or old < 0:
            raise SyncError("invalid_previous_counts")
        margin = current[table] * 5 - old * 4
        if not allow_shrink and old and (margin < 0 or (inclusive and margin == 0)):
            raise SyncError(f"shrink_{table}")


def sql_value(value):
    if value is None:
        return "NULL"
    if isinstance(value, (int, float)):
        return str(value)
    if "\0" in value:
        return f"CAST(X'{value.encode('utf-8').hex()}' AS TEXT)"
    return "'" + value.replace("'", "''") + "'"


def identifiers(names):
    return ", ".join(f'"{name}"' for name in names)


def key_expression(values):
    return values[0] if len(values) == 1 else "json_array(" + ", ".join(values) + ")"


def insert_batches(prefix, tuples, suffix=""):
    overhead = len((prefix + suffix + ";").encode("utf-8"))
    batch = []
    size = overhead
    for values in tuples:
        item = "(" + ", ".join(values) + ")"
        item_size = len(item.encode("utf-8"))
        if overhead + item_size >= STATEMENT_LIMIT:
            raise SyncError("sql_row_too_large")
        if size + 2 + item_size >= STATEMENT_LIMIT and batch:
            yield prefix + ",\n".join(batch) + suffix + ";"
            batch = []
            size = overhead
        size += item_size + (2 if batch else 0)
        batch.append(item)
    if batch:
        yield prefix + ",\n".join(batch) + suffix + ";"


def guard(condition):
    # A failed assertion violates NOT NULL and aborts the entire D1 batch/import.
    return f"INSERT INTO sync_seen (kind, row_key) SELECT 'guard', NULL WHERE NOT COALESCE(({condition}), 0);"


def projection(table, seen_festivals, seen_editions):
    if table == "festivals":
        return f"SELECT c.* FROM catalog_public_festivals c WHERE NOT EXISTS ({seen_festivals})"
    return (f"SELECT c.* FROM catalog_public_editions c WHERE NOT EXISTS ({seen_festivals}) "
            f"AND NOT EXISTS ({seen_editions})")


def cms_projections():
    return {
        table: projection(
            table,
            "SELECT 1 FROM sync_seen WHERE kind = 'festivals' AND row_key = c.festival_id",
            "SELECT 1 FROM sync_seen WHERE kind = 'editions' AND row_key = c.edition_id",
        )
        for table in ("festivals", "editions")
    }


def table_counts():
    return "SELECT " + ", ".join(f"(SELECT COUNT(*) FROM {table}) AS {table}" for table in KEYS)


def cms_preview(rows):
    lp = {table: json_text([row[key] for row in rows[table]])
          for table, key in (("festivals", "festival_id"), ("editions", "edition_id"))}
    festivals = projection("festivals", "SELECT 1 FROM lp_f WHERE value = c.festival_id", "")
    editions = projection("editions", "SELECT 1 FROM lp_f WHERE value = c.festival_id",
                          "SELECT 1 FROM lp_e WHERE value = c.edition_id")
    links = sql_value(json_text([row["festival_id"] for row in rows["articles_links"]]))
    return f"""WITH lp_f AS (SELECT value FROM json_each({sql_value(lp['festivals'])})),
        lp_e AS (SELECT value FROM json_each({sql_value(lp['editions'])})),
        planned_f AS ({festivals}), planned_e AS ({editions}),
        links AS (SELECT value FROM json_each({links}) AS link WHERE
          EXISTS (SELECT 1 FROM lp_f WHERE value = link.value)
          OR EXISTS (SELECT 1 FROM planned_f WHERE festival_id = link.value))
        SELECT (SELECT source FROM catalog_state WHERE id = 1) AS source,
          (SELECT COUNT(*) FROM planned_f) + {len(rows["festivals"])} AS festivals,
          (SELECT COUNT(*) FROM planned_e) + {len(rows["editions"])} AS editions,
          {len(rows["lineups"])} AS lineups, (SELECT COUNT(*) FROM links) AS articles_links"""


def sql_statements(rows, rows_in, run_id, started_at, finished_at, source=None, allow_shrink=False):
    if source is not None:
        yield guard(f"(SELECT source FROM catalog_state WHERE id = 1) = {sql_value(source)}")
    cms = source == "cms"
    yield "DELETE FROM sync_seen;"
    for table, keys in KEYS.items():
        yield from insert_batches(
            "INSERT INTO sync_seen (kind, row_key) VALUES ",
            ((sql_value(table), key_expression([sql_value(row[key]) for key in keys]))
             for row in rows[table]),
        )

    if cms:
        # Keep the LP exclusions separate from the full set of publication keys.
        for table, query in cms_projections().items():
            key, = KEYS[table]
            # The festival projection must continue to see only LP keys until both copies are done.
            yield (f"INSERT INTO sync_seen (kind, row_key) SELECT 'catalog:{table}', {key} FROM ({query});")
        yield "INSERT INTO sync_seen SELECT substr(kind, 9), row_key FROM sync_seen WHERE kind LIKE 'catalog:%';"
        yield """DELETE FROM sync_seen WHERE kind = 'articles_links' AND NOT EXISTS (
            SELECT 1 FROM sync_seen AS parent WHERE parent.kind = 'festivals'
            AND parent.row_key = json_extract(sync_seen.row_key, '$[1]'));"""
        planned = ", ".join(
            f"'{table}', (SELECT count(*) FROM sync_seen WHERE kind = '{table}')" for table in KEYS
        )
        yield f"INSERT INTO sync_seen VALUES ('planned', json_object({planned}));"
        if not allow_shrink:
            for table in KEYS:
                old = f"(SELECT count(*) FROM {table})"
                new = f"(SELECT json_extract(row_key, '$.{table}') FROM sync_seen WHERE kind = 'planned')"
                yield guard(f"{old} = 0 OR {new} * 5 > {old} * 4")

    for table, keys in KEYS.items():
        items = rows[table]
        if not items:
            continue
        columns = list(items[0])
        if table in ("festivals", "editions"):
            columns.append("updated_at")
        changed = [f'"{key}"' for key in columns if key not in (*keys, "updated_at")]
        updated = [f'"{key}"' for key in columns if key not in keys]
        assignments = ", ".join(f"{key} = excluded.{key}" for key in updated)
        predicate = " OR ".join(f"{table}.{key} IS NOT excluded.{key}" for key in changed)
        upsert = f" ON CONFLICT ({identifiers(keys)}) DO UPDATE SET {assignments} WHERE {predicate}"
        prefix = f"INSERT INTO {table} ({identifiers(columns)}) VALUES "
        if cms and table == "articles_links":
            prefix = f"INSERT INTO {table} ({identifiers(columns)}) SELECT * FROM (VALUES "
            upsert = (") WHERE EXISTS (SELECT 1 FROM sync_seen WHERE kind = 'articles_links' "
                      "AND row_key = json_array(column1, column2))" + upsert)
        batches = insert_batches(
            prefix,
            ([sql_value(finished_at if key == "updated_at" else row[key]) for key in columns]
             for row in items),
            upsert,
        )
        for batch_no, batch in enumerate(batches, 1):
            yield batch
            yield (
                "INSERT INTO sync_seen (kind, row_key) VALUES "
                f"('changed:{table}', {batch_no} || ':' || changes());"
            )

        if cms and table in ("festivals", "editions"):
            key, = keys
            yield (f"INSERT INTO {table} ({identifiers(columns)}) "
                   f"SELECT {identifiers(columns)} FROM catalog_public_{table} AS c WHERE EXISTS "
                   f"(SELECT 1 FROM sync_seen WHERE kind = 'catalog:{table}' AND row_key = c.{key})"
                   + upsert + ";")
            yield f"INSERT INTO sync_seen VALUES ('changed:{table}', 'catalog:' || changes());"

    # 子から先に削除して、外部キー制約を保つ。
    for table, keys in reversed(list(KEYS.items())):
        key = key_expression([f'{table}."{column}"' for column in keys])
        yield (
            f"DELETE FROM {table} WHERE NOT EXISTS "
            f"(SELECT 1 FROM sync_seen WHERE kind = '{table}' AND row_key = {key});"
        )

    yield "DELETE FROM festivals_fts;"
    yield (
        "INSERT INTO festivals_fts (festival_id, name, name_ja, aliases, city, country) "
        "SELECT festival_id, name, name_ja, aliases, city, country FROM festivals;"
    )
    # 実行ログへ変更件数を移し、CMS では同じ処理内で数えた件数を照合する。
    if cms:
        for table in KEYS:
            yield guard(f"(SELECT count(*) FROM {table}) = "
                        f"(SELECT json_extract(row_key, '$.{table}') FROM sync_seen WHERE kind = 'planned')")
    else:
        yield "DELETE FROM sync_seen WHERE kind NOT LIKE 'changed:%';"
    metrics = ", ".join(
        f"'{table}', (SELECT COALESCE(SUM(CAST(substr(row_key, instr(row_key, ':') + 1) "
        f"AS INTEGER)), 0) FROM sync_seen WHERE kind = 'changed:{table}')"
        for table in KEYS
    )
    values = ", ".join(map(sql_value, (run_id, started_at, finished_at, f"lp+{source or 'airtable'}")))
    input_counts = sql_value(json_text(rows_in))
    if cms:
        input_counts = (
            f"json_set({input_counts}, '$.counts', json((SELECT row_key FROM sync_seen WHERE kind = 'planned')), "
            f"'$.missing_article_parent', {len(rows['articles_links'])} - (SELECT count(*) FROM articles_links))"
        )
    yield (
        "INSERT INTO sync_runs (run_id, started_at, finished_at, source, rows_in, rows_upserted, errors) "
        f"VALUES ({values}, {input_counts}, json_object({metrics}), '[]') ON CONFLICT (run_id) DO NOTHING;"
    )
    yield "DELETE FROM sync_seen;"


def failure_sql(run_id, errors):
    """失敗理由だけを記録する。errors には公開できる理由コードを渡す。"""
    statement = (
        "INSERT INTO sync_runs (run_id, errors) "
        f"VALUES ({sql_value(run_id)}, {sql_value(json_text(errors))}) "
        "ON CONFLICT (run_id) DO UPDATE SET errors = excluded.errors;"
    )
    if len(statement.encode("utf-8")) >= STATEMENT_LIMIT:
        raise SyncError("sql_row_too_large")
    return statement + "\n"


def make_sql(rows, rows_in, run_id, started_at, finished_at, **options):
    return "\n".join(sql_statements(rows, rows_in, run_id, started_at, finished_at, **options)) + "\n"


def dry_run(rows, rows_in, sql, started_at, finished_at, source=None):
    db = sqlite3.connect(":memory:")
    try:
        db.execute("PRAGMA foreign_keys = ON")
        db.executescript(MIGRATION.read_text(encoding="utf-8"))
        if source == "airtable":
            for name in ("0003_catalog.sql", "0004_catalog_editing.sql"):
                db.executescript(MIGRATION.with_name(name).read_text(encoding="utf-8"))

        def snapshot():
            result = {}
            for table, keys in KEYS.items():
                columns = (*keys, "updated_at") if table in ("festivals", "editions") else keys
                result[table] = db.execute(
                    f"SELECT {identifiers(columns)} FROM {table} ORDER BY {identifiers(keys)}"
                ).fetchall()
            return result

        db.executescript(sql)
        first = snapshot()
        if {table: len(items) for table, items in first.items()} != counts(rows):
            raise SyncError("dry_run_row_counts")
        db.executescript(sql)
        if first != snapshot():
            raise SyncError("dry_run_replay_changed_rows")
        # 異なる時刻でも updated_at の比較除外を検証する。
        next_time = (datetime.fromisoformat(finished_at) + timedelta(days=1)).isoformat()
        repeat_id = uuid4().hex
        db.executescript(make_sql(rows, rows_in, repeat_id, started_at, next_time, source=source))
        changes = db.execute("SELECT rows_upserted FROM sync_runs WHERE run_id = ?", (repeat_id,)).fetchone()
        if first != snapshot() or not changes or any(json.loads(changes[0]).values()):
            raise SyncError("dry_run_not_idempotent")
    finally:
        db.close()


def summarize(rows, diagnostics, today, sql_size, verbose=False):
    festivals = {row["festival_id"]: row for row in rows["festivals"]}
    upcoming = 0
    upcoming_diagnostics = Diagnostics()
    for row in rows["editions"]:
        parent = festivals[row["festival_id"]]
        unmet = {
            "not_scheduled": row["event_status"] != "scheduled",
            "missing_start": row["date_start"] is None,
            "past_start": bool(row["date_start"] and row["date_start"] < today),
            "missing_precision": row["date_precision"] is None,
            "missing_city": not (row["city"] or parent["city"]),
            "missing_url": not (row["source_url"] or parent["official_url"]),
        }
        if not any(unmet.values()):
            upcoming += 1
        for reason, missing in unmet.items():
            if missing:
                upcoming_diagnostics.record("upcoming_excluded", reason, row["edition_id"])
    tiers = Counter(row["coverage_tier"] for row in rows["festivals"])
    result = {
        "counts": counts(rows),
        "owner": {table: Counter(row["owner"] for row in rows[table])
                  for table in ("festivals", "editions")},
        "coverage_tier": {tier: tiers[tier] for tier in sorted(REPORT_TIERS & tiers.keys())},
        "excluded": diagnostics.excluded,
        "warnings": diagnostics.warnings,
        "event_status": Counter(row["event_status"] for row in rows["editions"]),
        "date_precision": Counter(row["date_precision"] or "none" for row in rows["editions"]),
        "upcoming": upcoming,
        "upcoming_excluded": upcoming_diagnostics.upcoming_excluded,
        "sql_bytes": sql_size,
    }
    other_tiers = sum(value for tier, value in tiers.items() if tier not in REPORT_TIERS)
    if other_tiers:
        result["coverage_tier"]["other"] = other_tiers
    if verbose:
        result["details"] = diagnostics.details | upcoming_diagnostics.details
    return result


def write_output(path, sql):
    # 検査が成功した SQL だけを公開先のファイル名に置く。
    fd, temporary = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as stream:
            stream.write(sql)
        os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)


def prepare(site, source, today):
    if source not in {"airtable", "cms"}:
        raise SyncError("invalid_catalog_source")
    rows_in = {
        "lp": {table: len(site[table]) for table in ("festivals", "editions", "lineups", "articles")},
    }
    festivals = editions = None
    if source == "airtable":
        try:
            festivals = airtable_pipeline.list_all("Festivals")
            editions = airtable_pipeline.list_all("Editions")
        except (OSError, SystemExit, ValueError, KeyError) as exc:
            raise SyncError("airtable_read_failed") from exc
        rows_in["airtable"] = {"festivals": len(festivals), "editions": len(editions)}
    rows, diagnostics = convert(site, festivals, editions, today)
    return rows, rows_in, diagnostics


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--site", type=Path)
    parser.add_argument("--source", choices=["airtable"],
                        help="原本が Airtable と確認済みの場合の SQL 生成。日次同期は run_d1_sync.py を使う。")
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--previous", type=Path)
    parser.add_argument("--allow-shrink", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--verbose", action="store_true")
    parser.add_argument("--run-id")
    parser.add_argument("--failure")
    args = parser.parse_args(argv)
    if args.failure is not None:
        if not re.fullmatch(r"[a-z_]+", args.failure):
            parser.error("--failure requires a reason code containing only a-z and _")
        if not args.run_id:
            parser.error("--failure requires --run-id")
        write_output(args.out, failure_sql(args.run_id, [args.failure]))
        return 0
    if args.site is None or args.source is None:
        parser.error("--site and an explicitly selected --source are required")
    started_at = datetime.now(timezone.utc)
    today = started_at.astimezone(JST).date().isoformat()
    try:
        site = json.loads(args.site.read_text(encoding="utf-8"))
        previous = json.loads(args.previous.read_text(encoding="utf-8")) if args.previous else {}
        rows, rows_in, diagnostics = prepare(site, args.source, today)
        for name in diagnostics.missing_festival_id_names:
            print(f"festival_id なし: {name}", file=sys.stderr)
        check_shrink(counts(rows), previous, args.allow_shrink)
        start = started_at.isoformat()
        finish = datetime.now(timezone.utc).isoformat()
        sql = make_sql(rows, rows_in, args.run_id or uuid4().hex, start, finish,
                       source=args.source, allow_shrink=args.allow_shrink)
        if args.dry_run:
            dry_run(rows, rows_in, sql, start, finish, source=args.source)
        summary = summarize(rows, diagnostics, today, len(sql.encode("utf-8")), args.verbose)
        write_output(args.out, sql)
    except SyncError as exc:
        error = {"error": str(exc)}
        if args.verbose and exc.row_id is not None:
            error["id"] = exc.row_id
        print(json_text(error), file=sys.stderr)
        return 1
    except (OSError, ValueError, KeyError, TypeError, AttributeError, sqlite3.Error):
        # API 応答や入力パスを含み得る例外本文は公開ログに流さない。
        print(json_text({"error": "invalid_input_or_sqlite_or_io"}), file=sys.stderr)
        return 1
    print(json.dumps(summary, ensure_ascii=False, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
