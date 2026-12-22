#!/usr/bin/env python3
"""Offline regression tests for Airtable apply and the Editions CSV conversion."""

import io
import os
import tempfile
import unittest
from contextlib import ExitStack, redirect_stderr, redirect_stdout
from datetime import date, datetime, timezone
from pathlib import Path
from unittest.mock import patch

from db import airtable_pipeline as pipeline
from migration import build_airtable_import as migration


def proposal(rid, field="country", value="JP", **overrides):
    return {"id": rid, "fields": {
        "review_status": "approved", "target_festival": ["fest"],
        "field_name": field, "proposed_value": value, **overrides,
    }}


class ApplyTests(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.inbox = []
        self.target = {"festival_id": "example", "country": "DE"}
        self.festivals = [{"id": "fest", "fields": self.target}]
        self.schema_fields = [
            {"name": name, **spec} for name, spec in pipeline.VERIFICATION_FIELDS.items()
        ]
        self.schema = stack.enter_context(patch.object(pipeline, "schema", side_effect=lambda: {
            "tables": [{"name": "Festivals", "id": "table", "fields": self.schema_fields}],
        }))
        self.list_all = stack.enter_context(patch.object(
            pipeline, "list_all",
            side_effect={"Updates Inbox": self.inbox, "Festivals": self.festivals}.__getitem__,
        ))
        self.call = stack.enter_context(patch.object(pipeline, "call"))
        self.clock = stack.enter_context(patch.object(pipeline, "datetime", wraps=datetime))
        self.clock.now.side_effect = datetime(2026, 12, 21, 20, 30, tzinfo=timezone.utc).astimezone
        stack.enter_context(patch.dict(os.environ, {"GITHUB_STEP_SUMMARY": ""}))

    def run_apply(self, execute=True):
        output = io.StringIO()
        with redirect_stdout(output), redirect_stderr(output):
            code = pipeline.cmd_apply(execute)
        return code, output.getvalue()

    def writes(self):
        return [(method, path.rsplit("/", 1)[-1], payload)
                for method, path, payload in (call.args for call in self.call.call_args_list)]

    def test_skip_order_and_summary(self):
        self.target["site_managed"] = True
        self.inbox.extend([
            proposal("zero", "other", target_festival=[], confidence="low"),
            proposal("multiple", "other", target_festival=["fest", "missing"]),
            proposal("missing", "other", target_festival=["missing"], confidence="low"),
            proposal("unsupported", "other", confidence="low"),
            proposal("low", "brand_status", "active", confidence="low"),
            *(proposal(state, "brand_status", state) for state in ("active", "inactive", "ended")),
            proposal("invalid-day", "last_date", "2026-02-29"),
            proposal("reversed", "last_date", "2026-11-03〜2026-11-02"),
            proposal("unparseable", "last_date", "winter"),
            proposal("empty-date", "last_date", ""),
            proposal("empty-value", value="  "),
            proposal("pending", review_status="pending"),
        ])
        with tempfile.TemporaryDirectory() as directory:
            summary = Path(directory) / "summary"
            summary.write_text("previous\n", encoding="utf-8")
            with patch.dict(os.environ, {"GITHUB_STEP_SUMMARY": str(summary)}):
                code, output = self.run_apply()
            markdown = summary.read_text(encoding="utf-8")
        self.assertEqual(code, 0)
        self.call.assert_not_called()
        self.assertIn("スキップ 13 / エラー 0", output)
        self.assertNotIn("Inbox=pending", output)
        expected = {
            "リンクが1件でない": ("zero", "multiple"),
            "リンク先なし": ("missing",),
            "未対応 field_name": ("unsupported",),
            "confidence=low": ("low",),
            "brand_status の出典URLなし": ("active", "inactive", "ended"),
            "日付を解釈できない": ("invalid-day", "reversed", "unparseable", "empty-date"),
            "提案値が空": ("empty-value",),
        }
        for reason, ids in expected.items():
            with self.subTest(reason=reason):
                line = next(line for line in output.splitlines()
                            if line.startswith(f"  {reason}:"))
                self.assertIn(f"{len(ids)}件", line)
                for rid in ids:
                    self.assertIn(f"({rid},", line)
                self.assertIn(f"- {reason}: {len(ids)}件\n", markdown)
        self.assertTrue(markdown.startswith("previous\n"))
        self.assertNotIn("example", markdown)
        self.assertNotIn("invalid-day", markdown)

    def test_schema_creation_without_approved_proposals(self):
        self.schema_fields.clear()
        code, output = self.run_apply(execute=False)
        self.assertEqual(code, 0)
        self.call.assert_not_called()
        self.assertEqual(output.count("作成が必要"), 3)
        code, _ = self.run_apply()
        self.assertEqual(code, 0)
        self.assertEqual(self.writes(), [
            ("POST", "fields", {"name": "last_verified_at", "type": "date",
                                "options": {"dateFormat": {"name": "iso"}}}),
            ("POST", "fields", {"name": "last_source_url", "type": "url"}),
            ("POST", "fields", {"name": "verification_log", "type": "multilineText"}),
        ])
        self.assertTrue(all(c.args[1].endswith("/tables/table/fields")
                            for c in self.call.call_args_list))
        self.assertEqual(self.schema.call_count, 2)

    def test_wrong_type_stops_before_creating_any_fields(self):
        self.schema_fields[:] = [{"name": "verification_log", "type": "url"}]
        for execute in (False, True):
            with self.subTest(execute=execute):
                code, output = self.run_apply(execute)
                self.assertEqual(code, 1)
                self.assertIn("Festivals.verification_log: 型が異なります", output)
        self.call.assert_not_called()
        self.list_all.assert_not_called()

    def test_site_managed_only_updates_inbox(self):
        self.target["site_managed"] = True
        self.inbox.append(proposal("site", source_url="https://example.org/source"))
        code, output = self.run_apply(execute=False)
        self.assertEqual(code, 0)
        self.assertIn("approved → needs_site_edit", output)
        self.call.assert_not_called()
        code, output = self.run_apply()
        self.assertEqual(code, 0)
        self.assertIn("反映 0 / needs_site_edit 1", output)
        self.assertEqual(self.writes(), [("PATCH", "Updates%20Inbox", {
            "records": [{"id": "site", "fields": {"review_status": "needs_site_edit"}}],
            "typecast": True,
        })])

    def test_dry_run_accumulates_without_writes(self):
        self.schema_fields.pop()
        self.inbox.extend([
            proposal("a", value="JP", source_url="https://example.org/a"),
            proposal("b", value="FR", source_url="https://example.org/b"),
        ])
        code, output = self.run_apply(execute=False)
        self.assertEqual(code, 0)
        self.call.assert_not_called()
        self.assertIn("'JP' → 'FR'", output)
        self.assertIn(r"2026-12-22 country https://example.org/a\n2026-12-22 country https://example.org/b",
                      output)
        self.assertEqual(self.target, {"festival_id": "example", "country": "DE"})

    def test_source_log_and_source_free_patch(self):
        original = "2026-11-01 instagram https://example.org/old\r\n"
        self.target["verification_log"] = original
        self.inbox.extend([
            proposal("date", "last_date", "2028-02-29 ～ 2028-03-01",
                     source_url="発表 (https://example.org/a(b)).\nhttps://example.org/other"),
            proposal("status", "brand_status", "active", source_url="https://example.org/status。"),
            proposal("duplicate", "last_date", "2028-02-29",
                     source_url="https://example.org/a(b)"),
            proposal("without", source_url="掲載元不明", source="https://example.org/wrong-column"),
        ])
        code, output = self.run_apply()
        self.assertEqual(code, 0)
        self.assertIn("反映 4", output)
        self.assertIn("出典なし", output)
        writes = self.writes()
        self.assertEqual([table for _, table, _ in writes], ["Festivals", "Updates%20Inbox"] * 4)
        fields = [payload["records"][0]["fields"] for _, _, payload in writes]
        first_log = original + "2026-12-22 last_date https://example.org/a(b)"
        self.assertEqual(fields[0], {
            "last_date_start": "2028-02-29", "last_date_end": "2028-03-01",
            "last_source_url": "https://example.org/a(b)", "last_verified_at": "2026-12-22",
            "verification_log": first_log,
        })
        combined_log = first_log + "\n2026-12-22 brand_status https://example.org/status"
        self.assertEqual(fields[2]["verification_log"], combined_log)
        self.assertEqual(fields[4]["verification_log"], combined_log)
        self.assertEqual(fields[4]["last_date_end"], "2028-02-29")
        self.assertEqual(fields[6], {"country": "JP"})
        self.assertEqual(fields[1::2], [{"review_status": "applied"}] * 4)

    def test_first_url_keeps_balanced_brackets(self):
        for raw, expected in (
            ("「HTTPS://example.org/x（a）」。", "HTTPS://example.org/x（a）"),
            ("[https://[::1]/x[1]], another", "https://[::1]/x[1]"),
            ("https://[bad https://example.org/ok！", "https://example.org/ok"),
            ("ftp://example.org", ""),
        ):
            with self.subTest(raw=raw):
                self.assertEqual(pipeline.first_source_url(raw), expected)

    def test_errors_continue_and_keep_successful_body_patch(self):
        self.inbox.extend([
            proposal("body-error", value="FR"),
            proposal("inbox-error", source_url="https://example.org/jp"),
            proposal("later", value="GB", source_url="https://example.org/gb"),
        ])
        self.call.side_effect = [
            pipeline.AirtableAPIError("bad request", 422), {},
            pipeline.AirtableAPIError("inbox failure", 500), {}, {},
        ]
        code, output = self.run_apply()
        self.assertEqual(code, 1)
        self.assertEqual(self.call.call_count, 5)
        self.assertIn("本体 PATCH 成功後に Inbox PATCH が失敗", output)
        self.assertIn("反映 2 / needs_site_edit 0 / スキップ 0 / エラー 2", output)
        later_fields = self.writes()[3][2]["records"][0]["fields"]
        self.assertEqual(later_fields["verification_log"],
                         "2026-12-22 country https://example.org/jp\n"
                         "2026-12-22 country https://example.org/gb")
        self.assertIn("'JP' → 'GB'", output)

    def test_auth_errors_abort_immediately(self):
        self.inbox.extend([proposal("first"), proposal("later")])
        for status in (401, 403):
            with self.subTest(status=status):
                self.call.reset_mock()
                self.call.side_effect = pipeline.AirtableAPIError(f"HTTP {status}", status)
                code, output = self.run_apply()
                self.assertEqual(code, 1)
                self.call.assert_called_once()
                self.assertNotIn("Inbox=later", output)
                self.assertIn(f"中断: HTTP {status}", output)


class EditionsTests(unittest.TestCase):
    def test_conversion(self):
        self.assertEqual(migration.E_HEADER, [
            "edition_id", "Festival", "year", "date_start_d", "date_end_d",
            "date_precision", "country", "city", "location", "source_url",
            "event_status", "ticket_status", "source_tab", "confidence",
        ])

        def row(start, end="", precision="confirmed", slug="example", tier="directory"):
            return ["Example", slug, tier, "", "DE", "Europe", "Berlin",
                    "", "", "", "", "", "", start, end, precision, "", "", "Festival(W)"]

        source = [
            row("2026-12-21", "2026-12-22"),
            row("2026-12-22"),
            row("2026-12-21"),
            row("2027-01-01", precision="month-only"),
            row("2024-10-00", "2024-02-30"),
            row("2028-02-29", "2028-03-01"),
            row("2028-02-29", slug=""),
            row("2028-02-29", tier="editorial"),
            row(""),
        ]
        converted = migration.build_edition_rows(source, today=date(2026, 12, 22))
        self.assertEqual(converted[0], [
            "example-2026", "Example", "2026", "2026-12-21", "2026-12-22", "confirmed",
            "DE", "Berlin", "", "", "scheduled", "", "Festival(W)", "low",
        ])
        self.assertEqual([(r[3], r[4], r[10]) for r in converted], [
            ("2026-12-21", "2026-12-22", "scheduled"),
            ("2026-12-22", "", "scheduled"),
            ("2026-12-21", "", "unknown"),
            ("", "", "unknown"),
            ("", "", "unknown"),
            ("2028-02-29", "2028-03-01", "scheduled"),
        ])
        with patch.object(migration, "datetime", wraps=datetime) as clock:
            clock.now.side_effect = datetime(2026, 12, 21, 20, 30, tzinfo=timezone.utc).astimezone
            self.assertEqual(migration.build_edition_rows(source), converted)


if __name__ == "__main__":
    unittest.main()
