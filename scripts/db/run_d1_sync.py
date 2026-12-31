"""Run daily synchronization against the selected catalog source."""
import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import subprocess
import tempfile

import d1_remote
import d1_sync as sync


def run(db, read_site, mode, run_id, allow_shrink):
    source = db.source()
    started = datetime.now(timezone.utc)
    try:
        site = read_site()
        today = started.astimezone(sync.JST).date().isoformat()
        rows, rows_in, diagnostics = sync.prepare(site, source, today)
        previous = {}
        if (source, mode) in {("airtable", "execute"), ("cms", "dry-run")}:
            previous, = db.query(sync.table_counts())
        if source == "cms" and mode == "dry-run":
            expected, = db.query(sync.cms_preview(rows))
            if expected.pop("source") != source:
                raise sync.SyncError("catalog_source_changed")
            missing = len(rows["articles_links"]) - expected["articles_links"]
            sync.check_shrink(expected, previous, allow_shrink, inclusive=True)
            return {"counts": expected, "warnings": {"missing_article_parent": missing}}
        if source == "airtable":
            expected = sync.counts(rows)
            sync.check_shrink(expected, previous, allow_shrink)

        start = started.isoformat()
        finish = datetime.now(timezone.utc).isoformat()
        sql = sync.make_sql(rows, rows_in, run_id, start, finish,
                            source=source, allow_shrink=allow_shrink)
        if mode == "dry-run":
            sync.dry_run(rows, rows_in, sql, start, finish, source=source)
        else:
            with tempfile.TemporaryDirectory() as temporary:
                path = Path(temporary) / "sync.sql"
                sync.write_output(path, sql)
                db.execute("--file", str(path))
            if source == "cms":
                result, = db.query(
                    "SELECT rows_in, rows_upserted FROM sync_runs WHERE run_id = "
                    + sync.sql_value(run_id)
                )
                applied = json.loads(result["rows_in"])
                diagnostics.warnings["missing_article_parent"] = applied["missing_article_parent"]
                return {"counts": applied["counts"], "upserted": json.loads(result["rows_upserted"]),
                        "warnings": diagnostics.warnings}
            actual, = db.query(sync.table_counts())
            if actual != expected:
                raise sync.SyncError("count_mismatch")
        return sync.summarize(rows, diagnostics, today, len(sql.encode("utf-8")))
    except (sync.SyncError, OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
        reason = str(error) if isinstance(error, sync.SyncError) else "sync_prepare_or_verify_failed"
        if mode == "execute":
            try:
                db.execute("--command", sync.failure_sql(run_id, [reason]))
            except sync.SyncError:
                print("sync_failure_log_failed")
        raise sync.SyncError(reason) from None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", required=True, choices=("execute", "dry-run"))
    parser.add_argument("--run-id", required=True)
    parser.add_argument("--allow-shrink", action="store_true")
    args = parser.parse_args()

    def read_site():
        return json.loads(subprocess.check_output(
            ["node", "scripts/db/export_site_d1.mjs"], stderr=subprocess.PIPE, timeout=60,
        ))

    try:
        print(sync.json_text(run(d1_remote, read_site, args.mode, args.run_id, args.allow_shrink)))
    except sync.SyncError as error:
        raise SystemExit(str(error)) from None


if __name__ == "__main__":
    main()
