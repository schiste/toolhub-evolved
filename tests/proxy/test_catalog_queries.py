# SPDX-License-Identifier: GPL-3.0-or-later
"""Query budgets and response invariants for the public catalog reads."""

from contextlib import contextmanager
from datetime import timedelta

import pytest
from flask import Flask
from sqlalchemy import event

import backend
from backend import (
    authz,
    db,
    discovery_repository,
    recent_owners,
    requested_keys,
    security,
    sync,
    v1_tools,
)
from backend.models import (
    CanonicalToolCache,
    CatalogCuration,
    CatalogFacetValue,
    ToolEvent,
    ToolOwnerCache,
    ToolThanks,
    User,
    utcnow,
)


@pytest.fixture
def client():
    app = Flask(__name__)
    backend.register(
        app,
        db_url="sqlite://",
        secret_key="test-secret",
        trusted_hosts=backend.LOCAL_TRUSTED_HOSTS + backend.DEFAULT_TRUSTED_HOSTS,
    )
    app.config.update(TESTING=True, SESSION_COOKIE_SECURE=False)
    security.clear_rate_limits()
    return app.test_client()


@contextmanager
def _reads():
    statements = []

    def record(_conn, _cursor, statement, *_args):
        if statement.lstrip().startswith("SELECT"):
            statements.append(statement)

    engine = db.engine()
    event.listen(engine, "before_cursor_execute", record)
    try:
        yield statements
    finally:
        event.remove(engine, "before_cursor_execute", record)


def _cached(name, owner, *, stale=False):
    now = utcnow()
    return ToolOwnerCache(
        tool_name=name,
        owner=owner,
        expires_at=now + timedelta(hours=-1 if stale else 1),
        stale_until=now + timedelta(days=1),
    )


@pytest.mark.parametrize("size", [1, 50])
def test_owner_cache_hits_need_one_read(client, size):
    names = [f"name-{i}" for i in range(size)]
    with db.session_scope() as session:
        session.add_all(_cached(name, name) for name in names)
    with _reads() as reads:
        result = recent_owners.resolve_owners(names)
    assert len(reads) == 1 and "tool_owner_cache" in reads[0]
    assert list(result["owners"].values()) == names


@pytest.mark.parametrize("budget", [1, 10, None])
def test_owner_refresh_batches_in_request_order_and_skips_deferred_names(client, budget):
    names = [f"name-{i}" for i in reversed(range(48))]
    now = utcnow()
    with db.session_scope() as session:
        session.add_all([_cached("warm", "hit"), _cached("negative", ""), _cached(names[0], "old", stale=True)])
        session.add_all(
            CanonicalToolCache(tool_name=name, record={"author": name}, expires_at=now, stale_until=now)
            for name in names
        )
    with _reads() as reads:
        result = recent_owners.resolve_owners(["warm", "negative", "WARM", *names], fetch_budget=budget)
    assert len(reads) == 2
    assert "tool_owner_cache" in reads[0] and "canonical_tool_cache" in reads[1]
    assert list(result["owners"]) == ["warm", "negative", *names]
    assert result["owners"]["warm"] == "hit" and result["meta"]["negative"]["cached"]
    assert all(result["owners"][name] == name for name in names[:budget])
    with db.session_scope() as session:
        for name in names[budget:] if budget is not None else []:
            assert result["meta"][name] == {"source": "deferred", "cached": False, "stale": False}
            assert session.get(ToolOwnerCache, name) is None


def test_owner_error_rechecks_cache_after_failed_replica_read(client, monkeypatch):
    with db.session_scope() as session:
        session.add(_cached("stale", "last known", stale=True))

    def fail(names):
        assert names == ["stale", "raced", "missing"]
        with db.session_scope() as session:
            session.add(_cached("raced", "new"))
        raise RuntimeError("unavailable")

    monkeypatch.setattr(recent_owners.canonical_tools, "tools_by_name", fail)
    result = recent_owners.resolve_owners(["stale", "raced", "missing"])
    assert result["owners"] == {"stale": "last known", "raced": "new", "missing": ""}
    assert result["meta"]["stale"]["stale"] and not result["meta"]["raced"]["stale"]
    assert result["meta"]["missing"]["source"] == "local_catalog_error"
    with db.session_scope() as session:
        assert all(session.get(ToolOwnerCache, n).last_error == "local catalog read failed" for n in result["owners"])


def test_empty_owner_request_and_no_budget(client):
    with _reads() as reads:
        assert recent_owners.resolve_owners([])["count"] == 0
    assert not reads
    with _reads() as reads:
        assert recent_owners.resolve_owners(["unknown"], fetch_budget=0)["meta"]["unknown"]["source"] == "deferred"
    assert len(reads) == 1


