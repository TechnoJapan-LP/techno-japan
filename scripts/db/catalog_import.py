#!/usr/bin/env python3
"""Read Airtable and verify a catalog import locally before generating D1 SQL."""
import argparse
from collections import Counter
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import re
import sqlite3
import tempfile

import airtable_pipeline
import d1_sync as sync

ROOT = Path(__file__).resolve().parents[2]
FESTIVAL_NOTES = (
    "notes", "on_site", "features", "genre_raw", "last_date_start", "last_date_end",
    "last_date_start_legacy", "last_date_end_legacy", "date_precision", "date_raw",
    "needs_review", "source_tab", "confidence", "ticket_url", "site_managed", "verification_log",
)
EDITION_NOTES = ("year", "date_start", "date_end", "edition_status", "source_tab")
KEYS = {"festivals":"festival_id", "editions":"edition_id"}

# Declared source columns. Guard against silently dropping a newly added column.
KNOWN_COLUMNS = {
    "festivals": {
        *FESTIVAL_NOTES, "Name", "festival_id", "coverage_tier", "country", "region",
        "city_region", "genres", "brand_status", "instagram", "official_url", "last_checked",
        "last_verified_at", "last_source_url", "Editions", "Updates Inbox", "id_ok",
        "skip_reason", "merged_into",
    },
    "editions": {
        *EDITION_NOTES, "edition_id", "Festival", "date_precision", "confidence", "id_ok",
        "date_start_d", "date_end_d", "city", "country", "location", "source_url",
        "event_status", "ticket_status",
    },
}


def notes(fields, columns):
    values = {key: fields[key] for key in columns if key in fields and fields[key] not in (None, "")}
    return sync.json_text(values) if values else None


def convert(records, today):
    parents = {}
    issues = Counter()
    excluded = Counter()
    excluded_parents = {}
    rows = {kind: [] for kind in KEYS}
    diagnostics = sync.Diagnostics()
    for kind, key in KEYS.items():
        ids = set()
        for record in records[kind]:
            fields = sync.fields_of(record)
            row_id = sync.clean(fields.get(key))
            if kind == "festivals" and row_id is None:
                excluded_parents[record["id"]] = "missing_id"
                excluded["missing_id"] += 1
                continue
            if not isinstance(row_id, str) or not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", row_id):
                issues[f"{kind}_invalid_id"] += 1
                continue
            if row_id in ids:
                issues[f"{kind}_duplicate_id"] += 1
                continue
            ids.add(row_id)
            if kind == "festivals":
                if fields.get("coverage_tier") == "editorial":
                    excluded_parents[record["id"]] = "editorial"
                    excluded["editorial"] += 1
                    continue
                if fields.get("coverage_tier") not in ("directory", "skip"):
                    issues["festivals_unsupported_tier"] += 1
                    continue
                if not sync.clean(fields.get("Name")):
                    issues["festivals_missing_name"] += 1
                    continue
                parents[record["id"]] = row_id
                row = sync.festival(fields, row_id, "airtable", diagnostics, record["id"])
                del row["source_record_id"]
                row.update(
                    skip_reason=sync.clean(fields.get("skip_reason")),
                    merged_into=sync.clean(fields.get("merged_into")),
                    last_source_url=sync.clean(fields.get("last_source_url")),
                    notes=notes(fields, FESTIVAL_NOTES),
                )
            else:
                links = fields.get("Festival")
                if isinstance(links, list) and len(links) == 1 and links[0] in excluded_parents:
                    excluded[excluded_parents[links[0]]] += 1
                    continue
                if not isinstance(links, list) or len(links) != 1 or links[0] not in parents:
                    issues["editions_unresolved_parent"] += 1
                    continue
                row = sync.edition(fields, row_id, parents[links[0]], "airtable", today, diagnostics)
                confidence = fields.get("confidence")
                row.update(
                    confidence=None if confidence is None else str(confidence),
                    notes=notes(fields, EDITION_NOTES),
                )
            del row["owner"]
            row["airtable_record_id"] = record["id"]
            rows[kind].append(row)
        if not records[kind]:
            issues[f"{kind}_empty_input"] += 1
    return rows, issues, excluded


