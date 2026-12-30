"""Verify a catalog cutover or archive CMS edits before returning to Airtable."""
import argparse
from collections import Counter
import csv
from datetime import datetime, timezone
import json
from pathlib import Path
import os
import re
import subprocess

import airtable_pipeline as airtable
import catalog_import
import catalog_storage
import d1_remote
from d1_sync import JST, SyncError, fields_of, sql_value


def check_airtable(tables, today):
    schema = {table["name"]: [field["name"] for field in table["fields"]]
              for table in airtable.schema()["tables"]}
    records = {kind: airtable.list_all(kind.title()) for kind in catalog_import.KEYS}
    expected, issues, _ = catalog_import.convert(records, today)
    for kind, known in catalog_import.KNOWN_COLUMNS.items():
        unknown = {name.lstrip("\ufeff") for name in schema[kind.title()]} - known
        if unknown:
            issues[f"{kind}_unknown_source_columns"] = len(unknown)
    pending = sum(fields_of(row).get("review_status") in {"pending", "approved"}
                  for row in airtable.list_all("Updates Inbox"))
    result = Counter(mismatches=0, extra=0, missing=0, unprocessed=pending,
                     invalid_airtable=sum(issues.values()))
    for kind, key in catalog_import.KEYS.items():
        stored = {row[key]: row for row in tables[f"catalog_{kind}"]}
        for row in expected[kind]:
            current = stored.pop(row[key], None)
            if current is None:
                result["missing"] += 1
                continue
            # Compare all import fields plus the CMS-only content that must be empty
            # for the Airtable snapshot to represent the catalog.
            expected_row = row | {"memo": None, "deleted_at": None}
            if any(current[column] != value for column, value in expected_row.items()):
                result["mismatches"] += 1
        result["extra"] += len(stored)
    return dict(result)


def rollback_rows(tables):
    changes = tables["catalog_changes"]
    touched = {"festival": set(), "edition": set()}
    for row in changes:
        if row["action"] != "import":
            touched[row["entity"]].add(row["entity_id"])
    export = {"catalog_changes": changes}
    for entity, ids in touched.items():
        table = f"catalog_{entity}s"
        key = catalog_storage.TABLES[table]
        export[table] = [row for row in tables[table] if row[key] in ids]
        if len(export[table]) != len(ids):
            raise SyncError("rollback_changed_rows_missing")
    return export


def archive(repo, run_id, data):
    def git(*args):
        return subprocess.run(["git", "-C", str(repo), *args], check=True,
                              capture_output=True, text=True, timeout=120).stdout.strip()

    def gh(*args):
        return subprocess.run(["gh", *args], check=True, capture_output=True, text=True,
                              timeout=30).stdout.strip()

    expected = "TechnoJapan-LP/techno-japan-backups"
    if (gh("repo", "view", expected, "--json", "isPrivate", "--jq", ".isPrivate") != "true"
            or git("remote", "get-url", "--push", "origin").rstrip("/") not in
            (f"https://github.com/{expected}", f"https://github.com/{expected}.git")):
        raise SyncError("backup_repository_not_private")
    directory = repo / "catalog-rollbacks" / run_id
    directory.mkdir(parents=True, exist_ok=False)
    for table, rows in data.items():
        columns = list(rows[0]) if rows else []
        if not columns:
            with catalog_storage.sqlite3.connect(":memory:") as db:
                sql = (catalog_storage.ROOT / "migrations/0003_catalog.sql").read_text(encoding="utf-8")
                db.executescript(sql)
                db.executescript((catalog_storage.ROOT / "migrations/0004_catalog_editing.sql")
                                 .read_text(encoding="utf-8"))
                columns = [row[1] for row in db.execute(f"PRAGMA table_info({table})")]
        with (directory / f"{table}.json").open("w", encoding="utf-8") as stream:
            json.dump(rows, stream, ensure_ascii=False, indent=2)
            stream.write("\n")
        with (directory / f"{table}.csv").open("w", encoding="utf-8", newline="") as stream:
            writer = csv.DictWriter(stream, fieldnames=columns)
            writer.writeheader()
            writer.writerows(rows)
    git("add", "--", str(directory.relative_to(repo)))
    git("-c", "user.name=github-actions[bot]", "-c",
        "user.email=github-actions[bot]@users.noreply.github.com", "commit", "-m", f"catalog rollback {run_id}")
    git("push", "origin", "HEAD:refs/heads/main")


def switch(db, target, mode, actor, archive_changes, compare=check_airtable):
    expected = "airtable" if target == "cms" else "cms"
    if db.source() != expected:
        raise SyncError("unexpected_catalog_source")
    backup = catalog_storage.snapshot(db.query)
    tables = backup["tables"]
    if tables["catalog_state"][0]["source"] != expected:
        raise SyncError("unexpected_catalog_source")
    if target == "cms":
        checks = compare(tables, datetime.now(JST).date().isoformat())
        print(json.dumps(checks, sort_keys=True))
        if any(checks.values()):
            raise SyncError("catalog_cutover_blocked")
    else:
        records = rollback_rows(tables)
        print(json.dumps({table: len(rows) for table, rows in records.items()}, sort_keys=True))
        if mode == "execute":
            archive_changes(records)
    if mode == "dry-run":
        return

    changed_at = datetime.now(timezone.utc).isoformat()
    changed = db.query(f"""UPDATE catalog_state
        SET source = {sql_value(target)}, changed_at = {sql_value(changed_at)},
            changed_by = {sql_value(actor)}
        WHERE id = 1 AND source = {sql_value(expected)}
          AND (SELECT revision FROM catalog_revision WHERE id = 1) = {backup['revision']}
        RETURNING id""")
    if changed != [{"id": 1}]:
        raise SyncError("catalog_source_update_conflict")
    state, = db.query("SELECT source, changed_at, changed_by FROM catalog_state WHERE id = 1")
    if state != {"source": target, "changed_at": changed_at, "changed_by": actor}:
        raise SyncError("catalog_source_verification_failed")
    print("catalog_source_switched")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", required=True, choices=("cms", "airtable"))
    parser.add_argument("--mode", choices=("dry-run", "execute"), default="dry-run")
    parser.add_argument("--backup-repo", type=Path)
    args = parser.parse_args()
    try:
        run = os.environ.get("GITHUB_RUN_ID", "")
        attempt = os.environ.get("GITHUB_RUN_ATTEMPT", "")
        if not re.fullmatch(r"[0-9]+", run) or not re.fullmatch(r"[0-9]+", attempt):
            raise SyncError("catalog_run_id_invalid")

        def archive_changes(data):
            try:
                if args.backup_repo is None:
                    raise SyncError("backup_checkout_missing")
                archive(args.backup_repo, f"gha-{run}-{attempt}", data)
            except (OSError, subprocess.SubprocessError):
                raise SyncError("catalog_rollback_backup_failed") from None

        switch(d1_remote, args.target, args.mode, f"gha-{run}", archive_changes)
    except (Exception, SystemExit) as error:
        code = str(error) if isinstance(error, SyncError) else "catalog_source_check_failed"
        raise SystemExit(code) from None


if __name__ == "__main__":
    main()
