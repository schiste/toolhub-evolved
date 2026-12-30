# SPDX-License-Identifier: GPL-3.0-or-later
"""Direct per-row queries and the single-read and bounded-write controls."""

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from tools.check_job_queries import violations


@pytest.mark.parametrize(
    ("filename", "stage", "body"),
    [
        ("crawl", "_store_feed", "for name in accepted: s.execute(query(name))"),
        ("crawl", "_ingest_items", "for item in items: s.execute(select(ToolRecord))"),
        ("crawl", "_run_crawl_with_session", "for key in targets: s.get(CrawlerUrl, key)"),
        ("toolforge_account_sync", "_replace_generation", "for row in rows:\n        for key in row: session.get(M, key)"),
        ("migrate", "_clean_resolver_identity_claims", "for pair in pairs: s.connection().execute(stmt, pair)"),
        ("migrate", "_migrate_display_attributions", "return [s.scalar(query(row)) for row in evidence]"),
        ("migrate", "_migrate_display_attributions", "return {row for row in rows if s.get(Model, row)}"),
        ("migrate", "_migrate_display_attributions", "while s.query(Model).first(): pass"),
        ("migrate", "_migrate_display_attributions", "return (b for a in rows for b in s.scalars(query(a)))"),
    ],
)
def test_per_row_queries(tmp_path, filename, stage, body):
    path = tmp_path / (filename + ".py")
    path.write_text(f"def {stage}():\n    {body}\n")
    assert len(list(violations(path))) == 1


def test_single_reads_and_per_target_status(tmp_path):
    path = tmp_path / "crawl.py"
    path.write_text(
        """
def _ingest_items():
    owner = s.get(User, owner_id)
    records = {row.name: row for row in s.execute(query).scalars()}
    for item in items:
        record = records.get(item)
        verify_upstream(record)

def _run_crawl_with_session():
    for target in s.scalars(query):
        s.execute(update(CrawlerUrl).where(CrawlerUrl.id == target.id).values(last_status=status))
"""
    )
    assert not list(violations(path))
