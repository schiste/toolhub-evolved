# SPDX-License-Identifier: GPL-3.0-or-later
"""Competing writers against independent database connections."""

from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import timedelta
from threading import Barrier, Event
from unittest.mock import Mock

import pytest
from sqlalchemy.dialects import mysql

from backend import api_cache, cache_writes, db, list_revisions
from backend.models import ApiCacheMeta, ListRevisionChange, MutationLease, utcnow


@pytest.fixture
def database(tmp_path):
    db.configure(f"sqlite:///{tmp_path}/cache.sqlite")
    for model in (ApiCacheMeta, MutationLease, ListRevisionChange, api_cache.ApiCache):
        model.__table__.create(db.engine())
    yield
    db.engine().dispose()


def test_recent_poll_claim_is_unique_even_when_interval_elapses(database, monkeypatch):
    monkeypatch.setattr(api_cache, "RECENT_POLL_SECONDS", 0)
    start = Barrier(10)
    calls = []
    finish = Event()

    def fetch():
        calls.append(1)
        assert finish.wait(timeout=45)
        return [{"id": 1}]

    def run():
        start.wait(timeout=45)
        return api_cache.maybe_poll_recent_changes(fetch)

    with ThreadPoolExecutor(max_workers=10) as pool:
        results = as_completed([pool.submit(run) for _ in range(10)], timeout=45)
        try:
            assert [next(results).result() for _ in range(9)] == [0] * 9
        finally:
            finish.set()
        assert next(results).result() == 0
    assert calls == [1]
    with db.session_scope() as s:
        assert s.get(ApiCacheMeta, "recent_latest_marker")


def test_revision_error_cannot_erase_a_success(database):
    start = Barrier(10)

    def write(i):
        start.wait(timeout=45)
        if i == 0:
            list_revisions._store(5, 2, (["sample"], []))
        else:
            list_revisions._store(5, 2, ([], []), reason="retry", error="failed")

    with ThreadPoolExecutor(max_workers=10) as pool:
        list(pool.map(write, range(10)))
    list_revisions._store(5, 2, ([], []), error="late")
    with db.session_scope() as s:
        row = s.get(ListRevisionChange, 5)
        assert row.added == ["sample"] and row.last_error is None


def test_sweep_removes_abandoned_reservations_only(database):
    with db.session_scope() as s:
        for delta in (-1, 1):
            s.add(MutationLease(resource=str(delta), owner="worker", expires_at=utcnow() + timedelta(days=delta)))
    assert api_cache.purge_expired() == 0
    with db.session_scope() as s:
        assert s.query(MutationLease).one().resource == "1"


@pytest.mark.parametrize("error", [None, "failed"])
def test_mysql_upsert_keeps_old_error_condition_until_last_assignment(error):
    s = Mock()
    s.get_bind.return_value.dialect.name = "mariadb"
    cache_writes.store(
        s,
        ListRevisionChange(
            revision_id=1, list_id=1, fetched_at=utcnow(), added=[], removed=[], reason="", last_error=error
        ),
    )
    sql = str(s.execute.call_args.args[0].compile(dialect=mysql.dialect()))
    assert "ON DUPLICATE KEY UPDATE" in sql
    assert ("CASE WHEN" in sql) == bool(error)
    assert sql.index("last_error =") > sql.index("added =")
