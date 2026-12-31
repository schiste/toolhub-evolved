# SPDX-License-Identifier: GPL-3.0-or-later
"""Concurrency and lifetime of the graph worker cache."""

from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from functools import partial
from threading import Barrier, Event, local
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from backend import graph_payload as graph


@pytest.fixture(autouse=True)
def isolated_worker(monkeypatch):
    monkeypatch.setattr(graph, "_CACHE", {})
    monkeypatch.setattr(graph, "_REFRESHING", set())
    monkeypatch.setattr(graph.api_cache, "get", Mock(return_value=None))
    monkeypatch.setattr(graph.api_cache, "put_success", Mock())
    monkeypatch.setattr(graph, "build", Mock(return_value={"nodes": [{"id": "new"}], "edges": []}))


def test_ten_cold_readers_share_one_fill_for_a_normalized_variant(monkeypatch):
    # All callers observe the same initial miss before anyone can fill it.
    misses = Barrier(10, timeout=10)
    reader = local()
    lookup = graph._remembered

    def synchronized_lookup(key):
        entry = lookup(key)
        if not getattr(reader, "started", False):
            reader.started = True
            misses.wait()
        return entry

    def request(index):
        return graph.prepared(limit=str(250 + index), group_by="invalid" if index % 2 else "similarity")

    with monkeypatch.context() as patch:
        patch.setattr(graph, "_remembered", synchronized_lookup)
        with ThreadPoolExecutor(max_workers=10) as pool:
            responses = list(pool.map(request, range(10)))

    graph.api_cache.get.assert_called_once_with(graph._cache_url(250, "similarity"), allow_stale=True)
    graph.build.assert_called_once_with(limit=250, group_by="similarity")
    graph.api_cache.put_success.assert_called_once()
    assert all(item is responses[0] for item in responses)
    decoded = graph.payload()
    decoded["nodes"][0]["id"] = "changed"
    assert graph.payload()["nodes"] == [{"id": "new"}]
    assert graph.prepared().body == b'{"edges":[],"nodes":[{"id":"new"}]}'


def test_graph_build_error_leaves_variant_retryable():
    graph.build.side_effect = [RuntimeError("busy"), {"nodes": [], "edges": []}]
    with pytest.raises(RuntimeError, match="busy"):
        graph.payload()
    assert not graph._CACHE
    assert graph.payload() == {"nodes": [], "edges": []}
    graph.api_cache.put_success.assert_called_once()


def test_graph_variants_can_build_concurrently():
    building = Barrier(3, timeout=10)

    def build(limit, group_by):
        building.wait()
        return {"variant": [limit, group_by]}

    graph.build.side_effect = build
    variants = [(250, "project"), (250, "language"), (500, "project")]
    with ThreadPoolExecutor(max_workers=3) as pool:
        results = [pool.submit(graph.payload, limit=limit, group_by=group) for limit, group in variants]
        assert [tuple(result.result()["variant"]) for result in results] == variants


def test_stale_graph_readers_do_not_wait_for_background_rebuild(monkeypatch):
    started = Event()
    release = Event()

    def build(**kwargs):
        started.set()
        assert release.wait(timeout=10)
        return {"nodes": [{"id": "fresh"}], "edges": []}

    graph.build.side_effect = build
    graph.api_cache.get.return_value = SimpleNamespace(body=b'{"nodes":[],"edges":[]}', stale=True)
    with ThreadPoolExecutor(max_workers=1) as pool:
        monkeypatch.setattr(graph, "_EXECUTOR", pool)
        try:
            assert graph.payload()["nodes"] == []
            assert started.wait(timeout=10)
            assert graph.payload()["nodes"] == []
        finally:
            release.set()
    assert graph.payload()["nodes"] == [{"id": "fresh"}]
    graph.build.assert_called_once()
    assert not graph._REFRESHING


def test_forced_rebuild_supersedes_queued_stale_refresh(monkeypatch):
    jobs = []
    executor = SimpleNamespace(submit=lambda worker, *args: jobs.append(partial(worker, *args)))
    monkeypatch.setattr(graph, "_EXECUTOR", executor)
    graph.api_cache.get.return_value = SimpleNamespace(body=b'{"nodes":[],"edges":[]}', stale=True)
    assert graph.payload()["nodes"] == []
    fresh = graph.prepared(force_refresh=True)
    assert fresh.document()["nodes"] == [{"id": "new"}]
    [refresh] = jobs
    refresh()
    assert not graph._REFRESHING
    assert graph.prepared() is fresh
    graph.api_cache.get.assert_called_once()
    graph.build.assert_called_once()


def test_graph_lru_hits_and_replacements_do_not_extend_read_ttl(monkeypatch):
    now = graph.utcnow()
    monkeypatch.setattr(graph, "utcnow", lambda: now)
    monkeypatch.setattr(graph, "GRAPH_CACHE_MAX_ENTRIES", 2)
    first = graph.prepared(limit=250)
    graph.prepared(limit=500)
    now += timedelta(seconds=graph.GRAPH_MEMORY_FRESH_SECONDS - 1)
    assert graph.prepared(limit=250) is first
    graph.prepared(limit=1000)
    assert list(graph._CACHE) == ["250:similarity", "1000:similarity"]
    now += timedelta(seconds=1)
    assert graph.prepared(limit=250) is not first
    assert list(graph._CACHE) == ["1000:similarity", "250:similarity"]
    graph.prepared(limit=1000, force_refresh=True)
    assert list(graph._CACHE) == ["250:similarity", "1000:similarity"]
