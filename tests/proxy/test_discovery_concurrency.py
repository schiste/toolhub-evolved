# SPDX-License-Identifier: GPL-3.0-or-later
"""Discovery results belong only to the exact candidate that was probed."""

import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier

import pytest
from sqlalchemy import select

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "proxy"))

from backend import db, toolinfo_discovery as discovery  # noqa: E402
from backend.models import ToolinfoDiscovery  # noqa: E402

OLD = "https://example.org/old"
NEW = "https://example.org/new"


@pytest.fixture(autouse=True)
def database(tmp_path, monkeypatch):
    db.configure(f"sqlite:///{tmp_path / 'discovery.sqlite'}", concurrency=10)
    ToolinfoDiscovery.__table__.create(db.engine())
    discovery.ToolinfoDiscoveryMeta.__table__.create(db.engine())
    monkeypatch.setattr(discovery, "_claim_tool_names", lambda limit: [])


def candidate(url):
    return {"tool": {"url": url}}


def test_ten_concurrent_seeders_share_rows_and_keep_input_order():
    ready = Barrier(10)

    def seed(i):
        entries = [("a", candidate(OLD)), ("b", candidate(""))]
        names = dict(entries if i % 2 else entries[::-1])
        ready.wait(timeout=45)
        response = discovery.ensure_pending_for_candidates(names)
        assert list(response) == list(names)
        return response["a"]["status"], response["b"]["status"]

    with ThreadPoolExecutor(max_workers=10) as pool:
        assert list(pool.map(seed, range(10))) == [("pending", "no_url")] * 10
    with db.session_scope() as session:
        assert sorted(session.scalars(select(ToolinfoDiscovery.tool_name))) == ["a", "b"]


@pytest.mark.parametrize("change", ["url", "remove", "delete", "same-url-result"])
def test_discovery_cannot_publish_or_refresh_graph_for_superseded_work(monkeypatch, change):
    discovery.ensure_pending_for_candidates({"tool": candidate(OLD)})
    monkeypatch.setattr(discovery, "seed_from_toolhub_listing", lambda **_: {"seeded": 0, "skipped": 0, "errors": 0})
    refreshed = []
    monkeypatch.setattr(discovery.graph_enrichment, "refresh_tool_names", refreshed.extend)

    def probe(url, session, *, tool_name):
        assert url == OLD
        with db.session_scope() as tx:
            if change == "url":
                discovery.upsert_pending(tx, tool_name=tool_name, tool_url=NEW)
            elif change == "remove":
                discovery.upsert_no_url(tx, tool_name=tool_name, last_error="no URL")
            elif change == "delete":
                tx.delete(tx.scalar(select(ToolinfoDiscovery)))
            else:
                discovery.upsert_result(
                    tx, tool_name=tool_name, tool_url=OLD, result={"status": "found", "method": "new"}
                )
        return {"status": "found", "method": "old"}

    monkeypatch.setattr(discovery, "discover_toolinfo_url", probe)
    summary = discovery.refresh_known_discoveries()
    assert summary["skipped"] == 1 and summary["refreshed"] == 0
    assert not refreshed
    with db.session_scope() as session:
        row = session.scalar(select(ToolinfoDiscovery))
        if change == "delete":
            assert row is None
        elif change == "same-url-result":
            assert row.method == "new"
        else:
            assert row.tool_url == (NEW if change == "url" else "")


@pytest.mark.parametrize("source", ["claim", "listing"])
def test_detail_lookup_cannot_replace_a_candidate_created_during_network_io(monkeypatch, source):
    def detail(name):
        discovery.ensure_pending_for_candidates({name: candidate(NEW)})
        return {"url": OLD}

    monkeypatch.setattr(discovery, "_toolhub_detail_for_name", detail)
    if source == "claim":
        monkeypatch.setattr(
            discovery, "seed_from_toolhub_listing", lambda **_: {"seeded": 0, "skipped": 0, "errors": 0}
        )
        monkeypatch.setattr(discovery, "_claim_tool_names", lambda limit: ["tool"])
        monkeypatch.setattr(discovery, "discover_toolinfo_url", lambda *a, **k: pytest.fail("stale probe"))
        summary = discovery.refresh_known_discoveries()
    else:
        summary = discovery._seed_listing_row({"name": "tool"})
    assert summary["skipped"] == 1 and summary["seeded"] == 0
    with db.session_scope() as session:
        assert session.scalar(select(ToolinfoDiscovery.tool_url)) == NEW


def test_superseded_second_job_is_skipped_before_its_network_request(monkeypatch):
    discovery.ensure_pending_for_candidates({"a": candidate(OLD), "b": candidate(OLD)})
    monkeypatch.setattr(discovery, "seed_from_toolhub_listing", lambda **_: {"seeded": 0, "skipped": 0, "errors": 0})
    monkeypatch.setattr(discovery.graph_enrichment, "refresh_tool_names", lambda _: None)

    def probe(url, session, *, tool_name):
        assert tool_name == "a"
        discovery.ensure_pending_for_candidates({"b": candidate(NEW)})
        return {"status": "found"}

    monkeypatch.setattr(discovery, "discover_toolinfo_url", probe)
    summary = discovery.refresh_known_discoveries()
    assert summary["skipped"] == 1 and summary["refreshed"] == 1


def test_listing_cursor_does_not_regress_during_external_io(monkeypatch):
    def listing(*args, **kwargs):
        with db.session_scope() as tx:
            tx.add(discovery.ToolinfoDiscoveryMeta(key=discovery.TOOLHUB_LIST_CURSOR_KEY, value="7"))
        return [], False

    monkeypatch.setattr(discovery, "_toolhub_tool_listing_page", listing)
    discovery.seed_from_toolhub_listing()
    with db.session_scope() as tx:
        assert discovery._meta_int(tx, discovery.TOOLHUB_LIST_CURSOR_KEY, 1) == 7


def test_mysql_locks_duplicate_key_without_replacing_candidate():
    from types import SimpleNamespace
    from unittest.mock import Mock

    from sqlalchemy.dialects import mysql

    session = Mock()
    dialect = mysql.dialect()
    session.get_bind.return_value = SimpleNamespace(dialect=dialect)
    discovery._insert_missing(session, ToolinfoDiscovery.tool_name, {"tool_name": "abc"})
    statement = session.execute.call_args.args[0]
    sql = str(statement.compile(dialect=dialect))
    assert sql.endswith("ON DUPLICATE KEY UPDATE tool_name = toolinfo_discovery.tool_name")


def test_listing_detail_cannot_override_concurrent_url_change(monkeypatch):
    discovery.ensure_pending_for_candidates({"tool": candidate(OLD)})

    def detail(name):
        discovery.ensure_pending_for_candidates({name: candidate(NEW)})
        return {"url": OLD}

    monkeypatch.setattr(discovery, "_toolhub_detail_for_name", detail)
    assert discovery._seed_listing_row({"name": "tool"}) == {"seeded": 0, "skipped": 1, "errors": 0}
    assert discovery._seed_listing_row({"name": "tool", "url": NEW}) == {"seeded": 0, "skipped": 0, "errors": 0}
    with db.session_scope() as tx:
        assert tx.scalar(select(ToolinfoDiscovery.tool_url)) == NEW
