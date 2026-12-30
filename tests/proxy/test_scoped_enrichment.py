# SPDX-License-Identifier: GPL-3.0-or-later
"""Scoped discovery must stay bound to the selected operator and tool."""

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "proxy"))

import scoped_enrichment  # noqa: E402
from backend import db  # noqa: E402
from backend.models import ToolAuthorClaim, User  # noqa: E402


def test_candidate_does_not_replace_operator_identity_with_display_author():
    tool = {"name": "demo", "author": "Display Name"}
    candidate = scoped_enrichment._candidate(tool, toolforge_name="demo", username="Operator")["demo"]
    assert candidate["matchedAuthorNames"] == ["Operator"]
    assert candidate["claimAuthorNames"] == ["Operator"]
    assert candidate["tool"] == tool
    assert candidate["evidencePayload"]["discoveryMethod"] == "scoped_operator_enrichment"


def test_claim_count_includes_only_the_exact_account_and_tool():
    db.configure("sqlite://")
    db.init_schema()
    with db.session_scope() as session:
        session.add_all([User(id=1, username="First", wm_sub="1"), User(id=2, username="Second", wm_sub="2")])
        session.flush()
        for account, tool in [(1, "demo"), (2, "demo"), (1, "other")]:
            session.add(
                ToolAuthorClaim(tool_name=tool, author_name=str(account), toolhub_username=str(account), user_id=account)
            )
    assert scoped_enrichment._scoped_claim_count("demo", 1) == 1
    assert scoped_enrichment._scoped_claim_count("other", 2) == 0
