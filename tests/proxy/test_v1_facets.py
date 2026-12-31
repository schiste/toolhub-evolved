# SPDX-License-Identifier: GPL-3.0-or-later
"""Facet discovery endpoints: tool lookup by signal, value listing, coverage."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import nullcontext
from datetime import timedelta
from threading import Event
from unittest.mock import Mock

import pytest
from flask import Flask

import backend
from backend import db, facet_names, security, tool_facets, v1_facets
from backend.models import CanonicalToolCache, CatalogFacetValue, SourceAnalysisReport, User, utcnow
from backend.sync import REVIEW_APPROVED


@pytest.fixture
def app():
    application = Flask(__name__)
    backend.register(application, db_url="sqlite://", secret_key="test-secret", trusted_hosts=backend.LOCAL_TRUSTED_HOSTS + backend.DEFAULT_TRUSTED_HOSTS)
    application.config.update(TESTING=True, SESSION_COOKIE_SECURE=False)
    security.clear_rate_limits()
    # Both value and coverage caches are per-process with a 15-minute TTL;
    # without this, tests can be served numbers computed from a previous
    # test's discarded in-memory DB (order-dependent flake).
    v1_facets.clear_cache()
    return application


@pytest.fixture
def client(app):
    return app.test_client()


def _facet(s, tool, field, value, label, bp):
    """Seed a facet row the way catalog_projection writes them."""
    s.add(
        CatalogFacetValue(
            tool_name=tool,
            field=field,
            value=value.casefold(),
            label=label,
            provenance=[{"source": "repository_analysis"}],
            confidence_basis_points=bp,
            refreshed_at=utcnow(),
        )
    )


def _seed(s):
    # Coverage counts stored analysis reports, so seed those too.
    # SourceAnalysisReport.user_id is NOT NULL (models.py:1061) — same
    # seeding pattern as tests/proxy/test_graph_enrichment.py:72-79.
    user = User(wm_sub="42", username="Seeder")
    s.add(user)
    s.flush()
    s.add(SourceAnalysisReport(tool_name="sfedits", report={}, user_id=user.id, review_status=REVIEW_APPROVED))
    s.add(SourceAnalysisReport(tool_name="cite-checker", report={}, user_id=user.id, review_status=REVIEW_APPROVED))
    for name, record in (
        (
            "sfedits",
            {
                "name": "sfedits",
                "title": "SF edits",
                "description": "stream",
                "url": "https://sfedits.example",
                "tool_type": "bot",
                "repository": "https://github.com/tieguy/sfedits",
                "keywords": ["edits"],
                "deprecated": False,
            },
        ),
        (
            "cite-checker",
            {
                "name": "cite-checker",
                "title": "Cite checker",
                "description": "checks citations",
                "url": "https://c.example",
            },
        ),
    ):
        s.add(
            CanonicalToolCache(
                tool_name=name,
                record=record,
                expires_at=utcnow() + timedelta(hours=1),
                stale_until=utcnow() + timedelta(hours=2),
            )
        )
    _facet(s, "sfedits", "dependency", "pypi:pywikibot", "pywikibot (pypi)", 9500)
    _facet(s, "sfedits", "wikimedia_api", "wikidata-query-service", "Wikidata Query Service", 9400)
    _facet(s, "sfedits", "detected_technology", "python", "Python", 6400)
    _facet(s, "sfedits", "technology", "python", "Python (declared)", 10000)
    _facet(s, "sfedits", "tool_type", "bot", "bot", 10000)
    _facet(s, "cite-checker", "dependency", "pypi:pywikibot", "pywikibot (pypi)", 8000)
    _facet(s, "cite-checker", "detected_technology", "javascript", "JavaScript", 6400)


def test_tool_summary_shape(app):
    with db.session_scope() as s:
        _seed(s)
    payloads = v1_facets.tool_summaries(
        ["sfedits"],
        matched_by_tool={
            "sfedits": [{"facet": "dependency", "value": "pypi:pywikibot", "confidence": 0.95}]
        },
    )
    assert payloads == [
        {
            "name": "sfedits",
            "title": "SF edits",
            "description": "stream",
            "url": "https://sfedits.example",
            "tool_type": "bot",
            "repository": "https://github.com/tieguy/sfedits",  # None when absent
            "deprecated": False,
            "keywords": ["edits"],
            "matched": [{"facet": "dependency", "value": "pypi:pywikibot", "confidence": 0.95}],
        }
    ]
    assert v1_facets._public_matched([{"facet": "internal-only", "value": "x"}]) == []  # noqa: SLF001


def test_coverage_counts(app):
    with db.session_scope() as s:
        _seed(s)
        # A user-submitted report that was never approved projects no facets,
        # so it must not count as scanned either: clients build "no scanned
        # tool matches X" claims on this number.
        submitter = User(wm_sub="43", username="Submitter")
        s.add(submitter)
        s.flush()
        s.add(SourceAnalysisReport(tool_name="unreviewed-tool", report={}, user_id=submitter.id))
    with db.session_scope() as s:
        assert v1_facets.coverage(s) == {"scannedTools": 2, "totalTools": 2}


def test_facets_tools_intersection_and_shape(client):
    with db.session_scope() as s:
        _seed(s)
    resp = client.get("/v1/facets/tools/?dependency=pywikibot&api=wikidata-query-service")
    assert resp.status_code == 200
    data = resp.get_json()
    assert set(data) == {"tools", "total", "appliedFilters", "coverage"}
    assert [t["name"] for t in data["tools"]] == ["sfedits"]
    # Keyed by the query-parameter names the caller sent, so a response can
    # be round-tripped straight back into a new request.
    assert data["appliedFilters"] == {
        "dependency": ["pypi:pywikibot"],
        "api": ["wikidata-query-service"],
    }
    assert data["coverage"] == {"scannedTools": 2, "totalTools": 2}


def test_facets_tools_dependency_shorthand(client):
    """A bare package name matches any ecosystem; an explicit prefix pins one."""
    with db.session_scope() as s:
        _seed(s)
    bare = client.get("/v1/facets/tools/?dependency=pywikibot").get_json()
    pinned = client.get("/v1/facets/tools/?dependency=pypi:pywikibot").get_json()
    assert {t["name"] for t in bare["tools"]} == {"cite-checker", "sfedits"}
    assert {t["name"] for t in pinned["tools"]} == {"cite-checker", "sfedits"}


def test_dependency_shorthand_is_literal_not_a_like_pattern(app):
    """LIKE wildcards in a query value must not act as wildcards."""
    with app.app_context(), db.session_scope() as s:
        _facet(s, "sfedits", "dependency", "pypi:my_lib", "my_lib (pypi)", 9000)
        _facet(s, "cite-checker", "dependency", "pypi:myxlib", "myxlib (pypi)", 9000)
        s.flush()
        assert v1_facets.dependency_values(s, ["my_lib"]) == ["pypi:my_lib"]
        assert v1_facets.dependency_values(s, ["%"]) == []
        assert v1_facets.dependency_values(s, ["my%"]) == []
        # Blank entries are skipped, not expanded to everything.
        assert v1_facets.dependency_values(s, ["", "my_lib"]) == ["pypi:my_lib"]


def test_malformed_limit_falls_back_to_default_on_both_routes(client):
    with db.session_scope() as s:
        _seed(s)
    tools = client.get("/v1/facets/tools/?dependency=pywikibot&limit=abc")
    assert tools.status_code == 200
    assert tools.get_json()["total"] == 2
    values = client.get("/v1/facets/values/?type=dependency&limit=abc")
    assert values.status_code == 200
    assert values.get_json()["values"]


def test_facets_tools_rejects_no_filters_and_bad_limit(client):
    assert client.get("/v1/facets/tools/").status_code == 400
    resp = client.get("/v1/facets/tools/?dependency=x&limit=9999")
    assert resp.status_code == 200
    assert resp.get_json()["tools"] == []  # clamped, empty, still carries coverage


def test_facets_tools_purpose_filters(client):
    """tasks/audiences are exposed: what a tool is FOR, not what it is built from."""
    with db.session_scope() as s:
        _seed(s)
        _facet(s, "sfedits", "tasks", "monitoring", "monitoring", 10000)
        _facet(s, "cite-checker", "audiences", "editors", "editors", 10000)

    by_task = client.get("/v1/facets/tools/?task=monitoring").get_json()
    assert [t["name"] for t in by_task["tools"]] == ["sfedits"]
    assert by_task["appliedFilters"] == {"task": ["monitoring"]}

    by_audience = client.get("/v1/facets/tools/?audience=editors").get_json()
    assert [t["name"] for t in by_audience["tools"]] == ["cite-checker"]

    # Purpose filters AND with detected ones like any other field.
    combined = client.get("/v1/facets/tools/?task=monitoring&dependency=pywikibot").get_json()
    assert [t["name"] for t in combined["tools"]] == ["sfedits"]
    assert client.get("/v1/facets/tools/?task=monitoring&audience=editors").get_json()["tools"] == []


def test_facets_tools_unknown_values_match_nothing(client):
    """Seeded, so these assertions can fail for the right reason."""
    with db.session_scope() as s:
        _seed(s)
    solo = client.get("/v1/facets/tools/?dependency=nosuchpkg").get_json()
    assert solo["tools"] == [] and solo["total"] == 0
    # An unknown value combined with a valid filter must EMPTY the result,
    # never silently widen the AND to just the valid filter.
    mixed = client.get(
        "/v1/facets/tools/?dependency=nosuchpkg&api=wikidata-query-service"
    ).get_json()
    assert mixed["tools"] == [] and mixed["total"] == 0


def test_facets_tools_limit_never_exceeds_serializer_cap(client):
    """Every returned tool must carry real record data, even at the cap."""
    from backend import canonical_tools as ct

    with db.session_scope() as s:
        for i in range(ct.MAX_QUERY_NAMES + 5):
            name = f"tool-{i:03d}"
            s.add(
                CanonicalToolCache(
                    tool_name=name,
                    record={"name": name, "title": f"Tool {i}"},
                    expires_at=utcnow() + timedelta(hours=1),
                    stale_until=utcnow() + timedelta(hours=2),
                )
            )
            _facet(s, name, "dependency", "pypi:pywikibot", "pywikibot (pypi)", 9000)
    data = client.get("/v1/facets/tools/?dependency=pywikibot&limit=9999").get_json()
    assert len(data["tools"]) <= ct.MAX_QUERY_NAMES
    assert all(t["title"] for t in data["tools"])  # no husk records
    # `total` is the TRUE match count, not the page size: a client must be
    # able to tell 50-of-50 from 50-of-55. (Seeded with cap+5 precisely so
    # the two numbers differ; asserting only the page size would let
    # `total = len(matches)` pass.)
    assert data["total"] == ct.MAX_QUERY_NAMES + 5
    assert data["total"] > len(data["tools"])


def test_facets_values_listing_and_validation(client):
    with db.session_scope() as s:
        _seed(s)
    resp = client.get("/v1/facets/values/?type=dependency")
    assert resp.status_code == 200
    data = resp.get_json()
    assert set(data) == {"type", "values", "totalValues", "coverage"}
    assert data["values"][0] == {"value": "pypi:pywikibot", "toolCount": 2}
    assert data["totalValues"] == len(data["values"])
    limited = client.get("/v1/facets/values/?type=detected_technology&limit=1").get_json()
    # _seed gives sfedits "python" and cite-checker "javascript", so
    # len(values) == 1 while totalValues == 2 discloses the truncation.
    assert len(limited["values"]) == 1
    assert limited["totalValues"] == 2
    assert client.get("/v1/facets/values/?type=bogus").status_code == 400
    assert client.get("/v1/facets/values/").status_code == 400
    assert client.get("/v1/facets/tools/?dependency=").status_code == 400  # empty value ≠ filter


def test_discovery_names_round_trip_without_storage_leaks(client):
    with db.session_scope() as s:
        _seed(s)

    detected = client.get("/v1/facets/tools/?technology=python").get_json()
    canonical = client.get("/v1/facets/tools/?detected_technology=python").get_json()
    declared = client.get("/v1/facets/tools/?declared_technology=python").get_json()

    assert detected["total"] == canonical["total"] == declared["total"] == 1
    assert detected["appliedFilters"] == {"technology": ["python"]}
    assert canonical["tools"][0]["matched"][0]["facet"] == "detected_technology"
    assert declared["tools"][0]["matched"][0]["facet"] == "declared_technology"

    api_values = client.get("/v1/facets/values/?type=api").get_json()
    legacy_values = client.get("/v1/facets/values/?type=technology").get_json()
    declared_values = client.get("/v1/facets/values/?type=declared_technology").get_json()
    assert api_values["type"] == "api"
    assert legacy_values["type"] == "technology"
    assert declared_values["type"] == "declared_technology"


def test_detected_technology_aliases_combine_as_one_or_filter(app):
    with db.session_scope() as s:
        _seed(s)
        filters, applied = v1_facets.normalized_filters(
            s,
            {"technology": ["python"], "detected_technology": ["javascript"]},
        )
    assert filters == {"detected_technology": ["javascript", "python"]}
    assert applied == {"technology": ["python"], "detected_technology": ["javascript"]}


def test_facets_tools_rate_limited(client, monkeypatch):
    with db.session_scope() as s:
        _seed(s)
    monkeypatch.setattr(security, "facet_rate_limited", lambda _: True)
    resp = client.get("/v1/facets/tools/?dependency=pywikibot")
    assert resp.status_code == 429


def test_facets_values_rate_limited(client, monkeypatch):
    with db.session_scope() as s:
        _seed(s)
    monkeypatch.setattr(security, "facet_rate_limited", lambda _: True)
    resp = client.get("/v1/facets/values/?type=dependency")
    assert resp.status_code == 429


def test_cached_facet_values_clamping_and_expiry(app, monkeypatch):
    with db.session_scope() as s:
        _seed(s)
    # First call should execute the query and cache
    result1 = v1_facets.cached_facet_values("dependency", limit=100)
    assert result1["totalValues"] >= 0

    # Mock facet_value_counts to count invocations
    original_count = tool_facets.facet_value_counts
    call_count = 0

    def mock_count(s, field_name, *, limit):
        nonlocal call_count
        call_count += 1
        return original_count(s, field_name, limit=limit)

    monkeypatch.setattr(tool_facets, "facet_value_counts", mock_count)

    # Second call should hit cache
    result2 = v1_facets.cached_facet_values("dependency", limit=100)
    assert call_count == 0  # No new query
    assert result1 == result2

    # Clear cache
    v1_facets.clear_cache()

    # Third call should query again
    result3 = v1_facets.cached_facet_values("dependency", limit=100)
    assert call_count == 1  # One new query

    # A present-but-stale entry re-queries too (distinct from the cleared case).
    real_time = v1_facets.monotonic
    monkeypatch.setattr(v1_facets, "monotonic", lambda: real_time() + v1_facets.VALUES_MAX_AGE.total_seconds() + 1)
    result4 = v1_facets.cached_facet_values("dependency", limit=100)
    assert call_count == 2  # Expired entry did not serve
    assert result4 == result3


@pytest.fixture
def isolated_cache(monkeypatch):
    # Threaded cache tests exercise the fill protocol independently of SQLite.
    v1_facets.clear_cache()
    monkeypatch.setattr(db, "session_scope", nullcontext)
    yield
    v1_facets.clear_cache()


def test_one_ranked_prefix_per_storage_field_for_every_limit(isolated_cache, monkeypatch):
    cap = tool_facets.MAX_VALUE_RESULTS
    fields = facet_names.DISCOVERY_STORAGE_TO_PUBLIC
    loads = []

    def ranked(s, field, *, limit):
        loads.append((field, limit))
        return [{"value": field, "toolCount": cap - i} for i in range(limit)]

    count = Mock(return_value=cap + 1)
    monkeypatch.setattr(tool_facets, "facet_value_counts", ranked)
    monkeypatch.setattr(tool_facets, "count_facet_values", count)

    for field in fields:
        for size in range(1, cap + 1):
            result = v1_facets.cached_facet_values(field, limit=size)
            assert result["totalValues"] == cap + 1
            assert len(result["values"]) == size
            assert result["values"][-1] == {"value": field, "toolCount": cap - size + 1}
            # Mutate both a row and the list on misses and hits.
            assert result["values"][0]["toolCount"] == cap
            result["values"][0]["toolCount"] = -1
            result["values"].clear()

    for size, expected in ((-1, 1), (0, tool_facets.DEFAULT_VALUE_RESULTS), (10**9, cap)):
        assert len(v1_facets.cached_facet_values(" wiki ", limit=size)["values"]) == expected
    assert v1_facets.cached_facet_values("unknown", limit=1) == {"values": [], "totalValues": 0}
    assert loads == [(field, cap) for field in fields]
    assert count.call_count == len(fields)
    assert v1_facets._cache.values.keys() == fields.keys()


def test_ten_concurrent_readers_share_values_and_coverage(isolated_cache, monkeypatch):
    readers = 10
    value_requests = [Event() for _ in range(readers)]
    coverage_requests = [Event() for _ in range(readers)]

    def delayed_until_all_readers_arrive(requests, result):
        def load(*args, **kwargs):
            # Keep the first fill open while all other callers enter the cache.
            assert all(event.wait(5) for event in requests)
            return result

        return Mock(side_effect=load)

    rows = [{"value": str(i), "toolCount": 1} for i in range(readers)]
    ranked = delayed_until_all_readers_arrive(value_requests, rows)
    count = Mock(return_value=readers)
    coverage = delayed_until_all_readers_arrive(coverage_requests, {"scannedTools": 1, "totalTools": 2})
    monkeypatch.setattr(tool_facets, "facet_value_counts", ranked)
    monkeypatch.setattr(tool_facets, "count_facet_values", count)
    monkeypatch.setattr(v1_facets, "coverage", coverage)

    def read(size):
        value_requests[size - 1].set()
        result = v1_facets.cached_facet_values("wiki", limit=size)
        coverage_requests[size - 1].set()
        return result, v1_facets.cached_coverage()

    with ThreadPoolExecutor(max_workers=readers) as pool:
        results = list(pool.map(read, range(1, readers + 1)))
    for size, (result, counts) in enumerate(results, 1):
        assert result == {"values": rows[:size], "totalValues": readers}
        assert counts == {"scannedTools": 1, "totalTools": 2}
        counts.clear()
    assert v1_facets.cached_coverage()["totalTools"] == 2
    ranked.assert_called_once_with(None, "wiki", limit=tool_facets.MAX_VALUE_RESULTS)
    count.assert_called_once_with(None, "wiki")
    coverage.assert_called_once_with(None)


def test_clear_detaches_an_inflight_fill_without_blocking_other_reads(isolated_cache, monkeypatch):
    entered = Event()
    release = Event()

    def ranked(s, field, *, limit):
        if field == "wiki" and not entered.is_set():
            entered.set()
            assert release.wait(5)
            return [{"value": "old", "toolCount": 1}]
        return [{"value": "new", "toolCount": 1}]

    monkeypatch.setattr(tool_facets, "facet_value_counts", ranked)
    monkeypatch.setattr(tool_facets, "count_facet_values", lambda *_: 1)
    monkeypatch.setattr(v1_facets, "coverage", Mock(side_effect=[{"totalTools": 1}, {"totalTools": 2}]))
    read = v1_facets.cached_facet_values
    with ThreadPoolExecutor(max_workers=1) as pool:
        old = pool.submit(read, "wiki", limit=1)
        try:
            assert entered.wait(5)
            assert read("dependency", limit=1)["totalValues"] == 1
            assert v1_facets.cached_coverage()["totalTools"] == 1
            v1_facets.clear_cache()
            assert v1_facets.cached_coverage()["totalTools"] == 2
            assert read("wiki", limit=1)["values"][0]["value"] == "new"
        finally:
            release.set()
        assert old.result(timeout=5)["values"][0]["value"] == "old"
    assert read("wiki", limit=1)["values"][0]["value"] == "new"


def test_expired_values_and_coverage_retry_after_failed_fills(isolated_cache, monkeypatch):
    now = 100.0
    monkeypatch.setattr(v1_facets, "monotonic", lambda: now)
    ranked = Mock(return_value=[])
    count = Mock(side_effect=[0, RuntimeError("count failed"), 0])
    coverage = Mock(side_effect=[{"totalTools": 1}, RuntimeError("coverage failed"), {"totalTools": 2}])
    monkeypatch.setattr(tool_facets, "facet_value_counts", ranked)
    monkeypatch.setattr(tool_facets, "count_facet_values", count)
    monkeypatch.setattr(v1_facets, "coverage", coverage)

    def read():
        return v1_facets.cached_facet_values("wiki", limit=1)

    assert read() == {"values": [], "totalValues": 0}
    assert v1_facets.cached_coverage() == {"totalTools": 1}
    now += v1_facets.VALUES_MAX_AGE.total_seconds() - 1
    assert read()["values"] == []
    assert v1_facets.cached_coverage() == {"totalTools": 1}
    now += 1
    with pytest.raises(RuntimeError, match="count failed"):
        read()
    with pytest.raises(RuntimeError, match="coverage failed"):
        v1_facets.cached_coverage()
    assert read() == {"values": [], "totalValues": 0}
    assert v1_facets.cached_coverage() == {"totalTools": 2}
    assert ranked.call_count == count.call_count == coverage.call_count == 3
