#!/usr/bin/env python3
"""D1 のコピー SQL をネットワークなしで検証する。"""
import contextlib
import copy
import io
import json
from pathlib import Path
import sqlite3
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from db import d1_sync as sync

TODAY = "2026-12-22"
STAMP = "2026-12-21T16:00:00+00:00"
LATER = "2026-12-22T16:00:00+00:00"
LP = "private-lp"
AIR = "private-air"
LP_ED = "private-lp-edition"
AIR_ED = "private-air-edition"
NAME = "東京音楽祭 '夜'\n次の行\0末尾"


def rec(record_id, **fields):
    return {"id": record_id, "fields": fields}


def fixture():
    site = {
        "festivals": [{
            "ID": LP, "NAME": NAME, "name_ja": "東京音楽祭", "name_en": "Tokyo Music",
            "COUNTRY": "JP", "CITY": "東京", "TYPE": "outdoor",
            "GENRE": "TECHNO, house・ambient·dub、hard techno / minimal",
            "URL": "https://example.org", "INSTAGRAM": "ftp://invalid.example",
        }],
        "editions": [{
            "EDITION_ID": LP_ED, "FESTIVAL_ID": LP, "STATUS": "on-sale",
            "DATE_START": TODAY, "DATE_END": "2026-12-23", "LOCATION": "Park",
            "LOCATION_JA": "公園", "PREF": "東京", "LAT": "0", "LNG": "139",
            "TICKETURL": "https://example.org/ticket",
        }],
        "lineups": [
            {"EDITION_ID": LP_ED, "SORT": "10", "ARTIST_ID": "artist", "ACT_LABEL": "後"},
            {"EDITION_ID": LP_ED, "SORT": "2", "ACT_LABEL": "先", "SET_TYPE": "live",
             "STAGE": "A", "DAY": TODAY, "START": "10:00", "END": "12:00", "PROGRAM_ID": "p1"},
        ],
        "articles": [{"id": "article", "festivalId": LP}, {"id": "no-link", "festivalId": None}],
    }
    fests = [
        rec("rec-main", festival_id=AIR, **{"\ufeffName": "Private Air"}, country="DE",
            region="Europe", city_region="Berlin", genres=["DEEP TECHNO", "PSYTRANCE", "TECHNO", "PSYCHEDELIC", "LIVE", "LIVE"], brand_status="active",
            official_url="https://example.net", instagram="", coverage_tier="directory",
            last_checked="2026-12-01"),
        rec("rec-site", festival_id="site", Name="Site", site_managed=True),
        rec("rec-lp", festival_id=LP, Name="Overlap"),
        rec("rec-skip", festival_id="skip", Name="Skipped", coverage_tier="skip"),
        rec("rec-merge", festival_id="merged", Name="Merged", merged_into=["rec-main"]),
        rec("rec-noid", Name="No ID"),
        rec("rec-noname", festival_id="no-name", Name=" "),
    ]
    editions = [
        rec("rec-ed", **{"\ufeffedition_id": AIR_ED}, Festival=["rec-main"],
            date_start_d="2024-02-29", date_end_d="2024-02-28", date_precision="month-only",
            date_start="2028-05-01", date_end="2028-05-03", edition_status="held",
            event_status="scheduled", ticket_status="announced", country="DE",
            city="Berlin", location="Club", source_url="javascript:invalid()"),
        rec("rec-ed-lp", edition_id=LP_ED, Festival=["rec-main"]),
        rec("rec-ed-nolink", edition_id="no-link", Festival=[]),
        rec("rec-ed-links", edition_id="multi-link", Festival=["rec-main", "rec-skip"]),
        rec("rec-ed-noid", Festival=["rec-main"]),
    ]
    editions.extend(rec(f"rec-excluded-{i}", edition_id=f"excluded-{i}", Festival=[fest["id"]])
                    for i, fest in enumerate(fests[1:]))
    return site, fests, editions


