# SPDX-License-Identifier: GPL-3.0-or-later
"""SQL budgets and isolation across people, evidence and account reads."""

import sys
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import timedelta
from pathlib import Path

import pytest
from sqlalchemy import event, select
from sqlalchemy.orm import Session

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "proxy"))

from backend import (
    account_linking,
    db,
    people_index,
    people_reconcile,
    profile_repository,
    source_attestations,
    wikimedia_user_reconciliation,
)
from backend.models import (
    ActivityRow,
    CatalogCuration,
    Person,
    PersonAccountBinding,
    PersonIdentifier,
    SourceAnalysisReport,
    ToolOverlay,
    ToolRecord,
    ToolforgeAccountProjection,
    ToolforgeMembershipProjection,
    ToolhubAccountProjection,
    ToolinfoAuthorBinding,
    ToolinfoSource,
    ToolinfoSourceItem,
    ToolPersonRelationship,
    User,
    utcnow,
)
from backend.sync import AUTHOR_CLAIM_VERIFIED, PERSON_REL_AUTHOR, REVIEW_APPROVED, SYNC_OFFICIAL


@pytest.fixture(autouse=True)
def fresh_db() -> None:
    db.configure("sqlite://")
    db.init_schema()


@contextmanager
def statements() -> Iterator[list[str]]:
    sql: list[str] = []

    def record(_connection: object, _cursor: object, statement: str, *_args: object) -> None:
        sql.append(statement.lstrip().lower())

    engine = db.engine()
    event.listen(engine, "before_cursor_execute", record)
    try:
        yield sql
    finally:
        event.remove(engine, "before_cursor_execute", record)


@pytest.mark.parametrize(("size", "chunks"), [(1, 1), (30, 1), (251, 2)])
def test_activity_reads_all_people_before_flushing(size: int, chunks: int) -> None:
    ids = set(range(1, size + 1))
    with db.session_scope() as s:
        for i in ids:
            s.add(Person(id=i, canonical_key=f"test:{i}"))
            s.add(User(id=i, wm_sub=str(i), username=f"User {i}", person_id=i))
            s.add(ToolRecord(tool_name=str(i), user_id=i, visibility="public", review_status=REVIEW_APPROVED))

    with db.session_scope() as s, statements() as sql:
        rows = people_index.refresh_activity_summaries(s, person_ids=ids)
        assert [row.person_id for row in rows] == sorted(ids)
        assert all(row.contribution_count == 1 for row in rows)
        assert len(sql) == 8 * chunks
        assert all(query.startswith("select") for query in sql)


def test_activity_keeps_only_public_dated_contributions_per_person(monkeypatch: pytest.MonkeyPatch) -> None:
    now = utcnow()
    monkeypatch.setattr(people_index, "utcnow", lambda: now)
    boundary = now - timedelta(days=people_index.RECENT_ACTIVITY_DAYS)
    older = boundary - timedelta(seconds=1)
    with db.session_scope() as s:
        s.add_all(
            [
                Person(id=1, canonical_key="person:1"),
                Person(id=2, canonical_key="person:2"),
                Person(id=3, canonical_key="person:3"),
                User(id=10, wm_sub="1", username="Ada", person_id=1),
                User(id=20, wm_sub="2", username="Bea", person_id=2),
                ToolRecord(tool_name="one", user_id=10, visibility="private", review_status=REVIEW_APPROVED),
                ToolRecord(
                    tool_name="two", user_id=10, visibility="public", review_status=REVIEW_APPROVED, modified_at=older
                ),
                CatalogCuration(
                    tool_name="three", created_by_user_id=10, review_status=REVIEW_APPROVED, modified_at=boundary
                ),
                CatalogCuration(tool_name="four", created_by_user_id=10, review_status=REVIEW_APPROVED, deleted_at=now),
                ToolOverlay(
                    tool_name="five", kind="edit", user_id=10, review_status=REVIEW_APPROVED, modified_at=older
                ),
                SourceAnalysisReport(user_id=10, review_status=REVIEW_APPROVED, reviewed_at=older),
                SourceAnalysisReport(user_id=10, review_status=REVIEW_APPROVED, reviewed_at=None),
                SourceAnalysisReport(user_id=10, review_status="pending", reviewed_at=now),
                ActivityRow(
                    client_id="f", kind="revisions", user_id=10, official_status=SYNC_OFFICIAL, object_type="favorite"
                ),
                ActivityRow(
                    client_id="r",
                    kind="revisions",
                    user_id=20,
                    official_status=SYNC_OFFICIAL,
                    object_type="tool",
                    created_at=now,
                ),
                ToolPersonRelationship(
                    tool_name="five",
                    person_id=3,
                    relationship_type=PERSON_REL_AUTHOR,
                    verification_status=AUTHOR_CLAIM_VERIFIED,
                ),
                ToolPersonRelationship(
                    tool_name="six", person_id=3, relationship_type=PERSON_REL_AUTHOR, expires_at=now
                ),
            ]
        )
    with db.session_scope() as s:
        first, second, third = people_index.refresh_activity_summaries(s)
        assert (first.contribution_count, first.recent_contribution_count, first.last_contribution_at) == (
            4,
            1,
            boundary,
        )
        assert (second.contribution_count, second.last_contribution_at) == (1, now)
        assert (third.contribution_count, third.related_tool_count, third.verified_tool_count) == (0, 1, 1)
        s.flush()
        monkeypatch.setattr(people_index, "utcnow", lambda: now + timedelta(hours=1))
        with statements() as sql:
            people_index.refresh_activity_summaries(s, person_ids={2, 3})
            s.flush()
        assert all(query.startswith("select") for query in sql)
        assert second.computed_at == third.computed_at == now


