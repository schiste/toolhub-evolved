# SPDX-License-Identifier: GPL-3.0-or-later
"""Unsafe job and shared-cache admission patterns."""

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from tools.check_job_concurrency import violations


@pytest.mark.parametrize(
    ("filename", "source"),
    [
        ("repository_scan", "def _scan_one(): scan_tool(name)"),
        ("userscript_sweep", "def watch(): return consume()"),
        ("toolinfo_discovery", "def refresh_known_discoveries(): upsert_result(s)"),
        ("api_cache", "def maybe_poll_recent_changes(): return _poll_recent(fetch)"),
        ("api_cache", "def put(s): s.merge(row)"),
        ("moderation_repository", "def moderation_row(s): return s.get(Model,id)"),
        ("tool_repository", "def set_thanks(): viewer_thanks(s,key,uid); lock_user(s,uid)"),
    ],
)
def test_unprotected_writes(tmp_path, filename, source):
    path = tmp_path / (filename + ".py")
    path.write_text(source)
    assert len(list(violations(path))) == 1