class ConversionTests(unittest.TestCase):
    def test_owners_exclusions_and_columns(self):
        rows, diag = sync.convert(*fixture(), TODAY)
        self.assertEqual(sync.counts(rows), {"festivals": 2, "editions": 2, "lineups": 2, "articles_links": 1})
        self.assertEqual(diag.excluded, {
            "site_managed": 1, "lp_festival_id": 1, "skip_tier": 1, "merged": 1,
            "missing_festival_id": 1, "missing_name": 1, "lp_edition_id": 1,
            "edition_link_count": 2, "missing_edition_id": 1, "excluded_festival_edition": 6,
        })
        lp, air = rows["festivals"]
        self.assertEqual((lp["owner"], lp["coverage_tier"], lp["brand_status"]), ("lp", "editorial", None))
        self.assertEqual(json.loads(lp["aliases"]), ["Tokyo Music"])
        self.assertEqual(json.loads(lp["genres"]), ["TECHNO", "house", "ambient", "dub", "hard techno", "minimal"])
        self.assertEqual(json.loads(lp["genre_groups"]), ["TECHNO", "house", "ambient", "dub", "minimal"])
        self.assertEqual(json.loads(air["genre_groups"]), ["TECHNO", "PSYCHEDELIC", "LIVE"])
        self.assertEqual((air["owner"], air["name"], air["city"], air["source_record_id"],
                          air["last_verified_at"], air["brand_status"], air["genres"], air["name_ja"]),
                         ("airtable", "Private Air", "Berlin", "rec-main",
                          "2026-12-01", "active", '["DEEP TECHNO","PSYTRANCE","TECHNO","PSYCHEDELIC","LIVE","LIVE"]', None))
        edition, remote = rows["editions"]
        self.assertEqual((edition["country"], edition["edition_no"], edition["source_url"],
                          edition["lat"], edition["lng"], edition["ticket_status"], edition["date_precision"]),
                         (None, None, None, 0.0, 139.0, "on-sale", "day"))
        self.assertEqual((remote["date_start"], remote["date_end"], remote["event_status"],
                          remote["date_precision"], remote["ticket_status"], remote["source_url"]),
                         ("2024-02-29", "2024-02-28", "scheduled", "month", "announced", None))
        self.assertEqual(diag.warnings, {"invalid_instagram": 1, "end_before_start": 1,
                                         "airtable_past_scheduled": 1, "invalid_source_url": 1})
        self.assertEqual([(r["seq"], r["sort"]) for r in rows["lineups"]], [(1, 2), (2, 10)])
        self.assertEqual(rows["lineups"][0]["program_id"], "p1")
        self.assertEqual(rows["articles_links"], [{"article_id": "article", "festival_id": LP, "edition_id": None}])
        summary = sync.summarize(rows, diag, TODAY, 100)
        self.assertEqual(summary["upcoming"], 1)
        self.assertEqual(summary["upcoming_excluded"], {"past_start": 1})

    def test_status_dates_and_precision(self):
        for status, start, end, event, ticket in (
            ("finished", TODAY, None, "held", None),
            ("cancelled", TODAY, None, "cancelled", None),
            ("announced", "2026-12-21", TODAY, "scheduled", "announced"),
            ("soldout", "2026-12-21", None, "unknown", None),
            ("soldout", TODAY, None, "scheduled", "soldout"),
            ("announced", "2026-02-29", None, "unknown", None),
            ("", TODAY, None, "unknown", None),
            ("new", TODAY, None, "unknown", None),
        ):
            with self.subTest(status=status, start=start, end=end):
                diag = sync.Diagnostics()
                row = sync.edition({"STATUS": status, "DATE_START": start, "DATE_END": end},
                                   LP_ED, LP, "lp", TODAY, diag)
                self.assertEqual((row["event_status"], row["ticket_status"]), (event, ticket))
                self.assertEqual(row["date_precision"], None if start == "2026-02-29" else "day")
                self.assertEqual(diag.warnings["lp_unknown_status"], int(status in ("", "new")))
                self.assertEqual(diag.warnings["invalid_date_start"], int(start == "2026-02-29"))

        for precision, start, expected, inferred in (
            ("confirmed", TODAY, "day", 0), ("month-only", TODAY, "month", 0),
            ("", TODAY, "day", 1), ("", None, None, 0),
        ):
            diag = sync.Diagnostics()
            row = sync.edition({"date_precision": precision, "date_start_d": start,
                                "date_start": TODAY, "date_end": TODAY, "edition_status": "held"},
                               AIR_ED, AIR, "airtable", TODAY, diag)
            self.assertEqual((row["date_start"], row["date_end"], row["event_status"], row["date_precision"]),
                             (start, None, "unknown", expected))
            self.assertEqual(diag.warnings["airtable_inferred_day"], inferred)
            self.assertEqual(diag.warnings["airtable_unknown_status"], 1)

    def test_invalid_inputs(self):
        for mutate, code in (
            (lambda s, f, e: s["festivals"].clear(), "empty_lp_festivals"),
            (lambda s, f, e: s["editions"].clear(), "empty_lp_editions"),
            (lambda s, f, e: f.clear(), "empty_airtable_festivals"),
            (lambda s, f, e: e.clear(), "empty_airtable_editions"),
            (lambda s, f, e: s["festivals"].append(s["festivals"][0]), "duplicate_lp_ID"),
            (lambda s, f, e: s["editions"].append(s["editions"][0]), "duplicate_lp_EDITION_ID"),
            (lambda s, f, e: f.append(f[2]), "duplicate_airtable_festival_id"),
            (lambda s, f, e: e.append(e[1]), "duplicate_airtable_edition_id"),
            (lambda s, f, e: s["editions"][0].update(FESTIVAL_ID="missing"), "missing_lp_edition_parent"),
            (lambda s, f, e: s["lineups"][0].update(EDITION_ID="missing"), "missing_lineup_parent"),
            (lambda s, f, e: e[0]["fields"].update(Festival=["missing"]), "missing_airtable_edition_parent"),
        ):
            with self.subTest(code=code):
                inputs = fixture()
                mutate(*inputs)
                with self.assertRaisesRegex(sync.SyncError, f"^{code}$"):
                    sync.convert(*inputs, TODAY)

    def test_shrink_boundary(self):
        sync.check_shrink({"festivals": 8}, {"festivals": 10})
        with self.assertRaisesRegex(sync.SyncError, "shrink_festivals"):
            sync.check_shrink({"festivals": 7}, {"festivals": 10})
        sync.check_shrink({"festivals": 7}, {"festivals": 10}, allow_shrink=True)


class SQLTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.execute("PRAGMA foreign_keys = ON")
        self.db.executescript(sync.MIGRATION.read_text(encoding="utf-8"))

    def apply(self, rows, run, stamp):
        self.db.executescript(sync.make_sql(rows, sync.counts(rows), run, STAMP, stamp))
        written, = self.db.execute("SELECT rows_upserted FROM sync_runs WHERE run_id = ?", (run,)).fetchone()
        self.assertEqual(self.db.execute("SELECT count(*) FROM sync_seen").fetchone(), (0,))
        return json.loads(written)

    def test_upsert_delete_search_and_failure_log(self):
        rows, _ = sync.convert(*fixture(), TODAY)
        self.assertEqual(self.apply(rows, "first", STAMP), sync.counts(rows))
        self.assertEqual(self.db.execute("SELECT name FROM festivals WHERE festival_id = ?", (LP,)).fetchone(), (NAME,))
        self.assertEqual(self.db.execute("SELECT festival_id FROM festivals_fts WHERE festivals_fts MATCH '京音楽'").fetchall(),
                         [(LP,)])
        self.assertEqual(self.apply(rows, "repeat", LATER), dict.fromkeys(sync.KEYS, 0))
        for table in ("festivals", "editions"):
            self.assertEqual(self.db.execute(f"SELECT DISTINCT updated_at FROM {table}").fetchall(), [(STAMP,)])
        modified = copy.deepcopy(rows)
        modified["festivals"][0]["city"] = "京都"
        modified["festivals"].pop()
        modified["editions"].pop()
        modified["lineups"].pop()
        modified["articles_links"].clear()
        self.assertEqual(self.apply(modified, "third", LATER),
                         {"festivals": 1, "editions": 0, "lineups": 0, "articles_links": 0})
        self.assertEqual(self.db.execute("SELECT festival_id, city, updated_at FROM festivals").fetchall(),
                         [(LP, "京都", LATER)])
        self.assertEqual(self.db.execute("SELECT edition_id, updated_at FROM editions").fetchall(), [(LP_ED, STAMP)])
        self.assertEqual(self.db.execute("SELECT act_label FROM lineups").fetchall(), [("先",)])
        self.assertEqual(self.db.execute("SELECT * FROM articles_links").fetchall(), [])
        self.assertEqual(self.db.execute("SELECT festival_id FROM festivals_fts").fetchall(), [(LP,)])
        self.db.executescript(sync.failure_sql("failed", ["can't sync\n再試行"]))
        errors, rows_in = self.db.execute(
            "SELECT errors, rows_in FROM sync_runs WHERE run_id = 'failed'"
        ).fetchone()
        self.assertEqual((json.loads(errors), rows_in), (["can't sync\n再試行"], None))

    def test_images_survive_sync_deletions(self):
        migration = Path(__file__).resolve().parents[1] / "migrations/0002_festival_images.sql"
        self.db.executescript(migration.read_text())
        rows, _ = sync.convert(*fixture(), TODAY)
        self.apply(rows, "first", STAMP)
        image = (AIR, "sha", b"webp", "image", "page", STAMP, 2)
        self.db.execute("INSERT INTO festival_images VALUES (?, ?, ?, ?, ?, ?, ?)", image)
        rows["festivals"] = [row for row in rows["festivals"] if row["festival_id"] != AIR]
        rows["editions"] = [row for row in rows["editions"] if row["festival_id"] != AIR]
        self.assertEqual(sync.counts(rows), {"festivals": 1, "editions": 1, "lineups": 2, "articles_links": 1})
        self.apply(rows, "second", LATER)
        self.assertEqual(self.db.execute("SELECT festival_id FROM festivals").fetchall(), [(LP,)])
        self.assertEqual(self.db.execute("SELECT * FROM festival_images").fetchall(), [image])

    def test_byte_limit_and_multibatch_counts(self):
        rows, _ = sync.convert(*fixture(), TODAY)
        rows["lineups"] = [
            dict(rows["lineups"][0], seq=i, act_label="日本語'\n" * 100)
            for i in range(1, 201)
        ]
        statements = list(sync.sql_statements(rows, {}, "large", STAMP, STAMP))
        self.assertGreater(sum(s.startswith("INSERT INTO lineups") for s in statements), 1)
        self.assertTrue(all(len(sql.encode("utf-8")) < 50_000 for sql in statements))
        self.assertEqual(self.apply(rows, "large", STAMP)["lineups"], 200)
        rows["lineups"][0]["act_label"] = "日" * 20_000
        with self.assertRaisesRegex(sync.SyncError, "sql_row_too_large"):
            sync.make_sql(rows, {}, "oversize", STAMP, STAMP)


