# SPDX-License-Identifier: GPL-3.0-or-later
"""Direct and retried writes use one validation and publication policy."""

import pytest
from flask import Flask
from sqlalchemy import select

import backend
from backend import db, security, v1_common, v1_write
from backend.models import CrawlerUrl, ToolList, ToolOverlay, User

HEADERS = {"X-CSRF-Token": "tok"}


@pytest.fixture
def client():
    app = Flask(__name__)
    backend.register(
        app,
        db_url="sqlite://",
        secret_key="test",
        trusted_hosts=backend.LOCAL_TRUSTED_HOSTS + backend.DEFAULT_TRUSTED_HOSTS,
    )
    app.config.update(TESTING=True, SESSION_COOKIE_SECURE=False)
    security.clear_rate_limits()
    with db.session_scope() as s:
        s.add(User(id=1, wm_sub="1", username="Ada"))
    client = app.test_client()
    with client.session_transaction() as state:
        state.update(uid=1, epoch=0, csrf="tok")
    yield client
    db.engine().dispose()


@pytest.fixture
def calls(monkeypatch):
    calls = []

    def provider(user, method, path, payload):
        calls.append((method, path, payload))
        return {"ok": True, "toolhub": {"id": 27}, "status": 200, "lastSyncedAt": "2026-01-01T00:00:00Z"}, None

    monkeypatch.setattr(v1_write, "_attempt_official_write", provider)
    return calls


def test_invalid_saved_data_is_not_published_or_removed(client, calls):
    with db.session_scope() as s:
        s.add(CrawlerUrl(id=1, user_id=1, created_by_user_id=1, url="https://"))
        s.add(ToolList(client_id="draft", user_id=1, created_by_user_id=1, title="   ", tools=["a"]))
        s.add(ToolList(client_id="corrupt", user_id=1, created_by_user_id=1, title="List", tools="broken"))
    for path in ["crawler/urls/1", "lists/draft", "lists/corrupt"]:
        assert client.post(f"/v1/write/{path}/retry/", headers=HEADERS).status_code == 400
    assert not calls
    with db.session_scope() as s:
        assert s.get(CrawlerUrl, 1).enabled
        assert s.get(ToolList, "corrupt").tools == "broken"
        assert s.get(ToolList, "draft").tools == ["a"]


def test_retry_maps_legacy_annotation_aliases_and_limits_as_on_first_send(client, calls):
    patch = {"tool_type": "bot", "audiences": "malformed", "tasks": ["x" * 300] * 60}
    with db.session_scope() as s:
        s.add(ToolOverlay(kind="annos", tool_name="abc", user_id=1, created_by_user_id=1, patch=patch))
    retry = client.post("/v1/write/tools/abc/retry/", json={"kind": "annotations"}, headers=HEADERS)
    assert retry.status_code == 200
    assert client.put("/v1/write/tools/abc/annotations/", json=patch, headers=HEADERS).status_code == 200
    assert calls[0] == calls[1]
    assert calls[0][2]["tasks"] == ["x" * 255] * 50
    assert calls[0][2]["tool_type"] == "bot"
    assert calls[0][2]["audiences"] == []


def test_retry_bounds_list_and_preserves_saved_client_id_and_official_destination(client, calls):
    with db.session_scope() as s:
        s.add(
            ToolList(
                client_id="draft",
                user_id=1,
                created_by_user_id=1,
                official_list_id=27,
                title="  My list ",
                description="x" * 6000,
                tools=["abc"] * 501,
            )
        )
    assert client.post("/v1/write/lists/draft/retry/", headers=HEADERS).status_code == 200
    assert calls[0][:2] == ("PUT", "/api/lists/27/")
    assert calls[0][2]["title"] == "My list"
    assert calls[0][2]["description"] == "x" * 5000
    assert len(calls[0][2]["tools"]) == 500
    with db.session_scope() as s:
        assert s.get(ToolList, "draft").official_list_id == 27


def test_crawler_overlay_rejects_bad_urls_and_string_flags_before_replace(client):
    def save(rows):
        return client.put("/v1/overlay/crawlerUrls", headers=HEADERS, json=rows)

    url = "https://example.test/record"
    assert save([{"url": url, "enabled": 0}]).status_code == 200
    for invalid in [{"url": "https://"}, {"url": url, "enabled": "false"}, {"url": "https://a b"}]:
        assert save([{"url": "https://other.example"}, invalid]).status_code == 400
    with db.session_scope() as s:
        row = s.scalars(select(CrawlerUrl)).one()
        assert row.url == url and not row.enabled


def test_tool_url_cannot_lack_host_or_include_embedded_spaces():
    for url in ["https://", "https://exam ple.org", "https://[", "https://example.test/" + "x" * 2000]:
        assert v1_common.clean_tool_record({"url": url, "title": "Title", "description": "d"}) is None
