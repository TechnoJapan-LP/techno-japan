"""Read and restore the complete catalog as a private, consistent snapshot."""
import argparse
import json
from pathlib import Path
import sqlite3

from d1_sync import SyncError, guard, identifiers, insert_batches, sql_value, write_output

ROOT = Path(__file__).resolve().parents[2]
TABLES = {
    "catalog_festivals": "festival_id",
    "catalog_editions": "edition_id",
    "catalog_changes": "change_id",
    "catalog_proposals": "proposal_id",
    "catalog_state": "id",
}
PAGE_SIZE = 100


def header(query):
    counts = ", ".join(f"(SELECT count(*) FROM {table}) AS {table}" for table in TABLES)
    row, = query(f"SELECT revision, {counts} FROM catalog_revision WHERE id = 1")
    if any(type(row[key]) is not int or row[key] < 0 for key in (*TABLES, "revision")):
        raise SyncError("catalog_snapshot_invalid_counts")
    if not row["catalog_festivals"] or not row["catalog_editions"] or row["catalog_state"] != 1:
        raise SyncError("catalog_snapshot_empty")
    return row


def snapshot(query):
    before = header(query)
    tables = {}
    for table, key in TABLES.items():
        rows = []
        cursor = None
        while len(rows) < before[table]:
            where = "" if cursor is None else f'WHERE "{key}" > {sql_value(cursor)}'
            page = query(f'SELECT * FROM {table} {where} ORDER BY "{key}" LIMIT {PAGE_SIZE}')
            if not page:
                break
            rows.extend(page)
            cursor = page[-1][key]
        if len(rows) != before[table] or len({row[key] for row in rows}) != len(rows):
            raise SyncError("catalog_snapshot_count_mismatch")
        tables[table] = rows
    if header(query) != before:
        raise SyncError("catalog_changed_during_snapshot")
    state = tables["catalog_state"][0]
    if state["id"] != 1 or state["source"] not in ("airtable", "cms"):
        raise SyncError("invalid_catalog_source")
    return {"revision": before["revision"], "tables": tables}


def backup_file(query, path):
    data = snapshot(query)
    write_output(path, json.dumps(data, ensure_ascii=False, indent=2) + "\n")
    return {table: len(rows) for table, rows in data["tables"].items()}


def restore_sql(backup):
    tables = backup["tables"]
    if set(tables) != set(TABLES) or not tables["catalog_festivals"] or not tables["catalog_editions"]:
        raise SyncError("catalog_backup_invalid_tables")
    state, = tables["catalog_state"]
    if state["id"] != 1 or state["source"] not in ("airtable", "cms"):
        raise SyncError("invalid_catalog_source")
    # Migrations create the default state row. Refuse a target with any catalog data
    # or one whose source has already been selected.
    statements = [guard(
        " AND ".join(f"NOT EXISTS (SELECT 1 FROM {table})" for table in TABLES if table != "catalog_state")
        + " AND EXISTS (SELECT 1 FROM catalog_state WHERE id = 1 AND source = 'airtable' "
          "AND changed_at IS NULL AND changed_by IS NULL)"
    ), "DELETE FROM catalog_state;"]
    with sqlite3.connect(":memory:") as schema:
        for migration in sorted((ROOT / "migrations").glob("*.sql")):
            schema.executescript(migration.read_text(encoding="utf-8"))
        for table in TABLES:
            columns = [column[1] for column in schema.execute(f"PRAGMA table_info({table})")]
            if any(set(row) != set(columns) for row in tables[table]):
                raise SyncError("catalog_backup_invalid_columns")
            statements.extend(insert_batches(
                f"INSERT INTO {table} ({identifiers(columns)}) VALUES ",
                ([sql_value(row[column]) for column in columns] for row in tables[table]),
            ))
    return "\n".join(statements) + "\n"


def main():
    import d1_remote

    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    backup = commands.add_parser("backup")
    backup.add_argument("--out", required=True, type=Path)
    restore = commands.add_parser("restore-sql")
    restore.add_argument("--input", required=True, type=Path)
    restore.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    try:
        if args.command == "backup":
            print(json.dumps(backup_file(d1_remote.query, args.out)))
        else:
            data = json.loads(args.input.read_text(encoding="utf-8"))
            write_output(args.out, restore_sql(data))
    except (SyncError, KeyError, TypeError, ValueError, OSError, sqlite3.Error) as error:
        reason = str(error) if isinstance(error, SyncError) else "catalog_storage_failed"
        raise SystemExit(reason) from None


if __name__ == "__main__":
    main()
