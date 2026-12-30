# SPDX-License-Identifier: GPL-3.0-or-later
"""Check that old policy forks are detected."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from tools.check_policies import violations


def test_policy_forks(tmp_path):
    path = tmp_path / "example.py"
    path.write_text("select(ToolOverlay)\nkeys = ('lastError', 'validationErrors')")
    assert len(violations(path)) == 2
    path.write_text("live_overlays()\nkeys = write_policy.DIAGNOSTIC_KEYS")
    assert not violations(path)


def test_selection_forks(tmp_path):
    from tools.check_selection import selection_violations

    path = tmp_path / "example.py"
    path.write_text("""
select(ToolAuthorKey)
session.get(SourceAnalysisReport, 1)
SourceAnalysisReport.reviewed_at.desc()
func.max(func.coalesce(SourceAnalysisReport.reviewed_at, SourceAnalysisReport.created_at))
""")
    assert len(list(selection_violations(path))) == 4
    path.write_text("repo.owned_report(session, uid, report_id)")
    assert not list(selection_violations(path))


def test_diagnostic_aliases_and_deleted_rows(tmp_path):
    path = tmp_path / "overlay_repository.py"
    path.write_text("""def other_patches():
    keys = ('last_error', 'last_toolhub_response')
    return select(ToolOverlay)
""")
    assert len(violations(path)) == 2
