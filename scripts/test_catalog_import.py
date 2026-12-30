"""Catalog import parity and idempotence with the unchanged daily sync."""
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent / "db"))
import catalog_import as catalog

site = {
    "festivals": [{"ID":"site-test", "NAME":"LP Example"}],
    "editions": [{"EDITION_ID":"site-test-2030", "FESTIVAL_ID":"site-test", "STATUS":"finished"}],
    "lineups": [], "articles": [],
}


def record(record_id, **fields):
    return {"id": record_id, "fields": fields}


source = {
    "festivals": [
        record("recA", festival_id="directory-test", **{
            "\ufeffName":"Example", "coverage_tier":"directory", "notes":"synthetic note", "genres":["TECHNO"],
        }),
        record("recB", festival_id="skip-test", Name="Skip Example", coverage_tier="skip"),
        record("recC", festival_id="site-test", Name="Shadowed", coverage_tier="directory", site_managed=True),
        record("recD", festival_id="managed-test", Name="Managed Example", coverage_tier="directory", site_managed=True),
    ],
    "editions": [
        record("recE", **{"\ufeffedition_id":"directory-test-2030", "Festival":["recA"],
                         "date_start_d":"2030-04-01", "event_status":"scheduled", "confidence":"high"}),
        record("recF", edition_id="skip-test-2030", Festival=["recB"], event_status="unknown"),
    ],
}
rows, issues, excluded = catalog.convert(source, "2030-01-02")
assert not issues and not excluded, (issues, excluded)
assert len(rows["festivals"]) == 4
assert len(rows["editions"]) == 2
assert rows["festivals"][0]["notes"] == '{"notes":"synthetic note"}'
assert rows["editions"][0]["confidence"] == "high"
assert rows["editions"][1]["festival_id"] == "skip-test"
stats = catalog.verify(site, source, rows, "2030-01-02T00:00:00+00:00", "2030-01-02")
assert not any(stats.values()), stats

source["festivals"] += [
    record("recG", Name="No ID", coverage_tier="skip"),
    record("recH", festival_id="editorial-test", Name="Editorial", coverage_tier="editorial"),
]

source["editions"] += [
    record("recI", edition_id="editorial-test-2030", Festival=["recH"]),
    record("recJ", edition_id="missing-test-2030", Festival=["recG"]),
]
filtered, issues, excluded = catalog.convert(source, "2030-01-02")
assert filtered == rows
assert not issues, issues
assert excluded == {"editorial": 2, "missing_id": 2}, excluded
stats = catalog.verify(site, source, filtered, "2030-01-02T00:00:00+00:00", "2030-01-02")
assert not any(stats.values()), stats

source["festivals"] += [
    record("recK", festival_id="Invalid_ID", Name="Invalid", coverage_tier="directory"),
    record("recL", festival_id="editorial-test", Name="Duplicate", coverage_tier="directory"),
]
source["editions"] += [
    record("recM", edition_id="orphan-test-2030", Festival=["recUnknown"]),
    record("recN", edition_id="Invalid_ID", Festival=["recH"]),
    record("recO", edition_id="missing-test-2030", Festival=["recA"]),
]
_, issues, excluded = catalog.convert(source, "2030-01-02")
assert issues == {
    "festivals_invalid_id": 1, "festivals_duplicate_id": 1,
    "editions_unresolved_parent": 1, "editions_invalid_id": 1, "editions_duplicate_id": 1,
}, issues
assert excluded == {"editorial": 2, "missing_id": 2}, excluded
if sys.argv[1:] == ["--fixture-sql"]:
    print(catalog.make_sql(filtered, "2030-01-02T00:00:00+00:00"), end="")
else:
    print("✅ カタログ取り込み: 除外件数、食い違い検出、全項目・公開写し・日次同期差分0、再取り込みの変更0")
