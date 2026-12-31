#!/usr/bin/env python3
"""Catalog maintenance regression tests. Optional Miniflare uses the same cases."""
import contextlib
import io
import json
import os
from pathlib import Path
import select
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from test_d1_sync import fixture, rec, AIR, AIR_ED, LP, LP_ED, TODAY, STAMP, LATER

sys.path.insert(0, str(Path(__file__).resolve().parent / "db"))
import catalog_import
import catalog_source
import catalog_storage
import d1_remote
import d1_sync as sync
import run_d1_sync


def statements(sql):
    current = ""
    for line in sql.splitlines(keepends=True):
        current += line
        if sqlite3.complete_statement(current):
            yield current.strip()
            current = ""
    if current.strip():
        yield current.strip()


class LocalDB:
    def __init__(self):
        miniflare = os.environ.get("FESTIVALS_API_MINIFLARE")
        self.process = None
        if miniflare:
            script = """
import {pathToFileURL} from 'node:url';
import {createInterface} from 'node:readline';
const {Miniflare} = await import(pathToFileURL(process.argv[2]));
const mf = new Miniflare({
  modules:true, script:'export default { fetch: () => new Response() }',
  host:'127.0.0.1', d1Databases:{DB:'catalog-switch-local'},
});
try {
  const db = await mf.getD1Database('DB');
  for await (const line of createInterface({input:process.stdin})) {
    try {
      const sql = JSON.parse(line);
      const results = await db.batch(sql.map(statement => db.prepare(statement)));
      console.log(JSON.stringify({results:results[0].results}));
    } catch (error) {
      console.log(JSON.stringify({error:error.message}));
    }
  }
} finally {
  await mf.dispose();
}
"""
            self.runner = tempfile.TemporaryDirectory()
            runner_path = Path(self.runner.name) / "d1-test.mjs"
            runner_path.write_text(script, encoding="utf-8")
            self.process = subprocess.Popen(
                ["node", str(runner_path), str(Path(miniflare).resolve())],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8",
            )
        else:
            self.db = sqlite3.connect(":memory:")
            self.db.row_factory = sqlite3.Row
            self.db.execute("PRAGMA foreign_keys = ON")

    def close(self):
        if self.process:
            self.process.stdin.close()
            try:
                self.process.wait(timeout=20)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()
            finally:
                self.process.stdout.close()
                self.runner.cleanup()
        else:
            self.db.close()

    def migrate(self):
        for migration in sorted(sync.MIGRATION.parent.glob("*.sql")):
            sql = migration.read_text(encoding="utf-8")
            self.batch(list(statements(sql)))

    def batch(self, sql):
        if self.process:
            self.process.stdin.write(json.dumps(sql) + "\n")
            self.process.stdin.flush()
            if not select.select([self.process.stdout], [], [], 30)[0]:
                raise TimeoutError("local D1 test runner did not respond")
            output = self.process.stdout.readline()
            if not output:
                raise RuntimeError("local D1 test runner exited")
            result = json.loads(output)
            if "error" in result:
                raise sqlite3.IntegrityError(result["error"])
            return result["results"]
        with self.db:
            first = self.db.execute(sql[0]).fetchall()
            for stmt in sql[1:]:
                self.db.execute(stmt)
            return [dict(row) for row in first]

    def query(self, sql):
        return self.batch([sql])

    def execute(self, flag, value):
        try:
            if flag == "--file":
                self.batch(list(statements(Path(value).read_text(encoding="utf-8"))))
            else:
                self.query(value)
        except sqlite3.IntegrityError:
            raise sync.SyncError("d1_execute_failed") from None

    def source(self):
        return self.query("SELECT source FROM catalog_state")[0]["source"]


def inputs():
    site, festivals, editions = fixture()
    records = {"festivals": [row for row in festivals if row["id"] == "rec-main"],
               "editions": [row for row in editions if row["id"] == "rec-ed"]}
    site["articles"].extend([{"id": "linked", "festivalId": AIR}, {"id": "unlinked", "festivalId": "missing"}])
    return site, records


class WranglerTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = Path(directory.name)
        self.sql = root / "sync.sql"
        self.sql.write_text("SELECT 1;\n", encoding="utf-8")
        self.args_log = root / "args"
        npx = root / "npx"
        npx.write_text("""#!/bin/sh
printf '%s\\n' "$@" > "$FAKE_NPX_ARGS"
case " $* " in
  *" --file "*)
    printf '%s\\n' '├ Checking if file needs uploading' '🌀 Uploading sync.sql'
    printf '%s\\n' '[{"success":true}]'
    exit "${FAKE_NPX_EXIT:-0}"
    ;;
  *" --command "*)
    printf '%s\\n' '[{"success":true,"results":[{"source":"cms"}]}]'
    ;;
  *) exit 2 ;;
esac
""", encoding="utf-8")
        npx.chmod(0o755)
        fake_env = patch.dict(os.environ, {
            "PATH": str(root), "FAKE_NPX_ARGS": str(self.args_log), "FAKE_NPX_EXIT": "0",
        })
        fake_env.start()
        self.addCleanup(fake_env.stop)

    def test_file_accepts_progress_output_on_success(self):
        d1_remote.execute("--file", str(self.sql))
        self.assertNotIn("--json", self.args_log.read_text().splitlines())

    def test_file_rejects_nonzero_exit_with_progress_output(self):
        with patch.dict(os.environ, {"FAKE_NPX_EXIT": "1"}):
            with self.assertRaisesRegex(sync.SyncError, "^d1_execute_failed$"):
                d1_remote.execute("--file", str(self.sql))

    def test_command_reads_json(self):
        self.assertEqual(d1_remote.source(), "cms")
        self.assertIn("--json", self.args_log.read_text().splitlines())


