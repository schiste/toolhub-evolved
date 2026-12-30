# SPDX-License-Identifier: GPL-3.0-or-later
"""Reject independent consent, proof and wiki persistence decisions."""

import ast
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from tools.check_consent import consent_violations
from tools.check_wiki_policies import wiki_violations


def test_consent_and_proof(tmp_path):
    p = tmp_path / "digest_delivery.py"
    assert list(consent_violations(p, ast.parse("def _locked_recipient(): pass")))
    p = tmp_path / "v1_account_links.py"
    tree = ast.parse("def _run_proof(): _user_or_response(); json_object(); db.session_scope(); login.session_user()")
    assert len(list(consent_violations(p, tree))) == 1


def test_wiki_policies(tmp_path):
    for name, body in (
        ("userscript_toolinfo", "CanonicalToolCache()"),
        ("gadget_creation_dates", "while more: fetch()"),
        ("people_index", "ToolRelationshipEvidence.relationship_type.in_(PUBLIC_ROLES)"),
    ):
        p = tmp_path / (name + ".py")
        p.write_text("def record():\n    " + body)
        assert len(list(wiki_violations(p))) == 1