class CommandTests(unittest.TestCase):
    def test_cli_privacy_and_no_output_on_error(self):
        site, festivals, editions = fixture()
        festivals.extend([
            rec("rec-empty", Name="\t\n"),
            rec("rec-control", Name=" \n::error::One\r\x00Two\x85Three\u2028Four\u2029 "),
            rec("rec-site-noid", Name="Private managed", site_managed=True),
            rec("rec-skip-noid", Name="Private skipped", coverage_tier="skip"),
            rec("rec-merge-noid", Name="Private merged", merged_into=["rec-main"]),
        ])
        expected_names = [
            "festival_id なし: No ID",
            "festival_id なし: rec-empty",
            "festival_id なし: ::error::OneTwoThreeFour",
        ]
        with tempfile.TemporaryDirectory() as tmp:
            site_path, out, previous = (Path(tmp) / name for name in ("site.json", "sync.sql", "counts.json"))
            site_path.write_text(json.dumps(site), encoding="utf-8")
            previous.write_text('{"festivals":3}', encoding="utf-8")
            args = ["--site", str(site_path), "--out", str(out), "--dry-run", "--source", "airtable"]

            def run(extra=()):
                stdout, stderr = io.StringIO(), io.StringIO()
                with patch.object(sync.airtable_pipeline, "list_all", side_effect=[festivals, editions]) as fetch:
                    with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                        result = sync.main(args + list(extra))
                    self.assertEqual([call.args for call in fetch.call_args_list], [("Festivals",), ("Editions",)])
                return result, stdout.getvalue(), stderr.getvalue()

            code, stdout, stderr = run(["--previous", str(previous)])
            self.assertEqual(code, 1, stderr)
            self.assertIn("shrink_festivals", stderr)
            self.assertFalse(out.exists())
            code, stdout, stderr = run(["--previous", str(previous), "--allow-shrink"])
            self.assertEqual(code, 0, stderr)
            self.assertTrue(out.exists())
            self.assertEqual(json.loads(stdout)["counts"]["festivals"], 2)
            self.assertEqual(stderr.splitlines(), expected_names)
            for private in (LP, AIR, LP_ED, AIR_ED, "Private", "東京音楽祭", "No ID", "rec-empty"):
                self.assertNotIn(private, stdout)
            self.assertNotIn("Private", stderr)
            code, stdout, stderr = run(["--verbose"])
            self.assertEqual(code, 0, stderr)
            self.assertIn(AIR_ED, stdout)
            self.assertEqual(stderr.splitlines(), expected_names)
            self.assertNotIn("Private Air", stdout)
            prior_sql = out.read_bytes()
            festivals.append(festivals[0])
            code, stdout, stderr = run()
            self.assertEqual(code, 1, stderr)
            self.assertIn("duplicate_airtable_festival_id", stderr)
            self.assertNotIn(AIR, stderr)
            self.assertEqual(out.read_bytes(), prior_sql)

    def test_export_site(self):
        root = sync.MIGRATION.parents[1]
        result = subprocess.run(["node", str(root / "scripts/db/export_site_d1.mjs")],
                                check=True, capture_output=True, text=True, encoding="utf-8")
        exported = json.loads(result.stdout)
        for kind in ("festivals", "editions", "lineups"):
            original = json.loads((root / f"LP/data/{kind}.json").read_text(encoding="utf-8"))
            self.assertEqual(exported[kind], original["items"])
        self.assertTrue(exported["articles"])
        self.assertTrue(all(set(article) == {"id", "festivalId"} for article in exported["articles"]))


    def test_export_excludes_unpublished_articles(self):
        root = sync.MIGRATION.parents[1]
        with tempfile.TemporaryDirectory() as tmp:
            temp = Path(tmp)
            exporter = temp / "scripts/db/export_site_d1.mjs"
            exporter.parent.mkdir(parents=True)
            exporter.write_bytes((root / "scripts/db/export_site_d1.mjs").read_bytes())
            data = temp / "LP/data"
            data.mkdir(parents=True)
            for kind in ("festivals", "editions", "lineups"):
                (data / f"{kind}.json").write_text('{"items":[]}', encoding="utf-8")
            (data.parent / "data.js").write_text(
                'const ARTICLES = [\n'
                '{id: "public", festivalId: "a", status: "published"},\n'
                '{id: "empty", festivalId: "a", status: ""},\n'
                '{id: "unset"},\n'
                '{id: "draft", festivalId: "b", status: "draft"},\n'
                '];\n',
                encoding="utf-8",
            )
            output = subprocess.check_output(["node", str(exporter)])
            self.assertEqual(json.loads(output)["articles"], [
                {"id": "public", "festivalId": "a"},
                {"id": "empty", "festivalId": "a"},
                {"id": "unset", "festivalId": None},
            ])


if __name__ == "__main__":
    unittest.main()