def make_sql(rows, at):
    airtable = "(SELECT source FROM catalog_state WHERE id = 1) = 'airtable'"
    statements = [
        "INSERT INTO sync_runs (run_id) "
        f"SELECT 'catalog-import' WHERE NOT COALESCE({airtable}, 0) "
        "ON CONFLICT (run_id) DO NOTHING;"
    ]
    for kind, key in KEYS.items():
        table = f"catalog_{kind}"
        if not rows[kind]:
            continue
        fields = list(rows[kind][0])
        columns = sync.identifiers(fields + ["updated_at", "updated_by"])
        changed = [f'"{field}"' for field in fields if field != key]
        predicate = " OR ".join(f"{table}.{field} IS NOT excluded.{field}" for field in changed)
        update = ", ".join(f"{field} = excluded.{field}" for field in changed + ["updated_at", "updated_by"])
        suffix = (f' ON CONFLICT ("{key}") DO UPDATE SET {update}, version = {table}.version + 1'
                  f" WHERE {airtable} AND {table}.deleted_at IS NULL AND ({predicate})")
        statements.extend(sync.insert_batches(
            f"INSERT INTO {table} ({columns}) SELECT * FROM (VALUES ",
            ([sync.sql_value(row[field]) for field in fields] + [sync.sql_value(at), "'airtable-import'"]
             for row in rows[kind]),
            f") WHERE {airtable}" + suffix,
        ))

    timestamp = sync.sql_value(at)
    statements.append(f"""INSERT INTO sync_runs (run_id, started_at, finished_at, source)
        SELECT 'catalog-import', {timestamp}, {timestamp}, 'catalog'
        WHERE {airtable} AND (
            EXISTS (SELECT 1 FROM catalog_festivals WHERE updated_at = {timestamp})
            OR EXISTS (SELECT 1 FROM catalog_editions WHERE updated_at = {timestamp})
        )
        ON CONFLICT (run_id) DO UPDATE SET started_at = excluded.started_at,
            finished_at = excluded.finished_at WHERE {airtable};""")
    return "\n".join(statements) + "\n"


def verify(site, records, rows, at, today):
    current, _ = sync.convert(site, records["festivals"], records["editions"], today)
    with sqlite3.connect(":memory:") as db:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys = ON")
        for migration in sorted((ROOT / "migrations").glob("*.sql")):
            db.executescript(migration.read_text(encoding="utf-8"))

        # Compare to the rows written by the unchanged daily sync from the same snapshot.
        db.executescript(sync.make_sql(current, sync.counts(current), "baseline", at, at))
        public_before = {
            table: db.execute(f"SELECT * FROM {table} ORDER BY rowid").fetchall()
            for table in ("festivals", "editions", "lineups", "articles_links", "festivals_fts")
        }
        db.executescript(make_sql(rows, at))
        changes_before = db.total_changes
        later = (datetime.fromisoformat(at) + timedelta(seconds=1)).isoformat()
        db.executescript(make_sql(rows, later))
        replay_changes = db.total_changes - changes_before

        lp_ids = {row["festival_id"] for row in current["festivals"] if row["owner"] == "lp"}
        lp_editions = {row["edition_id"] for row in current["editions"] if row["owner"] == "lp"}
        managed = {
            sync.clean(fields.get("festival_id"))
            for fields in map(sync.fields_of, records["festivals"]) if fields.get("site_managed") is True
        }
        editorial_ids = {
            sync.clean(fields.get("festival_id"))
            for fields in map(sync.fields_of, records["festivals"])
            if fields.get("coverage_tier") == "editorial"
        }
        field_mismatches = 0
        public_mismatches = 0
        allowed_parents = set()
        for kind, key in KEYS.items():
            expected = {row[key]: row for row in rows[kind]}
            stored = {row[key]: dict(row) for row in db.execute(f"SELECT * FROM catalog_{kind}")}
            field_mismatches += len(stored.keys() ^ expected.keys())
            for row_id in stored.keys() & expected.keys():
                row = expected[row_id] | {
                    "version":1, "updated_at":at, "updated_by":"airtable-import", "deleted_at":None,
                }
                field_mismatches += sum(stored[row_id].get(field) != value for field, value in row.items())
            projected_rows = db.execute(f"SELECT * FROM catalog_public_{kind}")
            if kind == "festivals":
                projected = {row[key]: dict(row) for row in projected_rows if row[key] not in lp_ids | managed}
                allowed_parents = projected.keys()
            else:
                projected = {row[key]: dict(row) for row in projected_rows
                             if row[key] not in lp_editions and row["festival_id"] in allowed_parents}
            baseline = {
                row[key]: dict(row, updated_at=at) for row in current[kind]
                if row["owner"] == "airtable" and row["festival_id"] not in editorial_ids
            }
            public_mismatches += sum(projected.get(k) != baseline.get(k) for k in projected.keys() | baseline.keys())
        daily_mismatches = sum(
            db.execute(f"SELECT * FROM {table} ORDER BY rowid").fetchall() != expected
            for table, expected in public_before.items()
        )
        return dict(field_mismatches=field_mismatches, public_mismatches=public_mismatches,
                    daily_mismatches=daily_mismatches, replay_changes=replay_changes)


