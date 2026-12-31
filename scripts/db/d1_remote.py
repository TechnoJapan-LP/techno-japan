"""Quiet Wrangler adapter for the database maintenance workflows."""
import json
import subprocess

from d1_sync import SyncError

COMMAND = ["npx", "--yes", "wrangler@4.20.0", "d1", "execute",
           "techno-japan-db", "--remote", "--yes"]


def execute(*args):
    try:
        if "--file" in args:
            # Wrangler prints upload progress even with --json in non-interactive runs.
            subprocess.run(
                [*COMMAND, *args], check=True, stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE, timeout=480,
            )
            return

        result = subprocess.run(
            [*COMMAND, "--json", *args], check=True, capture_output=True,
            encoding="utf-8", timeout=480,
        )
        entries = json.loads(result.stdout)
        if not isinstance(entries, list) or not entries or any(
            entry.get("success") is not True for entry in entries
        ):
            raise ValueError
        return entries
    except (OSError, ValueError, TypeError, AttributeError, subprocess.SubprocessError):
        raise SyncError("d1_execute_failed") from None


def query(sql):
    result, = execute("--command", sql)
    return result["results"]


def source():
    try:
        row, = query("SELECT source FROM catalog_state WHERE id = 1")
        value = row["source"]
    except (SyncError, ValueError, KeyError, TypeError):
        raise SyncError("catalog_source_read_failed") from None
    if value not in ("airtable", "cms"):
        raise SyncError("invalid_catalog_source")
    return value


if __name__ == "__main__":
    try:
        print(source())
    except SyncError as error:
        raise SystemExit(str(error)) from None
