# SPDX-License-Identifier: GPL-3.0-or-later
"""SQL budgets and identity guarantees for legacy claims and binding conflicts."""

import sys
from collections.abc import Iterator
from datetime import timedelta
from pathlib import Path

import pytest
from sqlalchemy import event, select
from sqlalchemy.exc import MultipleResultsFound

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "proxy"))

from backend import db, identity_graph, maintainer_index, people_index, people_reconcile
from backend.models import (
    PersonAccountBinding,
    PersonReconciliationConflict,
    PersonReconciliationRun,
    ToolAuthorClaim,
    User,
    utcnow,
)


@pytest.fixture(autouse=True)
def fresh_db() -> None:
    db.configure("sqlite://")
    db.init_schema()


@pytest.fixture
def reads() -> Iterator[list[str]]:
    statements: list[str] = []

    def record(_connection: object, _cursor: object, statement: str, *_args: object) -> None:
        if statement.lstrip().lower().startswith("select"):
            statements.append(statement)

    engine = db.engine()
    event.listen(engine, "before_cursor_execute", record)
    try:
        yield statements
    finally:
        event.remove(engine, "before_cursor_execute", record)


@pytest.fixture
def linked(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    # The ordered identity and evidence writers have their own reads.
    ids: list[int] = []
    monkeypatch.setattr(people_index, "link_user", lambda _s, user: ids.append(user.id))
    monkeypatch.setattr(people_index, "replace_source_evidence", lambda *_args: [])
    return ids


def claim(tool: str, username: str, user_id: int | None = None) -> ToolAuthorClaim:
    return ToolAuthorClaim(tool_name=tool, author_name=tool, toolhub_username=username, user_id=user_id)


@pytest.mark.parametrize(("size", "batches"), [(0, 0), (1, 1), (30, 1), (251, 2)])
def test_claim_fallback_batches(size: int, batches: int, reads: list[str], linked: list[int]) -> None:
    with db.session_scope() as s:
        claims = [claim(str(i), f"USER{i}") for i in range(1, size + 1)]
        s.add_all(claims)
        s.add_all(User(id=i, username=f"User{i}", wm_sub=str(i)) for i in range(1, size + 1))
        s.flush()
        maintainer_index.sync_author_claim_edges(s)
        assert len(reads) == 2 + batches  # claims, known ids and username batches
        assert sorted(linked) == [row.user_id for row in claims] == list(range(1, size + 1))


def test_claim_fallback_keeps_the_first_match_and_links_all_users(linked: list[int]) -> None:
    with db.session_scope() as s:
        s.add_all(
            [
                User(id=1, username="Ada", wm_sub="1"),
                User(id=2, username="ADA", wm_sub="2"),
                User(id=3, username="Known", wm_sub="3"),
                User(id=4, username="Straße", wm_sub="4"),
            ]
        )
        claims = [
            claim("one", " ada "),
            claim("two", "AdA"),
            claim("three", "ada", 3),
            claim("four", "missing"),
            # SQLite lower('Straße') differs from Python casefold('Straße').
            claim("five", "Straße"),
        ]
        s.add_all(claims)
        s.flush()
        maintainer_index.sync_author_claim_edges(s)
        assert linked == [3, 1, 2]
        assert [(row.user_id, row.toolhub_username) for row in claims] == [
            (1, "Ada"),
            (1, "Ada"),
            (3, "ada"),
            (None, "missing"),
            (None, "Straße"),
        ]


def binding(external_id: str) -> PersonAccountBinding:
    return PersonAccountBinding(provider="wiki", external_id=external_id, status=identity_graph.STATUS_CONFLICT)


def conflict(value: str) -> PersonReconciliationConflict:
    return PersonReconciliationConflict(run_id=1, conflict_type="account_binding_conflict", value=value)


@pytest.mark.parametrize("size", [0, 1, 30, 251])
def test_binding_conflicts_use_one_read(size: int, reads: list[str]) -> None:
    with db.session_scope() as s:
        s.add(PersonReconciliationRun(id=1))
        s.add_all(binding(str(i)) for i in range(size))
        s.flush()
        assert people_reconcile._record_account_binding_conflicts(s, 1) == size
        assert len(reads) == 1
        assert set(s.scalars(select(PersonReconciliationConflict.value))) == {f"wiki:{i}" for i in range(size)}


def test_binding_conflicts_defer_unchanged_pending_rows_only() -> None:
    old = utcnow() - timedelta(days=1)
    with db.session_scope() as s:
        revoked = binding("revoked")
        revoked.revoked_at = old
        reviewed = conflict("wiki:new")
        reviewed.status = "resolved"
        unrelated = conflict("wiki:new")
        unrelated.conflict_type = "other"
        changed = binding("changed")
        s.add_all([PersonReconciliationRun(id=1), PersonReconciliationRun(id=2), revoked, reviewed, unrelated])
        s.add_all([binding("same"), changed, binding("new")])
        assert people_reconcile._record_account_binding_conflicts(s, 1) == 3
        pending = {
            row.value: row
            for row in s.scalars(select(PersonReconciliationConflict))
            if row not in (reviewed, unrelated)
        }
        assert set(pending) == {"wiki:same", "wiki:changed", "wiki:new"}
        same = pending["wiki:same"]
        same.last_seen_at = old
        changed.evidence = {"proof": "updated"}
        deferred: list[int] = []
        assert people_reconcile._record_account_binding_conflicts(s, 2, deferred) == 3
        assert deferred == [same.id]
        assert (same.last_seen_at, same.run_id) == (old, 1)
        assert pending["wiki:changed"].run_id == 2
        assert pending["wiki:new"].run_id == 1
        assert reviewed.details is None and unrelated.details is None


def test_binding_conflicts_reject_duplicate_pending_rows_under_database_collation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(PersonReconciliationConflict.value.type, "collation", "NOCASE")
    db.configure("sqlite://")
    db.init_schema()
    with db.session_scope() as s:
        s.add_all([PersonReconciliationRun(id=1), binding("42"), conflict("wiki:42"), conflict("WIKI:42")])
        s.flush()
        with pytest.raises(MultipleResultsFound):
            people_reconcile._record_account_binding_conflicts(s, 1)
