# SPDX-License-Identifier: GPL-3.0-or-later
"""Exercise people response contracts in fresh sessions, observing the SQL executed."""

import sys
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import timedelta
from pathlib import Path
from sqlite3 import Cursor
from typing import NamedTuple

import pytest
from sqlalchemy import event

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "proxy"))

from backend import (
    account_directory,
    account_linking,
    db,
    maintainer_index,
    people_index,
    profile_repository,
    user_repository,
)
from backend.models import (
    DigestSubscription,
    Person,
    PersonAccountBinding,
    PersonIdentifier,
    PersonProfile,
    ToolAuthorKey,
    ToolforgeAccountProjection,
    ToolhubAccountProjection,
    ToolhubToken,
    ToolPersonRelationship,
    ToolRelationshipEvidence,
    UnresolvedAttributionEvidence,
    User,
    utcnow,
)
from backend.sync import AUTHOR_CLAIM_UNVERIFIED, AUTHOR_CLAIM_VERIFIED, PERSON_REL_AUTHOR


@pytest.fixture(autouse=True)
def fresh_db() -> None:
    db.configure("sqlite://")
    db.init_schema()


class Query(NamedTuple):
    sql: str
    columns: set[str]
    params: tuple[object, ...]


@contextmanager
def reads() -> Iterator[list[Query]]:
    captured: list[Query] = []

    def record(_connection: object, cursor: Cursor, sql: str, params: tuple[object, ...], *_args: object) -> None:
        if cursor.description:
            captured.append(Query(" ".join(sql.lower().split()), {col[0] for col in cursor.description}, params))

    engine = db.engine()
    event.listen(engine, "after_cursor_execute", record)
    try:
        yield captured
    finally:
        event.remove(engine, "after_cursor_execute", record)


def test_profile_pages_filter_visible_names_before_fetching_candidate_details() -> None:
    with db.session_scope() as s:
        ada = people_index.ensure_person(s, display_name="Ada", wiki_username="Ada", wikimedia_global_user_id="1")
        other = people_index.ensure_person(s, display_name="Bea", wiki_username="Shared", wikimedia_global_user_id="2")
        assert ada.id != other.id
        s.add(
            PersonIdentifier(person_id=ada.id, namespace="toolhub_username", value="Shared", normalized_value="shared")
        )
        s.add(PersonProfile(person_id=ada.id, visibility="private", bio="private account text"))
        for name in ("Zulu", "alpha"):
            s.add(
                ToolPersonRelationship(
                    person_id=ada.id,
                    tool_name=name,
                    relationship_type=PERSON_REL_AUTHOR,
                    verification_status=AUTHOR_CLAIM_VERIFIED if name == "Zulu" else AUTHOR_CLAIM_UNVERIFIED,
                )
            )
        s.add(
            ToolRelationshipEvidence(
                person_id=ada.id,
                tool_name="Zulu",
                relationship_type=PERSON_REL_AUTHOR,
                evidence_payload={"audit": "private"},
                evidence_url="https://example.test/",
            )
        )
        for name, label in (
            ("Zulu", "ada"),
            ("Alpha", "ada"),
            ("élan", "ada"),
            ("ambiguous", "shared"),
            ("old", "ada"),
        ):
            s.add(
                UnresolvedAttributionEvidence(
                    tool_name=name,
                    observed_label=label,
                    normalized_label=label,
                    relationship_type=PERSON_REL_AUTHOR,
                    source="test",
                    evidence_payload={"audit": "private"},
                    expires_at=utcnow() - timedelta(days=1) if name == "old" else None,
                )
            )

    for page, expected in ((1, ["Alpha", "Zulu"]), (9, ["alpha", "élan"])):
        with db.session_scope() as s, reads() as queries:
            result = people_index.person_detail(s, ada.public_id, people_index.PersonToolPage(page=page, page_size=2))
        assert result and result["profile"] == {} and result["toolCount"] == 4
        tools = result["tools"]
        assert isinstance(tools, dict)
        assert [row["name"] for row in tools["results"]] == expected
        if page == 1:
            assert tools["results"][0]["relationships"][0]["candidateOnly"]
            assert len(tools["results"][1]["relationships"]) == 1
            assert tools["results"][1]["relationships"][0]["evidence"][0]["available"]
        (paged,) = [query for query in queries if " union " in query.sql and "limit" in query.sql]
        assert "order by" in paged.sql and paged.params[-2:] == (2, 0 if page == 1 else 2)
        (candidates,) = [query for query in queries if "observed_label" in query.columns]
        assert "tool_name in (" in candidates.sql and set(expected) <= set(candidates.params)
        assert all("visibility =" in q.sql for q in queries if "bio" in q.columns)
        assert all(
            q.columns.isdisjoint(
                {"canonical_key", "evidence_payload", "card_record", "search_text", "validation", "cached_path"}
            )
            for q in queries
        )
        for table, fields in (
            ("canonical_tool_cache", {"tool_name", "record"}),
            ("catalog_tool_projection", {"tool_name", "effective_record"}),
            ("tool_asset_cache", {"tool_name", "status"}),
        ):
            assert [q.columns for q in queries if f"from {table} " in q.sql] == [fields]

    with db.session_scope() as s, reads() as queries:
        summary = people_index.public_people_summary(s, "Zulu")
        assert summary["people"][0]["profile"] == {}
        assert any("bio" in q.columns and "visibility =" in q.sql for q in queries)
        assert all("evidence_payload" not in q.columns for q in queries)

    with db.session_scope() as s, reads() as queries:
        directory = people_index.search_people_directory(s, people_index.PeopleDirectoryQuery(query="Ada"))
        assert directory["results"][0]["relationshipSummary"]["relationshipCount"] == 4
        assert directory["results"][0]["relationshipSummary"]["verifiedRelationshipCount"] == 1
        assert all(q.columns.isdisjoint({"observed_label", "evidence_payload", "canonical_key"}) for q in queries)

    with db.session_scope() as s, reads() as queries:
        assert people_index.resolve_legacy_handle(s, "Ada")["status"] == "resolved"
        assert people_index.resolve_legacy_handle(s, "Shared")["status"] == "ambiguous"
        assert people_index.public_profiles_for_wiki_usernames(s, {"ada"})["ada"][0] == ada.public_id
        assert all(q.columns.isdisjoint({"last_seen_at", "retired_at", "canonical_key"}) for q in queries)


