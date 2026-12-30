# SPDX-License-Identifier: GPL-3.0-or-later
"""One repository scan owns a tool and its failure records until it commits."""

import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import timedelta
from pathlib import Path
from threading import Barrier, Event, Lock

import pytest
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError, SQLAlchemyError

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "proxy"))

import repository_scan as scanner  # noqa: E402
from backend import db  # noqa: E402
from backend.models import MutationLease, RepositoryAnalysisState, utcnow  # noqa: E402


def test_overlapping_scanners_defer_the_same_tool_without_blocking_others(tmp_path, monkeypatch):
    db.configure(f"sqlite:///{tmp_path / 'scanner.sqlite'}", concurrency=10)
    db.init_schema()
    ready = Barrier(10)
    release = Event()
    lock = Lock()
    calls = []

    def scan(name, record, *, force):
        with lock:
            calls.append(name)
            first = len(calls) == 1
        if first:
            # Leave one scan in provider I/O until every competing worker has
            # returned. The other tool must still be able to make progress.
            assert release.wait(60)
        return "analyzed"

    monkeypatch.setattr(scanner, "scan_tool", scan)

    def invoke(_index):
        ready.wait(timeout=60)
        return scanner._scan_one("alpha", {}, scanner._new_results(), force=True)

    with ThreadPoolExecutor(max_workers=10) as pool:
        futures = [pool.submit(invoke, i) for i in range(10)]
        try:
            completed = as_completed(futures, timeout=60)
            assert [next(completed).result() for _ in range(9)] == ["skipped"] * 9
            assert scanner._scan_one("beta", {}, scanner._new_results(), force=True) == "analyzed"
        finally:
            release.set()
        assert next(completed).result() == "analyzed"
    assert calls == ["alpha", "beta"]
    with db.session_scope() as session:
        assert not session.scalars(select(MutationLease)).all()


def test_expired_scan_cannot_stamp_failure_after_another_owner_takes_over(monkeypatch):
    db.configure("sqlite://")
    db.init_schema()

    def scan(name, record, *, force):
        with db.engine().begin() as connection:
            connection.execute(update(MutationLease).values(owner="successor", expires_at=utcnow() + timedelta(minutes=3)))
        with db.session_scope() as session:
            session.add(RepositoryAnalysisState(tool_name=name, status="error"))
        return "error"

    monkeypatch.setattr(scanner, "scan_tool", scan)
    results = scanner._new_results()
    assert scanner._scan_one("alpha", {}, results, force=False) == "skipped"
    assert results["skipped"] == 1 and results["error"] == 0
    with db.session_scope() as session:
        assert session.get(RepositoryAnalysisState, "alpha") is None
        assert session.scalars(select(MutationLease.owner)).one() == "successor"


def test_scanner_principal_created_by_another_tool_is_reused(monkeypatch):
    from backend.models import User

    db.configure("sqlite://")
    db.init_schema()
    with db.session_scope() as session:
        winner = scanner._scanner_user(session)
        winner_id = winner.id
        assert scanner._scanner_user(session) is winner
    with db.session_scope() as session:
        # Simulate the missing-key read just before the other insert commits.
        execute = session.execute
        stale = execute(select(User).where(User.id == -1))
        monkeypatch.setattr(session, "execute", lambda stmt: stale)
        assert scanner._scanner_user(session).id == winner_id


def test_unrelated_principal_insert_errors_are_not_absorbed(monkeypatch):
    db.configure("sqlite://")
    db.init_schema()

    def fail_insert(*args, **kwargs):
        raise IntegrityError("insert", {}, ValueError("unrelated"))

    with db.session_scope() as session:
        with monkeypatch.context() as patch:
            patch.setattr(session, "add", fail_insert)
            with pytest.raises(IntegrityError, match="unrelated"):
                scanner._scanner_user(session)


def test_failed_diagnostics_do_not_lose_the_scanner_lease(monkeypatch, capsys):
    db.configure("sqlite://")
    db.init_schema()

    def failed_scan(*args, **kwargs):
        raise ValueError("invalid project")

    def failed_write(*args):
        with db.session_scope() as session:
            assert session.get(MutationLease, scanner._scan_resource("example")) is not None
        raise SQLAlchemyError("private query")

    monkeypatch.setattr(scanner, "scan_tool", failed_scan)
    monkeypatch.setattr(scanner, "_save_failure", failed_write)
    results = scanner._new_results()
    assert scanner._scan_one("example", {}, results, force=True) == "error"
    assert results["error"] == 1
    assert "could not record" in capsys.readouterr().err
    with db.session_scope() as session:
        assert not session.scalars(select(MutationLease)).all()
