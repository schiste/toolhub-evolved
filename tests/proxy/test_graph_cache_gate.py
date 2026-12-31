# SPDX-License-Identifier: GPL-3.0-or-later
"""Exercise the graph cache gate without importing the backend."""

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from tools.check_graph_cache import violations  # noqa: E402


def test_graph_cache_sources():
    assert not list(violations((ROOT / "proxy/backend/graph_payload.py").read_text()))


def test_graph_cache_rejects_unlocked_misses_and_refreshes():
    issues = list(
        violations("""
def prepared():
    _shared_payload(limit, group_by)
    with _CACHE_LOCK:
        return _build_and_store(limit, group_by, cache_key)
def _refresh_worker():
    with _BUILD_LOCKS[other]:
        build()
""")
    )
    assert sorted(line for line, _ in issues) == [3, 5, 8]


def test_graph_cache_rejects_early_check_and_inline_deadlock():
    issues = list(
        violations("""
def prepared():
    _remembered(cache_key)
    with _BUILD_LOCKS[cache_key]:
        _shared_payload(limit, group_by)
        _queue_refresh(limit, group_by, cache_key)
""")
    )
    assert sorted(line for line, _ in issues) == [5, 6]


def test_graph_cache_allows_double_checked_fill_and_deferred_refresh():
    assert not list(
        violations("""
def prepared():
    with _BUILD_LOCKS[cache_key]:
        if _remembered(cache_key):
            return
        if _shared_payload(limit, group_by) is None:
            return _build_and_store(limit, group_by, cache_key)
    _queue_refresh(limit, group_by, cache_key)
def _refresh_worker():
    with _BUILD_LOCKS[cache_key]:
        _build_and_store(limit, group_by, cache_key)
""")
    )