def test_account_link_grant_presence_and_export_do_not_hydrate_credentials(monkeypatch: pytest.MonkeyPatch) -> None:
    person = Person(id=1, canonical_key="local:1")
    user = User(id=1, person_id=1, username="Ada", wm_sub="1")
    monkeypatch.setattr(account_linking, "_person_for_user", lambda *_args: person)
    monkeypatch.setattr(account_linking, "SSH_KEYGEN", __file__)
    with db.session_scope() as s:
        s.add_all(
            [
                user,
                person,
                ToolhubToken(user_id=1, access_token="unused", refresh_token="unused"),
                ToolforgeAccountProjection(uid_number="7", uid="ada", developer_username="Ada", ssh_key_count=1),
                PersonAccountBinding(person_id=1, provider="toolforge", external_id="7", evidence={"unused": True}),
                ToolhubAccountProjection(toolhub_user_id="1", username="Ada"),
                PersonIdentifier(
                    person_id=1, namespace=people_index.NS_TOOLHUB_USER_ID, value="1", normalized_value="1"
                ),
                ToolAuthorKey(user_id=1, toolhub_username="Ada", key_id="key", public_key="public"),
                DigestSubscription(user_id=1, channel="wiki", cadence="weekly", last_error="unused"),
                ToolRelationshipEvidence(
                    person_id=1,
                    tool_name="tool",
                    relationship_type=PERSON_REL_AUTHOR,
                    source=maintainer_index.SOURCE_AUTHOR_CLAIM,
                    evidence_payload={"unused": True},
                ),
            ]
        )
    with db.session_scope() as s, reads() as queries:
        assert user_repository.official_writes_enabled(s, 1)
        assert not user_repository.official_writes_enabled(s, 2)
        assert [q.columns for q in queries] == [{"user_id"}, {"user_id"}]
        assert user_repository.linked_person(s, None) is None
        assert user_repository.activity_summary(s, None) is None
        linked = user_repository.linked_person(s, 1)
        assert linked is not None
        assert user_repository.activity_summary(s, linked) is None
        assert [row.tool_name for row in user_repository.claim_evidence(s, linked)] == ["tool"]
        assert [row.public_key for row in user_repository.export_keys(s, ToolAuthorKey.user_id == 1)] == ["public"]
        assert [row.cadence for row in user_repository.subscriptions(s, 1)] == ["weekly"]
        assert all(q.columns.isdisjoint({"canonical_key", "evidence_payload", "last_error"}) for q in queries)

    with db.session_scope() as s, reads() as queries:
        proof = account_linking.link_state(s, user)["proofMethods"]
        assert isinstance(proof, dict) and proof["toolforgeSshSignature"]
        assert any("exists (" in q.sql for q in queries)
        assert all(q.columns.isdisjoint({"evidence", "wikimedia_global_name", "verified_by_user_id"}) for q in queries)

    with db.session_scope() as s, reads() as queries:
        accounts = account_directory.search_accounts(s, account_directory.AccountDirectoryQuery())
        assert accounts["results"][0]["personId"] == person.public_id
        detail = account_directory.account_detail(s, "1")
        assert detail and detail["personId"] == person.public_id
        assert all(
            q.columns.isdisjoint({"canonical_key", "normalized_value", "generation", "groups_search", "pages_fetched"})
            for q in queries
        )


def test_account_tool_and_script_read_columns() -> None:
    with db.session_scope() as s, reads() as queries:
        profile_repository.person_relationships(s, 1)
        profile_repository.canonical_records(s, ["tool"])
        profile_repository.owned_scripts(s, {"Ada"}, 20)
        profile_repository.script_records(s, ["tool"])
        assert [q.columns for q in queries] == [
            {"id", "tool_name", "relationship_type", "verification_status", "confidence", "evidence_count"},
            {"tool_name", "record"},
            {"id", "wiki", "owner", "basename"},
            {"tool_name", "record", "source_url"},
            {"tool_name", "projection_version", "effective_record", "provenance"},
        ]