def private_file(path, content):
    path = path.absolute()
    if path.resolve().is_relative_to(ROOT):
        raise ValueError("private_output_inside_repository")
    # Replace atomically with a private file, including when an output already exists.
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, encoding="utf-8", delete=False) as stream:
        try:
            stream.write(content)
            stream.close()
            os.replace(stream.name, path)
        finally:
            Path(stream.name).unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--site", required=True, type=Path)
    parser.add_argument("--private-report", required=True, type=Path)
    parser.add_argument("--sql-out", type=Path, help="Generate SQL only after all checks pass")
    parser.add_argument("--token-file", type=Path, default=ROOT / "data/migration/.airtable_token")
    args = parser.parse_args()
    try:
        if not os.environ.get("AIRTABLE_TOKEN"):
            os.environ["AIRTABLE_TOKEN"] = args.token_file.read_text(encoding="utf-8").strip()
        site = json.loads(args.site.read_text(encoding="utf-8"))
        schema = {table["name"]: [field["name"] for field in table["fields"]]
                  for table in airtable_pipeline.schema()["tables"]}
        records = {kind: airtable_pipeline.list_all(kind.title()) for kind in KEYS}
        lp_ids = {sync.clean(row.get("ID")) for row in site["festivals"]}
        source = [sync.fields_of(record) for record in records["festivals"]]
        overlapping = sorted({sync.clean(row.get("festival_id")) for row in source} & lp_ids)
        unlisted = [
            {"festival_id": sync.clean(fields.get("festival_id")), "airtable_record_id": record["id"]}
            for record, fields in zip(records["festivals"], source)
            if fields.get("site_managed") is True and sync.clean(fields.get("festival_id")) not in lp_ids
        ]
        private_file(args.private_report, json.dumps({
            "columns":{kind: schema[kind.title()] for kind in KEYS},
            "overlapping_lp_ids":overlapping, "site_managed_without_lp":unlisted,
        }, ensure_ascii=False, indent=2))
        at = datetime.now(timezone.utc)
        today = at.astimezone(sync.JST).date().isoformat()
        rows, blockers, excluded = convert(records, today)
        for kind, known in KNOWN_COLUMNS.items():
            unknown = {name.lstrip("\ufeff") for name in schema[kind.title()]} - known
            if unknown:
                blockers[f"{kind}_unknown_source_columns"] = len(unknown)
        summary = {kind:len(items) for kind, items in records.items()} | {
            "skip":sum(row.get("coverage_tier") == "skip" for row in source),
            "overlapping_lp":len(overlapping), "site_managed_without_lp":len(unlisted),
            "import_candidates":{kind:len(items) for kind, items in rows.items()},
            "excluded":dict(excluded),
            "blockers":dict(blockers),
        }
        if not blockers:
            checks = verify(site, records, rows, at.isoformat(), today)
            summary.update(checks)
            if not any(checks.values()) and args.sql_out:
                private_file(args.sql_out, make_sql(rows, at.isoformat()))
        print(json.dumps(summary, sort_keys=True))
        return int(bool(blockers) or any(summary.get(key, 0) for key in (
            "field_mismatches", "public_mismatches", "daily_mismatches", "replay_changes",
        )))
    except sync.SyncError as exc:
        code = str(exc)
        print(json.dumps({"error": code if re.fullmatch(r"[a-z_]+", code) else "invalid_input"}))
        return 1
    except (Exception, SystemExit):
        print('{"error":"catalog_input_read_or_verification_failed"}')
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
