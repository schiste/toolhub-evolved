# SPDX-License-Identifier: GPL-3.0-or-later
"""Stored data is untrusted even when the process that wrote a row was ours."""

import json
from types import SimpleNamespace

import pytest

from backend import (
    catalog_facets,
    catalog_read,
    graph_payload,
    home_payload,
    snapshot_cache,
    toolhub,
    userscript_coverage,
)


def _session(value):
    row = SimpleNamespace(value=value, updated_at="saved")
    return SimpleNamespace(get=lambda *_: row)


@pytest.mark.parametrize(
    "raw",
    [
        '{"value": NaN}',
        '{"value": -Infinity}',
        '{"value": 1e500}',
        '{"value":' + "[" * 10000 + "]" * 10000 + "}",
        b"\xff",
        None,
    ],
)
def test_unreadable_snapshot_is_a_miss_without_losing_the_existing_row(raw):
    row, payload = snapshot_cache.load(_session(raw), "snapshot")
    assert row.value == raw
    assert payload is None


def test_snapshot_retains_unknown_fields_and_utf8():
    _, payload = snapshot_cache.load(_session('{"name": "Niño", "score": 0.75}'.encode()), "snapshot")
    assert payload == {"name": "Niño", "score": 0.75}


def test_required_toolhub_cache_reads_preserve_arrays_and_raise_on_invalid_json():
    assert toolhub._cached_json_payload(SimpleNamespace(body=b'[1,"row"]')) == [1, "row"]
    with pytest.raises(json.JSONDecodeError):
        toolhub._cached_json_payload(SimpleNamespace(body=b"broken"))


def test_bad_cache_values_do_not_hide_good_collection_rows(monkeypatch):
    docs = [b'{"results":[{"id": 8, "weight": Infinity}]}', b'{"results":[{"id": 8},null]}']
    monkeypatch.setattr(catalog_read.api_cache, "responses_for_path", lambda _, *, strict: [SimpleNamespace(body=d) for d in docs])
    assert catalog_read._cached_rows("/api/recent/") == [{"id": 8}]


def test_non_finite_cache_entries_cannot_reach_the_browser(monkeypatch):
    body = b'{"nodes":[],"edges":[],"lists":[],"weight":1e999}'
    monkeypatch.setattr(home_payload.api_cache, "get", lambda *a, **k: SimpleNamespace(body=body, stale=True))
    assert home_payload._shared(allow_stale=True) is None
    assert graph_payload._shared_payload(4, "similarity") is None


@pytest.mark.parametrize(
    "payload",
    [
        {},
        {"count": 1, "results": []},
        {"count": True, "results": [{}]},
        {"results": ["invalid"]},
        {"results": {}},
        {"results": [], "generatedAt": []},
    ],
)
def test_inconsistent_userscript_rosters_are_cache_misses(payload):
    assert userscript_coverage._cached(_session(json.dumps(payload))) is None


def test_old_rosters_without_optional_metadata_are_still_usable():
    value = {"results": [{"wiki": "meta.wikimedia.org"}]}
    assert userscript_coverage._cached(_session(json.dumps(value))) == (value, "saved")


@pytest.mark.parametrize(
    "facets",
    [
        {"_filter_tool_type": False},
        {"_filter_tool_type": {}},
        {"_filter_tool_type": {"tool_type": {"buckets": "bad"}}},
        {"_filter_tool_type": {"tool_type": {"buckets": [None]}}},
        {"_filter_tool_type": {"tool_type": {"buckets": [{"key": "x", "doc_count": True}]}}},
        {"_filter_tool_type": {"tool_type": {"buckets": [{"key": "x", "doc_count": -1}]}}},
    ],
)
def test_bad_facet_groups_are_cache_misses(facets):
    raw = json.dumps({"version": catalog_facets.CACHE_VERSION, "facets": facets})
    assert catalog_facets.cached_global_payload(_session(raw)) is None


def test_facet_rows_retain_empty_label_fallback_and_legacy_groups():
    facets = catalog_facets.payload_from_rows([("tool_type", "app", None, 2)])
    assert facets["_filter_tool_type"]["tool_type"]["buckets"] == [{"key": "app", "doc_count": 2}]
    partial = {"_filter_tool_type": facets["_filter_tool_type"]}
    raw = json.dumps({"version": catalog_facets.CACHE_VERSION, "facets": partial})
    assert catalog_facets.cached_global_payload(_session(raw)) == partial


def test_dirty_marker_requires_an_update_result():
    session = SimpleNamespace(execute=lambda _: object())
    with pytest.raises(TypeError, match="missing UPDATE row count"):
        catalog_facets._touch_dirty(session, "value", catalog_facets.utcnow())
