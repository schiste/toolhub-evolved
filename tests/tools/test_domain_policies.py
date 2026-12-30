# SPDX-License-Identifier: GPL-3.0-or-later
import ast
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from tools.check_domain_policies import violations
from tools.check_publication import publication_violations


def test_repeated_helpers(tmp_path):
    p = tmp_path / "v1_people.py"
    p.write_text("def _page_url(page): pass\ndef score_grade(score): pass")
    assert len(list(violations(p))) == 2


def test_retries(tmp_path):
    p = tmp_path / "v1_write.py"

    def check(name):
        return list(publication_violations(p, ast.parse(f"def write_favorite_retry(): {name}()")))

    assert len(check("_execute_official_first")) == 2
    assert not check("_publish_favorite")


def test_permissive_fallback(tmp_path):
    p = tmp_path / "v1_write.py"
    tree = ast.parse("def publish(): WriteHandlers(success, failure, lambda owner: True)")
    assert len(list(publication_violations(p, tree))) == 1