def test_batched_names_obey_database_equality(client):
    # Simulate a case-insensitive production key on SQLite.
    with db.session_scope() as session:
        session.connection().exec_driver_sql(
            "CREATE TEMP TABLE tool_owner_cache (tool_name TEXT COLLATE NOCASE PRIMARY KEY, owner, source, "
            "fetched_at, expires_at, stale_until, last_error)"
        )
        session.add(_cached("Case", "Ada"))
        session.flush()
        names = ["case", *(f"missing-{i}" for i in range(requested_keys.BATCH_SIZE - 1)), "CASE"]
        with _reads() as reads:
            result = requested_keys.load_tools(session, ToolOwnerCache, names)
        assert len(reads) == 2
        assert set(result) == {"case", "CASE"}
        assert result["case"] is result["CASE"]


@pytest.mark.parametrize("size,expected", [(0, 0), (1, 1), (40, 1), (101, 2)])
def test_dependency_expansion_reads_once_per_chunk(client, size, expected):
    packages = [f"lib-{i}" for i in range(size)]
    with db.session_scope() as session:
        session.add_all(
            CatalogFacetValue(tool_name="one", field="dependency", value=f"npm:{package}") for package in packages
        )
    with db.session_scope() as session, _reads() as reads:
        result = discovery_repository.dependency_values(session, ["pypi:pinned", *packages, *packages])
    assert len(reads) == expected
    assert sorted(result) == sorted(["pypi:pinned", *(f"npm:{name}" for name in packages)])


@pytest.mark.parametrize("owner_rows", [0, 1, 49])
def test_review_queue_only_loads_owner_tools_once(client, owner_rows):
    now = utcnow()
    source_url = "https://example.test/script"
    with db.session_scope() as session:
        user = User(username="Reviewer", wm_sub="1", role=authz.ROLE_ADMIN)
        session.add(user)
        session.flush()
        session.add(
            CanonicalToolCache(
                tool_name="known",
                record={"title": "Original"},
                source=sync.SOURCE_WIKI_USERSCRIPT,
                source_url=source_url,
                expires_at=now,
                stale_until=now,
            )
        )
        session.add(CatalogCuration(tool_name="other", created_by_user_id=user.id, modified_at=now))
        for index in range(owner_rows):
            session.add(
                CatalogCuration(
                    tool_name="missing" if index % 2 else "known",
                    created_by_user_id=user.id,
                    patch={"title": "Edited"},
                    edit_kind=sync.CURATION_KIND_WIKI_USERSCRIPT_OWNER,
                    owner_proof={"sourceUrl": source_url},
                    base_source_values={"title": "Original"},
                    modified_at=now,
                )
            )
    with client.session_transaction() as state:
        state.update(uid=user.id, epoch=user.session_epoch)
    with _reads() as reads:
        response = client.get("/v1/moderation/public-data/")
    assert response.status_code == 200
    assert sum("canonical_tool_cache" in q for q in reads) == int(bool(owner_rows))
    rows = response.get_json()["results"]
    assert [row["id"] for row in rows] == list(range(owner_rows + 1, 0, -1))
    assert "conflictFields" not in rows[-1]["data"]
    assert [row["data"]["conflictFields"] for row in rows[:-1]] == [
        ["title"] if i % 2 else [] for i in reversed(range(owner_rows))
    ]


@pytest.mark.parametrize("viewer", [None, 1, 2, 3])
def test_signal_counts_share_one_thanks_query(client, viewer, monkeypatch):
    now = utcnow()
    monkeypatch.setattr(v1_tools, "utcnow", lambda: now)
    with db.session_scope() as session:
        session.add_all(User(id=i, username=f"user{i}", wm_sub=str(i)) for i in range(1, 4))
        session.flush()
        session.add_all(
            [
                ToolThanks(tool_name="a", user_id=1),
                ToolThanks(tool_name="a", user_id=2, active=False),
                ToolThanks(tool_name="a", user_id=3, review_status=sync.REVIEW_PENDING),
                ToolThanks(tool_name="b", user_id=2),
            ]
        )
        for days in (0, 30, 31):
            session.add(
                ToolEvent(tool_name="a", event_type="view", day=(now - timedelta(days=days)).date().isoformat())
            )
    if viewer:
        with client.session_transaction() as state:
            state.update(uid=viewer, epoch=0)
    with _reads() as reads:
        data = client.get("/v1/tools/a/signals/").get_json()
    counts = [q for q in reads if "tool_thanks" in q or "tool_events" in q]
    assert len(counts) == 1 and "tool_thanks" in counts[0] and "tool_events" in counts[0]
    assert data["thanks"]["count"] == 1
    assert data["thanks"]["userThanked"] is (viewer == 1)
    assert data["usage30d"]["count"] == 2
