# SPDX-License-Identifier: GPL-3.0-or-later
"""Concurrency checks against a real file database and a fake provider."""

from concurrent.futures import ThreadPoolExecutor, as_completed
from threading import Barrier, Event

import pytest
from flask import Flask

import backend
from backend import db, security, v1_write
from backend.models import ToolList, User

HEADERS = {"X-CSRF-Token": "tok"}


@pytest.fixture
def app(tmp_path):
    app = Flask(__name__)
    backend.register(
        app,
        db_url=f"sqlite:///{tmp_path}/writes.sqlite",
        secret_key="test",
        trusted_hosts=backend.LOCAL_TRUSTED_HOSTS + backend.DEFAULT_TRUSTED_HOSTS,
    )
    app.config.update(TESTING=True, SESSION_COOKIE_SECURE=False)
    security.clear_rate_limits()
    with db.session_scope() as s:
        s.add_all([User(id=i, wm_sub=str(i), username=f"member{i}") for i in [1, 2]])
    yield app
    db.engine().dispose()


def signed(app, uid=1):
    client = app.test_client()
    with client.session_transaction() as state:
        state.update(uid=uid, epoch=0, csrf="tok")
    return client


def test_list_creation_and_retry_across_ten_requests(app, monkeypatch):
    start = Barrier(10)
    release = Event()
    calls = []

    def provider(*args):
        calls.append(args)
        assert release.wait(timeout=60)
        return {"ok": True, "toolhub": {"id": 17}, "status": 201, "lastSyncedAt": "2026-01-01T00:00:00Z"}, None

    monkeypatch.setattr(v1_write, "_attempt_official_write", provider)
    data = {"clientId": "list-1", "title": "Shared", "tools": []}

    def send():
        client = signed(app)
        start.wait(timeout=30)
        return client.post("/v1/write/lists/", json=data, headers=HEADERS)

    with ThreadPoolExecutor(max_workers=10) as pool:
        waiting = as_completed([pool.submit(send) for _ in range(10)], timeout=60)
        try:
            for _ in range(9):
                resp = next(waiting).result()
                assert resp.status_code == 409, resp.data
        finally:
            release.set()
        assert next(waiting).result().status_code == 201
    assert signed(app).post("/v1/write/lists/", json=data, headers=HEADERS).status_code == 409
    assert signed(app, 2).post("/v1/write/lists/", json=data, headers=HEADERS).status_code == 409
    assert signed(app).post("/v1/write/lists/list-1/retry/", headers=HEADERS).status_code == 404
    assert len(calls) == 1
    with db.session_scope() as s:
        assert s.get(ToolList, "list-1").user_id == 1


def test_reject_ambiguous_or_foreign_overlay_before_replacing(app):
    client = signed(app)

    def replace(actor, ids):
        return actor.put(
            "/v1/overlay/lists", json=[{"id": i, "title": "list", "tools": []} for i in ids], headers=HEADERS
        )

    assert replace(client, ["keep"]).status_code == 200
    assert replace(signed(app, 2), ["foreign"]).status_code == 200
    assert replace(client, ["foreign"]).status_code == 409
    assert replace(client, ["duplicate", "duplicate"]).status_code == 409
    with db.session_scope() as s:
        assert {(r.client_id, r.user_id) for r in s.query(ToolList)} == {("keep", 1), ("foreign", 2)}


def test_stale_delete_cannot_remove_an_official_favorite(app):
    from backend.models import Favorite

    with db.session_scope() as s:
        s.add(Favorite(user_id=1, tool_name="demo", sync_status="official"))
    result = signed(app).delete("/v1/write/user/favorites/demo/fallback/", headers=HEADERS)
    assert result.status_code == 404
    with db.session_scope() as s:
        assert s.query(Favorite).count() == 1