@pytest.mark.parametrize(("size", "chunks"), [(0, 0), (1, 1), (100, 1), (251, 2)])
def test_account_group_queries_follow_label_batches(size: int, chunks: int) -> None:
    sources = [Person(display_name=f"Label {i}") for i in range(size)]
    with db.session_scope() as s:
        for i in range(size):
            s.add(
                ToolhubAccountProjection(
                    toolhub_user_id=str(i), username=f"Label {i}", normalized_username=f"label {i}"
                )
            )
    with db.session_scope() as s, statements() as sql:
        groups = people_reconcile._candidate_account_groups(s, sources)
        assert len(sql) == chunks
        assert len(groups) == size
        assert all(account.username == people[0].display_name for account, people in groups)


def test_account_group_uniqueness_uses_database_collation(monkeypatch: pytest.MonkeyPatch) -> None:
    # SQLite's default collation cannot demonstrate this MariaDB edge case.
    monkeypatch.setattr(ToolhubAccountProjection.normalized_username.type, "collation", "NOCASE")
    db.configure("sqlite://")
    db.init_schema()
    with db.session_scope() as s:
        for i, label in enumerate(["ADA", "BOB", "bob"]):
            s.add(ToolhubAccountProjection(toolhub_user_id=str(i), username=label, normalized_username=label))
    sources = [Person(display_name=label) for label in ["Ada", "ada", "Bob", "missing"]]
    with db.session_scope() as s, statements() as sql:
        groups = people_reconcile._candidate_account_groups(s, sources)
        assert len(sql) == 1
        assert [(account.username, people) for account, people in groups] == [("ADA", sources[:2])]


def identifier(person_id: int, namespace: str, value: str, *, current: bool = True) -> PersonIdentifier:
    return PersonIdentifier(
        person_id=person_id,
        namespace=namespace,
        value=value,
        normalized_value=value.casefold(),
        is_current=current,
    )


@pytest.mark.parametrize(("size", "chunks"), [(0, 0), (1, 1), (30, 1), (251, 2)])
def test_person_identifiers_and_wikimedia_reads(size: int, chunks: int) -> None:
    ids = set(range(1, size + 1))
    with db.session_scope() as s:
        for i in ids:
            s.add(Person(id=i, canonical_key=f"test:{i}"))
            s.add(identifier(i, people_index.NS_WIKI_USERNAME, f"Wiki{i}"))
            s.add(identifier(i, people_index.NS_WIKIMEDIA_GLOBAL_USER_ID, str(i)))
    with db.session_scope() as s, statements() as sql:
        identities = source_attestations._identities_by_person(s, ids)
        assert len(sql) == chunks
        assert {i: row["wiki_username"] for i, row in identities.items()} == {i: f"Wiki{i}" for i in ids}
    with db.session_scope() as s, statements() as sql:
        by_handle = wikimedia_user_reconciliation._wikimedia_people(s)
        assert len(sql) == 1 + chunks
        assert {handle: rows[0].person.id for handle, rows in by_handle.items()} == {f"wiki{i}": i for i in ids}


def test_current_handles_stay_ambiguous_and_missing_or_multiple_global_ids_do_not_match() -> None:
    name = people_index.NS_WIKI_USERNAME
    global_id = people_index.NS_WIKIMEDIA_GLOBAL_USER_ID
    with db.session_scope() as s:
        for i in range(1, 6):
            s.add(Person(id=i, canonical_key=f"test:{i}"))
        s.add_all(
            [
                identifier(1, name, "Ada_L"),
                identifier(1, global_id, "11"),
                identifier(1, global_id, "12", current=False),
                identifier(2, name, "Ada L"),
                identifier(2, global_id, "21"),
                identifier(3, name, "No ID"),
                identifier(4, name, "Conflict"),
                identifier(4, global_id, "41"),
                identifier(4, global_id, "42"),
                identifier(5, name, "Stale", current=False),
                # Orphaned ids cannot contribute a person.
                identifier(6, name, "Orphan"),
                identifier(6, global_id, "61"),
            ]
        )
    with db.session_scope() as s:
        identities = source_attestations._identities_by_person(s, {1, 4, 5})
        assert identities[1]["wikimedia_global_user_id"] == "11"
        assert identities[4]["wikimedia_global_user_id"] == "42"
        assert set(identities[5].values()) == {""}
        by_handle = wikimedia_user_reconciliation._wikimedia_people(s)
        assert set(by_handle) == {"ada l"}
        assert [row.global_user_id for row in by_handle["ada l"]] == ["11", "21"]


