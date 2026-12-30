# SPDX-License-Identifier: GPL-3.0-or-later
"""Background refresh failures must be visible even when the database is down."""

import sys
from pathlib import Path

from sqlalchemy.exc import SQLAlchemyError

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "proxy"))

from backend import tool_summaries  # noqa: E402


def test_worker_reports_failed_diagnostic_and_releases_queue(monkeypatch):
    operations = []

    def unavailable(*_args):
        raise SQLAlchemyError("secret query")

    monkeypatch.setattr(tool_summaries, "_REFRESHING", {"alpha", "beta"})
    monkeypatch.setattr(tool_summaries, "_build_one", unavailable)
    monkeypatch.setattr(tool_summaries, "_record_failure", unavailable)
    monkeypatch.setattr(tool_summaries, "report_failure", operations.append)
    tool_summaries._refresh_worker(("alpha", "beta"), lambda _s, _n: {})
    assert operations == ["refresh_summary", "record_summary_failure"]
    assert tool_summaries._REFRESHING == set()
