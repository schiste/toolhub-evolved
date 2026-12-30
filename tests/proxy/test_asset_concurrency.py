# SPDX-License-Identifier: GPL-3.0-or-later
"""Concurrent icon publication and source changes while a download is in flight."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier
from unittest.mock import Mock

import pytest
from sqlalchemy import create_engine
from sqlalchemy.dialects import mysql
from sqlalchemy.orm import sessionmaker

from backend import db, outbound, tool_assets
from backend.models import Base, CatalogToolProjection, ToolAssetCache

ICON = "https://example.test/first.png"
NEW_ICON = "https://example.test/new.png"
WRITERS = 10


@pytest.fixture(autouse=True)
def cache(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'icons.sqlite'}", pool_size=WRITERS, connect_args={"timeout": 30})
    Base.metadata.create_all(engine, tables=[CatalogToolProjection.__table__, ToolAssetCache.__table__])
    monkeypatch.setattr(db, "_session_factory", sessionmaker(engine, expire_on_commit=False))
    monkeypatch.setenv("TOOLHUB_ASSET_CACHE_DIR", str(tmp_path / "icons"))
    with db.session_scope() as session:
        session.add(CatalogToolProjection(tool_name="alpha", effective_record={"icon": ICON}))
    yield
    engine.dispose()


def test_ten_publications_close_distinct_files_before_replacing(monkeypatch):
    body = b"bounded-icon" * 100
    ready = Barrier(WRITERS, timeout=30)
    temporary_names = set()
    replace = Path.replace

    def publish(source, target):
        assert source.parent == target.parent
        assert source.read_bytes() == body
        temporary_names.add(source)
        ready.wait()
        result = replace(source, target)
        assert target.read_bytes() == body
        return result

    monkeypatch.setattr(Path, "replace", publish)
    with ThreadPoolExecutor(max_workers=WRITERS) as pool:
        results = list(pool.map(lambda _: tool_assets._store_file(body, ".png"), range(WRITERS)))
    assert len(temporary_names) == WRITERS
    assert len(set(results)) == 1
    assert list(tool_assets.cache_dir().iterdir()) == [Path(results[0][1])]


def test_failed_replace_leaves_no_temporary_file(monkeypatch):
    def fail(source, target):
        raise OSError("disk unavailable")

    monkeypatch.setattr(Path, "replace", fail)
    with pytest.raises(OSError, match="disk unavailable"):
        tool_assets._store_file(b"asset", ".png")
    assert not list(tool_assets.cache_dir().iterdir())


@pytest.mark.parametrize("fails", [True, False])
def test_superseded_download_cannot_overwrite_current_asset(monkeypatch, fails):
    def fetch(_session, url):
        with db.session_scope() as session:
            session.get(CatalogToolProjection, "alpha").effective_record = {"icon": NEW_ICON}
            session.add(ToolAssetCache(tool_name="alpha", source_url=NEW_ICON, status="ready", sha256="current"))
        if fails:
            raise OSError("stale failure")
        return outbound.BoundedResponse(
            body=b"old", url=url, content_type="image/png", etag=None, last_modified=None
        ), ".png"

    monkeypatch.setattr(tool_assets, "_fetch_icon", fetch)
    assert tool_assets.refresh_tool("alpha")["status"] == "skipped"
    assert not list(tool_assets.cache_dir().glob("*.png"))
    with db.session_scope() as session:
        row = session.get(ToolAssetCache, "alpha")
        assert (row.source_url, row.status, row.sha256, row.attempts) == (NEW_ICON, "ready", "current", 0)


def test_settlement_rechecks_blank_icon_after_scan():
    assert tool_assets._settle_missing([("alpha", "official_toolhub")]) == 0
    with db.session_scope() as session:
        assert session.get(ToolAssetCache, "alpha") is None


def test_mysql_rechecks_the_projection_under_lock():
    session = Mock()
    session.get_bind.return_value.dialect = mysql.dialect()
    session.execute.return_value = []
    assert tool_assets._locked_sources(session, ["alpha"]) == {}
    statement = session.execute.call_args.args[0]
    sql = str(statement.compile(dialect=mysql.dialect()))
    assert "FOR UPDATE" in sql
    assert "search_text" not in sql


def test_new_source_between_empty_read_and_settlement_is_skipped(monkeypatch):
    with db.session_scope() as session:
        session.get(CatalogToolProjection, "alpha").effective_record = {}
    settle = tool_assets._settle_missing

    def change_source(entries):
        with db.session_scope() as session:
            session.get(CatalogToolProjection, "alpha").effective_record = {"icon": NEW_ICON}
        return settle(entries)

    monkeypatch.setattr(tool_assets, "_settle_missing", change_source)
    assert tool_assets.refresh_tool("alpha")["status"] == "skipped"
    with db.session_scope() as session:
        assert session.get(ToolAssetCache, "alpha") is None


def test_storage_failure_leaves_retryable_row(monkeypatch):
    def fail(_body, _suffix):
        raise OSError("no space")

    response = outbound.BoundedResponse(
        body=b"image", url=ICON, content_type="image/png", etag=None, last_modified=None
    )
    monkeypatch.setattr(tool_assets, "_fetch_icon", lambda *_args: (response, ".png"))
    monkeypatch.setattr(tool_assets, "_store_file", fail)
    assert tool_assets.refresh_tool("alpha") == {"toolName": "alpha", "status": "error", "error": "no space"}
    with db.session_scope() as session:
        row = session.get(ToolAssetCache, "alpha")
        assert row.attempts == 1 and row.next_attempt_at is not None
        assert row.cached_path == ""