@pytest.mark.parametrize("size", [1, 30])
def test_refresh_groups_items_by_source_and_withdraws_missing_bindings(
    size: int, monkeypatch: pytest.MonkeyPatch
) -> None:
    ids = list(range(1, size + 1))
    with db.session_scope() as s:
        for i in ids:
            url = f"https://example.org/{i}"
            s.add(ToolinfoSource(id=i, url=url))
            if i != size:
                s.add(
                    ToolinfoSourceItem(
                        source_id=i, source_url=url, tool_name=f"tool-{i}", payload={"author": f"Author{i}"}
                    )
                )
        s.add(ToolinfoAuthorBinding(source_id=size, normalized_label="gone"))

    affected: list[str] = []

    def project(_session: Session, tool_names: list[str]) -> dict[str, int]:
        affected.extend(tool_names)
        return {"tools": len(tool_names)}

    monkeypatch.setattr(source_attestations, "refresh_tool_names", project)
    with db.session_scope() as s, statements() as sql:
        result = source_attestations.refresh_source_ids(s, [size, *ids], affected_tool_names=[" extra "])
        reads = [query for query in sql if query.startswith("select") and "from toolinfo_source_items" in query]
        assert len(reads) == 1
        assert result["sources"] == size
        assert result["unresolved"] == size - 1
        assert affected == sorted(["extra", *(f"tool-{i}" for i in ids[:-1])])
        rows = list(s.scalars(select(ToolinfoAuthorBinding).order_by(ToolinfoAuthorBinding.source_id)))
        assert rows[-1].withdrawn_at is not None
        assert [(row.source_id, row.observed_label) for row in rows[:-1]] == [(i, f"Author{i}") for i in ids[:-1]]


def bind_toolforge(session: Session, uid: str, *, status: str = "verified", disabled: bool = False) -> None:
    session.add(
        ToolforgeAccountProjection(
            uid_number=uid, uid=f"shell-{uid}", developer_username=f"Dev {uid}", disabled=disabled
        )
    )
    session.add(PersonAccountBinding(person_id=1, provider="toolforge", external_id=uid, status=status))


@pytest.mark.parametrize("size", [1, 20])
def test_account_link_and_profile_enrichment_queries(size: int, monkeypatch: pytest.MonkeyPatch) -> None:
    person = Person(id=1, canonical_key="person:1")
    monkeypatch.setattr(account_linking, "_person_for_user", lambda *_args: person)
    # The independent global SSH availability probe is outside the budget.
    monkeypatch.setattr(account_linking, "SSH_KEYGEN", "/missing/ssh-keygen")
    with db.session_scope() as s:
        s.add(person)
        for i in range(size):
            bind_toolforge(s, str(i))
            s.add(ToolforgeMembershipProjection(uid_number=str(i), tool_name="shared"))
            bind_toolforge(s, f"candidate-{i}", status="candidate")
    with db.session_scope() as s, statements() as sql:
        result = account_linking.link_state(s, User(person_id=1))
        assert len(sql) == 3  # bindings, membership totals and projections
        candidates = result["candidates"]
        assert isinstance(candidates, list)
        assert len(candidates) == size
        assert all(candidate["toolCount"] == 0 for candidate in candidates)
    with db.session_scope() as s, statements() as sql:
        accounts, projects = profile_repository.toolforge_accounts(s, 1)
        assert len(sql) == 2
        assert accounts == {str(i): f"shell-{i}" for i in range(size)}
        assert projects == {"shared": set(accounts.values())}


def test_link_state_retains_disabled_and_missing_accounts_but_profile_requires_active_verification(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    person = Person(id=1, canonical_key="person:1")
    monkeypatch.setattr(account_linking, "_person_for_user", lambda *_args: person)
    with db.session_scope() as s:
        s.add(person)
        bind_toolforge(s, "1", status="candidate")
        bind_toolforge(s, "2", disabled=True)
        s.add_all(
            [
                ToolforgeMembershipProjection(uid_number="1", tool_name="one"),
                ToolforgeMembershipProjection(uid_number="1", tool_name="two"),
                PersonAccountBinding(person_id=1, provider="toolforge", external_id="3", status="verified"),
                PersonAccountBinding(
                    person_id=1, provider="toolforge", external_id="4", status="verified", revoked_at=utcnow()
                ),
                PersonAccountBinding(person_id=1, provider="wiki", external_id="1", status="candidate"),
            ]
        )
    with db.session_scope() as s:
        result = account_linking.link_state(s, User(person_id=1))
        bindings = result["bindings"]
        assert isinstance(bindings, list)
        counts = {(row["provider"], row["externalId"]): row.get("toolCount") for row in bindings}
        assert counts == {("toolforge", "1"): 2, ("toolforge", "2"): 0, ("toolforge", "3"): None, ("wiki", "1"): None}
        candidates = result["candidates"]
        assert isinstance(candidates, list)
        assert [(row["externalId"], row["toolCount"]) for row in candidates] == [("1", 2)]
        with statements() as sql:
            assert profile_repository.toolforge_accounts(s, 1) == ({}, {})
            assert len(sql) == 1