class CatalogTests(unittest.TestCase):
    def setUp(self):
        self.db = self.new_db()
        self.site, self.records = inputs()
        rows, issues, _ = catalog_import.convert(self.records, TODAY)
        self.assertFalse(issues)
        self.db.batch(list(statements(catalog_import.make_sql(rows, STAMP))))

    def new_db(self):
        db = LocalDB()
        self.addCleanup(db.close)
        db.migrate()
        return db

    def cms(self):
        self.db.query("UPDATE catalog_state SET source='cms'")

    def published(self):
        return {table: self.db.query(f"SELECT * FROM {table} ORDER BY rowid")
                for table in (*sync.KEYS, "festivals_fts")}

    def test_invalid_or_unreadable_source_stops_before_preparation(self):
        bad_sources = (
            ([], "catalog_source_read_failed"),
            ([{"source": "unknown"}], "invalid_catalog_source"),
        )
        for result, reason in bad_sources:
            with self.subTest(reason=reason), \
                    patch.object(d1_remote, "query", return_value=result), \
                    patch.object(d1_remote, "execute") as execute, \
                    patch.object(sync.airtable_pipeline, "list_all") as airtable:
                read_site = unittest.mock.Mock()
                with self.assertRaisesRegex(sync.SyncError, reason):
                    run_d1_sync.run(d1_remote, read_site, "execute", "invalid", False)
                read_site.assert_not_called()
                airtable.assert_not_called()
                execute.assert_not_called()

    def test_airtable_parity_missing_article_and_source_guard(self):
        with patch.object(sync.airtable_pipeline, "list_all", side_effect=self.records.values()):
            result = run_d1_sync.run(self.db, lambda: self.site, "execute", "air", False)
        rows, _ = sync.convert(self.site, *self.records.values(), TODAY)
        self.assertEqual(result["counts"], sync.counts(rows))
        self.assertEqual(result["warnings"]["missing_article_parent"], 1)
        self.assertEqual(len(self.db.query("SELECT * FROM articles_links")), 2)
        before = self.published()
        sql = sync.make_sql(rows, {}, "stale", STAMP, LATER, source="airtable")
        self.cms()
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.batch(list(statements(sql)))
        self.assertEqual(self.published(), before)
        for article, error in (({"id": "linked", "festivalId": "other"}, "duplicate_article_link"),
                               ({"festivalId": AIR}, "missing_article_id")):
            with self.assertRaisesRegex(sync.SyncError, error):
                sync.convert(dict(self.site, articles=self.site["articles"] + [article]),
                             *self.records.values(), TODAY)

    def test_cms_without_token_replay_and_concurrent_edit(self):
        self.cms()
        with patch.dict(os.environ, clear=True), patch.object(sync.airtable_pipeline, "list_all") as air:
            preview = run_d1_sync.run(self.db, lambda: self.site, "dry-run", "preview", False)
            self.assertEqual(preview["counts"]["festivals"], 2)
            self.assertEqual(self.db.query("SELECT * FROM festivals"), [])
            execute = self.db.execute

            def edit_then_apply(flag, value):
                self.db.query("UPDATE catalog_festivals SET name='edited during sync' WHERE festival_id=" + sync.sql_value(AIR))
                execute(flag, value)

            with patch.object(self.db, "execute", side_effect=edit_then_apply):
                first = run_d1_sync.run(self.db, lambda: self.site, "execute", "cms1", False)
            self.assertEqual(first["counts"], preview["counts"])
            self.assertEqual(first["warnings"]["missing_article_parent"], 1)
            self.assertEqual(self.db.query("SELECT name FROM festivals WHERE owner='airtable'"),
                             [{"name": "edited during sync"}])
            second = run_d1_sync.run(self.db, lambda: self.site, "execute", "cms2", False)
            self.assertFalse(any(second["upserted"].values()))
            air.assert_not_called()
        before = self.published()
        rows, _, _ = sync.prepare(self.site, "cms", TODAY)
        sql = sync.make_sql(rows, {}, "stale", STAMP, LATER, source="cms")
        self.db.query("UPDATE catalog_state SET source='airtable'")
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.batch(list(statements(sql)))
        self.assertEqual(self.published(), before)

    def test_cms_visibility_and_exact_twenty_percent_shrink(self):
        self.cms()
        for suffix in ("skip", "merge", "delete"):
            self.db.query(f"""INSERT INTO catalog_festivals
                (festival_id,name,coverage_tier,airtable_record_id,updated_at)
                VALUES ('{suffix}','Example','directory','{suffix}','{STAMP}')""")
            self.db.query(f"""INSERT INTO catalog_editions
                (edition_id,festival_id,event_status,airtable_record_id,updated_at)
                VALUES ('{suffix}-2026','{suffix}','held','{suffix}','{STAMP}')""")
        run_d1_sync.run(self.db, lambda: self.site, "execute", "baseline", False)
        self.db.query("UPDATE catalog_festivals SET coverage_tier='skip' WHERE festival_id='skip'")
        before = self.published()
        with self.assertRaisesRegex(sync.SyncError, "shrink_festivals"):
            run_d1_sync.run(self.db, lambda: self.site, "dry-run", "shrink-preview", False)
        with self.assertRaisesRegex(sync.SyncError, "d1_execute_failed"):
            run_d1_sync.run(self.db, lambda: self.site, "execute", "shrink", False)
        self.assertEqual(self.published(), before)
        self.db.query(f"UPDATE catalog_festivals SET merged_into='{AIR}' WHERE festival_id='merge'")
        self.db.query("UPDATE catalog_festivals SET deleted_at='today' WHERE festival_id='delete'")
        # An LP festival takes over a catalog brand and a second LP edition takes its catalog ID.
        self.site["festivals"].append({"ID": AIR, "NAME": "LP takeover"})
        self.site["editions"].append({"EDITION_ID": "new-lp", "FESTIVAL_ID": AIR, "STATUS": "finished"})
        self.site["editions"].append({"EDITION_ID": "skip-2026", "FESTIVAL_ID": LP, "STATUS": "finished"})
        self.db.query(f"UPDATE catalog_festivals SET coverage_tier='directory' WHERE festival_id='skip'")
        run_d1_sync.run(self.db, lambda: self.site, "execute", "override", True)
        self.assertEqual(self.db.query("SELECT festival_id FROM festivals WHERE owner='airtable'"),
                         [{"festival_id": "skip"}])
        self.assertEqual(self.db.query("SELECT edition_id FROM editions WHERE owner='airtable'"), [])
        self.assertEqual(self.db.query("SELECT edition_id FROM editions WHERE owner='lp' ORDER BY edition_id"),
                         [{"edition_id": key} for key in ("new-lp", LP_ED, "skip-2026")])
        self.assertEqual(len(self.db.query("SELECT * FROM lineups")), 2)
        self.assertEqual(len(self.db.query("SELECT * FROM articles_links")), 2)
        self.assertFalse(self.db.query(f"SELECT * FROM editions WHERE edition_id='{AIR_ED}'"))

    def test_switch_blockers_archive_failure_and_cas(self):
        schema = {"tables": [{"name": name.title(), "fields": [{"name": col} for col in columns]}
                             for name, columns in catalog_import.KNOWN_COLUMNS.items()]}
        inbox = []
        archive = unittest.mock.Mock()
        with patch.object(catalog_source.airtable, "schema", return_value=schema), \
                patch.object(catalog_source.airtable, "list_all", side_effect=lambda name:
                             inbox if name == "Updates Inbox" else self.records[name.lower()]):
            for field, apply, undo in (
                ("mismatches", f"UPDATE catalog_festivals SET memo='different' WHERE festival_id='{AIR}'",
                 f"UPDATE catalog_festivals SET memo=NULL WHERE festival_id='{AIR}'"),
                ("extra", "INSERT INTO catalog_festivals (festival_id,name,coverage_tier,airtable_record_id,updated_at) "
                 "VALUES ('extra','Extra','skip','rec-extra','today')", "DELETE FROM catalog_festivals WHERE festival_id='extra'"),
                ("unprocessed", None, None),
            ):
                if apply:
                    self.db.query(apply)
                else:
                    inbox.append(rec("synthetic", review_status="approved"))
                output = io.StringIO()
                with contextlib.redirect_stdout(output), self.assertRaisesRegex(sync.SyncError, "catalog_cutover_blocked"):
                    catalog_source.switch(self.db, "cms", "execute", "gha-42", archive)
                self.assertEqual(json.loads(output.getvalue())[field], 1)
                self.assertEqual(self.db.source(), "airtable")
                if undo:
                    self.db.query(undo)
                else:
                    inbox.clear()
            with contextlib.redirect_stdout(io.StringIO()):
                catalog_source.switch(self.db, "cms", "dry-run", "gha-42", archive)
                self.assertEqual(self.db.source(), "airtable")
                catalog_source.switch(self.db, "cms", "execute", "gha-42", archive)
        archive.assert_not_called()
        self.assertEqual(self.db.query("SELECT source, changed_by FROM catalog_state"),
                         [{"source": "cms", "changed_by": "gha-42"}])
        self.db.query(f"""INSERT INTO catalog_changes (change_id,at,entity,entity_id,action,base_version)
            VALUES ('change','{STAMP}','festival','{AIR}','update',1)""")

        def fail_archive(rows):
            self.assertEqual(len(rows["catalog_changes"]), 1)
            self.assertEqual(rows["catalog_festivals"][0]["festival_id"], AIR)
            raise sync.SyncError("catalog_rollback_backup_failed")

        def concurrent_edit(_):
            self.db.query("UPDATE catalog_festivals SET memo='new edit'")

        with contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaisesRegex(sync.SyncError, "catalog_rollback_backup_failed"):
                catalog_source.switch(self.db, "airtable", "execute", "gha-43", fail_archive)
            self.assertEqual(self.db.source(), "cms")
            with self.assertRaisesRegex(sync.SyncError, "catalog_source_update_conflict"):
                catalog_source.switch(self.db, "airtable", "execute", "gha-43", concurrent_edit)
            self.assertEqual(self.db.source(), "cms")
            catalog_source.switch(self.db, "airtable", "execute", "gha-44", archive)
        archive.assert_called_once()
        self.assertEqual(self.db.source(), "airtable")

    def test_snapshot_pages_large_history_rows(self):
        before = json.dumps({"memo": "試験" * 600}, ensure_ascii=False)
        after = json.dumps({"memo": "更新" * 600}, ensure_ascii=False)
        self.db.query(f"""
            WITH RECURSIVE numbers(n) AS (
                VALUES (1) UNION ALL SELECT n + 1 FROM numbers WHERE n < 501
            )
            INSERT INTO catalog_changes
                (change_id, at, entity, entity_id, action, base_version, "before", "after")
            SELECT printf('change-%04d', n), '{STAMP}', 'edition', '{AIR_ED}',
                   'update', 1, {sync.sql_value(before)}, {sync.sql_value(after)}
            FROM numbers
        """)
        page_lengths = []

        def query(sql):
            rows = self.db.query(sql)
            if sql.startswith("SELECT * FROM catalog_changes"):
                page_lengths.append(len(rows))
            return rows

        changes = catalog_storage.snapshot(query)["tables"]["catalog_changes"]
        self.assertEqual(page_lengths, [500, 1])
        self.assertEqual(
            [(row["change_id"], row["before"], row["after"]) for row in changes],
            [(f"change-{n:04d}", before, after) for n in range(1, 502)],
        )

    def test_backup_round_trip_all_fields_and_concurrent_update(self):
        self.cms()
        self.db.query(f"UPDATE catalog_editions SET memo='private '' memo', lat=12.5 WHERE edition_id='{AIR_ED}'")
        self.db.query(f"""INSERT INTO catalog_changes (change_id,at,entity,entity_id,action,base_version,"before","after")
            VALUES ('change','{STAMP}','edition','{AIR_ED}','update',1,'{{}}','{{"lat":12.5}}')""")
        self.db.query(f"""INSERT INTO catalog_proposals
            (proposal_id,entity,entity_id,action,patch,base_version,created_at,status,note)
            VALUES ('proposal','edition','{AIR_ED}','update','{{}}',1,'{STAMP}','pending','試験')""")
        self.db.query("""INSERT INTO catalog_festivals (festival_id,name,coverage_tier,airtable_record_id,updated_at)
            VALUES ('extra','Extra','skip','rec-extra','today')""")
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        output = Path(directory.name) / "backup.json"
        with patch.object(catalog_storage, "PAGE_SIZE", 1):
            catalog_storage.backup_file(self.db.query, output)
        saved = json.loads(output.read_text(encoding="utf-8"))
        restored = self.new_db()
        sql = catalog_storage.restore_sql(saved)
        restored.batch(list(statements(sql)))
        self.assertEqual(catalog_storage.snapshot(restored.query)["tables"], saved["tables"])
        with self.assertRaises(sqlite3.IntegrityError):
            restored.batch(list(statements(sql)))

        def changing_query(sql):
            result = self.db.query(sql)
            if sql.startswith("SELECT * FROM catalog_editions"):
                self.db.query("UPDATE catalog_festivals SET memo='concurrent same-count edit'")
            return result

        with self.assertRaisesRegex(sync.SyncError, "catalog_changed_during_snapshot"):
            catalog_storage.backup_file(changing_query, output)
        self.assertEqual(json.loads(output.read_text(encoding="utf-8")), saved)


if __name__ == "__main__":
    unittest.main()
