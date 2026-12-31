# SPDX-License-Identifier: GPL-3.0-or-later
"""Positive and negative controls for the source analysis CPU gate."""

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from tools.check_analysis_cpu import violations


@pytest.mark.parametrize(
    ("module", "function", "bad", "good"),
    [
        (
            "source_analyzer",
            "_scan_manifest",
            "for name in names: _line_for_text(content, name)",
            "for name in _lines_for_texts(content, names): record(name)",
        ),
        (
            "source_analyzer",
            "_scan_manifest",
            "return {n: _lines_for_texts(content, [n]) for n in names}",
            "return {n: index[n] for n in names}",
        ),
        (
            "source_analyzer",
            "_scan_oauth_scopes",
            "return [s for s in scopes if re.search(s, line)]",
            "return [s for s in scopes if s in present]",
        ),
        (
            "userscripts",
            "analyze",
            "return classify(body), fingerprint(body)",
            "text = strip_comments(body)\n return _fingerprint(text), _code_lines(text)",
        ),
        (
            "userscript_directory",
            "_fold_near_copies",
            "return max(nearby, key=lambda page: similarity(page.sketch, other))",
            "return max(nearby, key=lambda page: sketch_similarity(decoded[page], other))",
        ),
        (
            "userscript_directory",
            "by_tier",
            "for origin, score in ranking: tier_of(origin, demand)",
            "for origin, score in ranking: tier_for_score(score)",
        ),
        (
            "userscript_projection",
            "project",
            "return directory.rank_by_demand(pages, loads), directory.by_tier(pages, loads)",
            "return directory.tiers_from_ranking(directory.rank_by_demand(pages, loads))",
        ),
    ],
)
def test_repeated_analysis(tmp_path: Path, module: str, function: str, bad: str, good: str) -> None:
    path = tmp_path / (module + ".py")
    path.write_text(f"def {function}():\n {bad}\n")
    assert len(list(violations(path))) == 1
    path.write_text(f"def {function}():\n {good}\n")
    assert not list(violations(path))
