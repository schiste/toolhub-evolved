# SPDX-License-Identifier: GPL-3.0-or-later
"""Admission, expiry and owner fencing on distinct database connections."""

from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from threading import Barrier, Event

import pytest
from sqlalchemy.exc import IntegrityError

from backend import db, mutation_lease as lease
from backend.models import MutationLease, utcnow


@pytest.fixture
def database(tmp_path):
    db.configure(f"sqlite:///{tmp_path}/leases.sqlite")
    MutationLease.__table__.create(db.engine())
    yield
    db.engine().dispose()


def test_single_admission_and_release(database):
    start = Barrier(10)
    release = Event()

    def writer(_):
        start.wait(timeout=30)
        try:
            with lease.hold(db.session_scope, {"account:1:lists", "list:one"}):
                assert release.wait(timeout=45)
                return True
        except lease.MutationConflictError:
            return False

    from concurrent.futures import as_completed

    with ThreadPoolExecutor(max_workers=10) as pool:
        futures = [pool.submit(writer, n) for n in range(10)]
        completed = as_completed(futures, timeout=45)
        try:
            assert [next(completed).result() for _ in range(9)] == [False] * 9
        finally:
            release.set()
        assert next(completed).result() is True
    with lease.hold(db.session_scope, {"list:one"}):
        with db.session_scope() as s:
            assert s.get(MutationLease, "list:one")


def test_reclaim_expired_reservation(database):
    with db.session_scope() as s:
        s.add(MutationLease(resource="key", owner="abandoned", expires_at=utcnow() - timedelta(days=1)))
    with lease.hold(db.session_scope, {"key"}):
        with db.session_scope() as s:
            assert s.get(MutationLease, "key").owner != "abandoned"


def test_late_cleanup_never_releases_new_owner(database):
    with lease.hold(db.session_scope, {"key"}):
        with db.engine().begin() as connection:
            connection.execute(MutationLease.__table__.update().values(owner="successor"))
        with pytest.raises(lease.MutationConflictError), db.session_scope() as s:
            s.add(MutationLease(resource="stale", owner="obsolete", expires_at=utcnow()))
    with db.session_scope() as s:
        assert s.get(MutationLease, "key").owner == "successor"
        assert s.get(MutationLease, "stale") is None


def test_unrelated_integrity_failure(monkeypatch):
    def broken(*args):
        raise IntegrityError(None, None, Exception("not a duplicate"))

    monkeypatch.setattr(lease, "_insert", broken)
    with pytest.raises(IntegrityError), lease.hold(db.session_scope, {"key"}):
        pytest.fail("unreachable")
    assert lease.duplicate_key(IntegrityError(None, None, Exception(1062)))
