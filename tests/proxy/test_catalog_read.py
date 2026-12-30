# SPDX-License-Identifier: GPL-3.0-or-later
"""The public catalog request path is local, complete, and deterministic."""

import json
import sys
from contextlib import contextmanager
from pathlib import Path

import pytest
from sqlalchemy import func, select
from sqlalchemy.orm import Session

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "proxy"))

from backend import api_cache, canonical_tools, catalog_facets, catalog_read, db  # noqa: E402
from backend.sync import SOURCE_WIKI_GADGET  # noqa: E402
from backend.models import (  # noqa: E402
    ApiCacheMeta,
    CanonicalToolCache,
    CatalogFacetValue,
    ToolCatalogSyncState,
    catalog_modified_at,
)


@pytest.fixture(autouse=True)
def database():
    db.configure("sqlite://")
    db.init_schema()
    canonical_tools.upsert_records(
        [
            {
                "name": "alpha",
                "title": "Alpha editor",
                "description": "Edit Wikidata",
                "tool_type": "web-app",
                "modified_date": "2026-08-14T10:00:00Z",
            },
            {
                "name": "beta",
                "title": "Beta bot",
                "description": "Maintain Wikipedia",
                "tool_type": "bot",
                "modified_date": "2026-08-15T10:00:00Z",
            },
        ],
        source_url="https://toolhub.wikimedia.org/api/tools/?page=1",
    )
    with db.session_scope() as session:
        session.add(ToolCatalogSyncState(key=catalog_read.STATE_KEY, status="idle", snapshot_generation=7))
        session.add_all(
            [
                CatalogFacetValue(tool_name="alpha", field="tool_type", value="web-app", label="web-app"),
                CatalogFacetValue(tool_name="alpha", field="wiki", value="wikidata.org", label="wikidata.org"),
                CatalogFacetValue(tool_name="beta", field="tool_type", value="bot", label="bot"),
            ]
        )


def test_search_is_locally_filtered_paginated_ordered_and_faceted():
    payload = catalog_read.search_payload(
        {"tool_type__term": "web-app", "ordering": "-modified_date", "page": "1", "page_size": "12"}
    )

    assert payload["count"] == 1
    assert [row["name"] for row in payload["results"]] == ["alpha"]
    assert payload["facets"]["_filter_wiki"]["wiki"]["buckets"] == [{"key": "wikidata.org", "doc_count": 1}]
    assert payload["replica"]["upstreamOnRequest"] is False
    assert payload["replica"]["generation"] == 7


def test_recent_ordering_uses_replica_metadata():
    payload = catalog_read.search_payload({"ordering": "-modified_date", "page_size": "1"})

    assert payload["count"] == 2
    assert payload["results"][0]["name"] == "beta"


def test_card_search_skips_facets_and_returns_only_the_bounded_projection(monkeypatch):
    with db.session_scope() as session:
        row = session.get(CanonicalToolCache, "alpha")
        row.record = {**row.record, "detail_only_payload": "x" * 10_000}

    monkeypatch.setattr(catalog_read, "_facet_payload", lambda *_args: pytest.fail("facets must be deferred"))
    payload = catalog_read.search_payload({"q": "alpha", "page_size": "1", "view": "card", "include_facets": "false"})

    assert payload["canonical"] is True
    assert payload["facets"] == {}
    assert payload["results"][0]["name"] == "alpha"
    assert "detail_only_payload" not in payload["results"][0]


def test_unfiltered_facets_use_the_published_aggregate(monkeypatch):
    assert catalog_facets.rebuild_global_payload(force=True) > 0
    monkeypatch.setattr(
        catalog_read,
        "_facet_payload",
        lambda *_args: pytest.fail("global facets must not aggregate on the request path"),
    )

    payload = catalog_read.search_payload({"page_size": "1"})

    assert payload["facets"]["_filter_tool_type"]["tool_type"]["buckets"] == [
        {"key": "bot", "doc_count": 1},
        {"key": "web-app", "doc_count": 1},
    ]


def test_read_projection_fields_and_indexes_are_materialized():
    with db.session_scope() as session:
        beta = session.get(CanonicalToolCache, "beta")
        assert beta.card_record["name"] == "beta"
        assert beta.modified_at_sort.isoformat() == "2026-08-15T10:00:00"

    indexes = {index["name"] for index in db.inspect(db.engine()).get_indexes("catalog_facet_values")}
    assert "ix_catalog_facet_values_field_value_tool" in indexes


def test_collection_merge_uses_expired_database_rows_without_network():
    url = "https://toolhub.wikimedia.org/api/lists/?page_size=50&page=1"
    api_cache.put_success(
        url,
        api_cache.CacheableResponse(
            status=200,
            content_type="application/json",
            body=json.dumps({"results": [{"id": 1, "title": "Local list", "tools": []}]}).encode(),
        ),
        fresh_seconds=-10,
        stale_if_error_seconds=0,
    )

    payload = catalog_read.collection_payload("/api/lists/", {"page_size": "30"})

    assert payload["count"] == 1
    assert payload["results"][0]["title"] == "Local list"
    assert catalog_read.list_payload("1")["title"] == "Local list"


def test_get_local_returns_expired_row_but_normal_cache_read_does_not():
    url = "https://toolhub.wikimedia.org/api/schema/"
    api_cache.put_success(
        url,
        api_cache.CacheableResponse(status=200, content_type="application/json", body=b'{"openapi":"3"}'),
        fresh_seconds=-10,
        stale_if_error_seconds=0,
    )

    assert api_cache.get(url, allow_stale=True) is None
    assert api_cache.get_local(url).body == b'{"openapi":"3"}'


def test_search_covers_ordering_and_bidirectional_pagination():
    first = catalog_read.search_payload({"ordering": "name", "page_size": "1"})
    second = catalog_read.search_payload({"ordering": "modified_date", "page": "2", "page_size": "1"})

    assert first["next"].endswith("page=2")
    assert second["previous"].endswith("page=1")
    assert second["results"][0]["name"] == "beta"


def test_local_payload_helpers_cover_present_and_missing_rows():
    assert catalog_read.tool_payload(" alpha ")["name"] == "alpha"
    assert catalog_read.tool_payload("missing") is None
    assert catalog_read.home_payload()["total_tools"] == 2
    assert catalog_read.cached_payload("https://missing.example") is None

    url = "https://toolhub.wikimedia.org/api/schema/"
    api_cache.put_success(url, api_cache.CacheableResponse(200, "application/json", b"{}"))
    assert catalog_read.cached_payload(url) == (b"{}", "application/json", 200)

    assert catalog_modified_at({"modified_date": "not-a-date"}) is None
    assert catalog_modified_at({"modified_date": "2026-08-15T10:00:00"}).isoformat() == "2026-08-15T10:00:00"


def test_collection_merge_rejects_malformed_rows_deduplicates_and_paginates(monkeypatch):
    responses = [
        api_cache.CachedResponse("bad", 200, "application/json", b"not-json", False, None, None),
        api_cache.CachedResponse("array", 200, "application/json", b"[]", False, None, None),
        api_cache.CachedResponse("shape", 200, "application/json", b'{"results":"wrong"}', False, None, None),
        api_cache.CachedResponse(
            "rows",
            200,
            "application/json",
            json.dumps(
                {
                    "results": [
                        "wrong",
                        {"id": 1, "featured": False},
                        {"id": 1, "featured": True},
                        {"title": "anonymous", "featured": True},
                        {"id": 2, "featured": True},
                    ]
                }
            ).encode(),
            False,
            None,
            None,
        ),
    ]
    monkeypatch.setattr(api_cache, "responses_for_path", lambda _path, *, strict: responses)

    page = catalog_read.collection_payload("/api/lists/", {"featured": "true", "page": "2", "page_size": "1"})
    without_status = catalog_read.collection_payload("/api/lists/", {}, include_replica=False)

    assert page["count"] == 2
    assert page["previous"].endswith("page=1&page_size=1")
    assert page["results"] == [{"id": 2, "featured": True}]
    assert "replica" not in without_status


def test_facet_cache_rejects_invalid_envelopes_and_caps_buckets(monkeypatch):
    with db.session_scope() as session:
        session.add(ApiCacheMeta(key=catalog_facets.CACHE_KEY, value="not-json"))
    with db.session_scope() as session:
        assert catalog_facets.cached_global_payload(session) is None
        session.get(ApiCacheMeta, catalog_facets.CACHE_KEY).value = '{"version":0,"facets":{}}'
    with db.session_scope() as session:
        assert catalog_facets.cached_global_payload(session) is None

    rows = [("tool_type", str(index), str(index), 1) for index in range(catalog_facets.FACET_BUCKET_LIMIT + 1)]
    payload = catalog_facets.payload_from_rows(rows)
    assert len(payload["_filter_tool_type"]["tool_type"]["buckets"]) == catalog_facets.FACET_BUCKET_LIMIT

    @contextmanager
    def locked_out(*_args, **_kwargs):
        yield False

    monkeypatch.setattr(db, "advisory_lock", locked_out)
    assert catalog_facets.rebuild_global_payload() == 0


def test_mark_dirty_survives_a_snapshot_that_cannot_see_the_marker(monkeypatch):
    """A read that misses a committed marker must not cost the caller its batch.

    This is the deploy failure, reproduced through its actual mechanism. InnoDB
    fixes a transaction's REPEATABLE READ snapshot at its first read, which for
    a 20,000-tool projection batch is minutes before it marks the aggregate
    dirty at the end. A marker committed by a concurrent job in that window is
    invisible to `session.get`, so the old read-then-insert hit the primary key
    and rolled 20,000 computed projections back into STATUS_ERROR. Making
    `get` lie the same way is what tells the two implementations apart: the
    marker is stamped by UPDATE, which reads the latest committed row.
    """
    with db.session_scope() as session:
        catalog_facets.mark_dirty(session)

    real_get = Session.get

    def blind_to_the_marker(self, entity, ident, *args, **kwargs):
        if entity is ApiCacheMeta and ident == catalog_facets.DIRTY_KEY:
            return None
        return real_get(self, entity, ident, *args, **kwargs)

    monkeypatch.setattr(Session, "get", blind_to_the_marker)

    with db.session_scope() as session:
        session.add(CatalogFacetValue(tool_name="raced", field="tool_type", value="web-app", label="web-app"))
        catalog_facets.mark_dirty(session)

    monkeypatch.undo()
    with db.session_scope() as session:
        assert session.scalar(select(func.count()).select_from(ApiCacheMeta)) == 1
        assert session.get(CanonicalToolCache, "alpha") is not None
        raced = session.scalars(select(CatalogFacetValue.tool_name).where(CatalogFacetValue.tool_name == "raced"))
        assert list(raced) == ["raced"]


def test_mark_dirty_losing_the_insert_race_keeps_the_caller_batch(monkeypatch):
    """A marker that arrives between the UPDATE and the INSERT costs the marker, not the batch.

    This is the failure that put 20,000 projections into STATUS_ERROR twice in
    one deploy: one bookkeeping row raised IntegrityError and took the whole
    transaction's computed work down with it. Forcing the UPDATE to report a
    miss while the row really exists reproduces that window exactly.
    """
    with db.session_scope() as session:
        catalog_facets.mark_dirty(session)

    monkeypatch.setattr(catalog_facets, "_touch_dirty", lambda *_args, **_kwargs: False)

    with db.session_scope() as session:
        session.add(CatalogFacetValue(tool_name="raced", field="tool_type", value="web", label="Web"))
        catalog_facets.mark_dirty(session)

    with db.session_scope() as session:
        assert session.scalar(select(func.count()).select_from(ApiCacheMeta)) == 1
        survivors = session.scalars(select(CatalogFacetValue.tool_name).where(CatalogFacetValue.tool_name == "raced"))
        assert list(survivors) == ["raced"]


def _archive(name: str, *, title: str) -> None:
    """Catalogue one tool the census judged archived, the way the projection does."""
    canonical_tools.upsert_records(
        [{"name": name, "title": title, "description": "Nobody but the author loads it", "_lifecycle": "archived"}],
        source_url="https://meta.wikimedia.org/",
    )
    with db.session_scope() as session:
        session.add(CatalogFacetValue(tool_name=name, field="tool_type", value="web-app", label="web-app"))


def test_archived_tools_are_catalogued_but_withheld_from_the_default_search():
    _archive("gamma", title="Gamma script")

    default = catalog_read.search_payload({"page_size": "50"})
    asked = catalog_read.search_payload({"page_size": "50", "include_archived": "1"})

    # Withheld from the listing, not dropped from the catalogue: the row is still
    # there to be found on purpose, which is the reason the census files it.
    assert "gamma" not in [row["name"] for row in default["results"]]
    assert default["count"] == 2
    assert "gamma" in [row["name"] for row in asked["results"]]
    assert asked["count"] == 3


def test_a_tool_the_census_never_judged_stays_visible():
    """Unknown is not archived.

    `_lifecycle` is written by the user-script projection alone, so every tool
    from official Toolhub carries the empty default. A filter that kept only
    `active` would empty the catalogue rather than tidy it.
    """
    with db.session_scope() as session:
        assert session.get(CanonicalToolCache, "alpha").lifecycle == ""

    names = [row["name"] for row in catalog_read.search_payload({"page_size": "50"})["results"]]

    assert names == ["alpha", "beta"]


def test_default_facet_counts_describe_the_default_population():
    """The cached aggregate and the result page have to count the same tools."""
    _archive("gamma", title="Gamma script")
    assert catalog_facets.rebuild_global_payload(force=True) > 0

    payload = catalog_read.search_payload({"page_size": "50"})

    # gamma also carries tool_type web-app; counting it here would advertise two
    # web-apps in the sidebar and then list one.
    assert payload["facets"]["_filter_tool_type"]["tool_type"]["buckets"] == [
        {"key": "bot", "doc_count": 1},
        {"key": "web-app", "doc_count": 1},
    ]


def test_asking_for_archived_serves_a_published_aggregate_instead_of_recounting(monkeypatch):
    """The counts still describe the widened page; they just arrive published.

    Recounting them per request aggregated the widest population in the catalog
    on every archived-inclusive request -- 28.9s in production on 2026-09-02,
    the slowest request of the day. The bucket assertion is unchanged from when
    this test demanded the recount, because it is the part that was never in
    question: what changed is that no live count may produce it.
    """
    _archive("gamma", title="Gamma script")
    assert catalog_facets.rebuild_global_payload(force=True) > 0
    seen: list[bool] = []
    original = catalog_read._facet_payload
    monkeypatch.setattr(catalog_read, "_facet_payload", lambda *args: (seen.append(True), original(*args))[1])

    payload = catalog_read.search_payload({"page_size": "50", "include_archived": "1"})

    assert not seen, "the archived population is published; it must not be counted per request"
    assert payload["facets"]["_filter_tool_type"]["tool_type"]["buckets"] == [
        {"key": "web-app", "doc_count": 2},
        {"key": "bot", "doc_count": 1},
    ]


def test_a_narrowing_filter_still_recounts(monkeypatch):
    """Only include_archived selects between published aggregates.

    Every other filter narrows to a set neither aggregate describes, so serving
    one would label the page with counts for different tools.
    """
    _archive("gamma", title="Gamma script")
    assert catalog_facets.rebuild_global_payload(force=True) > 0
    seen: list[bool] = []
    original = catalog_read._facet_payload
    monkeypatch.setattr(catalog_read, "_facet_payload", lambda *args: (seen.append(True), original(*args))[1])

    catalog_read.search_payload({"page_size": "50", "include_archived": "1", "tool_type__term": "bot"})

    assert seen, "a filter no published aggregate describes must be counted"


def test_a_payload_absent_after_deploy_is_published_without_a_dirty_marker():
    """The archived aggregate is new, and nothing marks the catalog dirty for it.

    The first pass after the deploy that added it sees a clean catalog and an
    already-built default payload. Rebuilding only on a dirty marker would leave
    the new key missing until something happened to edit the catalog, and every
    archived request would count live in the meantime -- the exact cost this
    change exists to remove.
    """
    _archive("gamma", title="Gamma script")
    assert catalog_facets.rebuild_global_payload(force=True) > 0
    with db.session_scope() as session:
        session.delete(session.get(ApiCacheMeta, catalog_facets.CACHE_KEY_COMPLETE))

    assert catalog_facets.rebuild_global_payload() > 0

    with db.session_scope() as session:
        assert catalog_facets.cached_global_payload(session, include_archived=True) is not None


@pytest.mark.parametrize("value", ["1", "true", "yes", "TRUE", "Yes"])
def test_include_archived_accepts_the_truthy_spellings(value):
    _archive("gamma", title="Gamma script")

    payload = catalog_read.search_payload({"page_size": "50", "include_archived": value})

    assert payload["count"] == 3


@pytest.mark.parametrize("value", ["", "0", "false", "no", "banana"])
def test_include_archived_withholds_on_anything_else(value):
    """An unparseable value withholds rather than widens.

    The permissive direction of this flag is the one that buries live tools, so
    a typo or a stale client resolves to the conservative reading.
    """
    _archive("gamma", title="Gamma script")

    payload = catalog_read.search_payload({"page_size": "50", "include_archived": value})

    assert payload["count"] == 2


def _flag(name: str, **flags: bool) -> None:
    """Catalogue one tool carrying a toolinfo status flag."""
    canonical_tools.upsert_records(
        [{"name": name, "title": name.title(), "description": "A tool", **flags}],
        source_url="https://toolhub.wikimedia.org/api/tools/?page=1",
    )


def test_a_cleared_status_box_narrows_the_count_and_not_only_the_page():
    """The whole point of filtering these in SQL rather than in the browser.

    A browser-side filter trims rows out of a page the API already counted, so
    the total keeps describing the wider set. Here the count has to move with
    the boxes, or the pager promises results no page contains.
    """
    _flag("gamma", deprecated=True)
    _flag("delta", experimental=True)

    everything = catalog_read.search_payload({"page_size": "50"})
    without_deprecated = catalog_read.search_payload({"page_size": "50", "status": "active,experimental"})

    assert everything["count"] == 4
    assert without_deprecated["count"] == 3
    assert "gamma" not in [row["name"] for row in without_deprecated["results"]]
    assert "delta" in [row["name"] for row in without_deprecated["results"]]


def test_active_is_the_complement_rather_than_a_flag_of_its_own():
    """Toolinfo never asserts "this tool is fine", so `active` is defined by absence."""
    _flag("gamma", deprecated=True)
    _flag("delta", experimental=True)
    _archive("epsilon", title="Epsilon script")

    only_active = catalog_read.search_payload({"page_size": "50", "status": "active"})
    # Archived is asked for explicitly so the box can be read on its own terms:
    # without it the population never contained epsilon to begin with.
    without_active = catalog_read.search_payload(
        {"page_size": "50", "status": "deprecated,experimental", "include_archived": "1"}
    )

    assert [row["name"] for row in only_active["results"]] == ["alpha", "beta"]
    assert sorted(row["name"] for row in without_active["results"]) == ["delta", "epsilon", "gamma"]


def test_a_tool_carrying_both_flags_is_counted_once_and_survives_either_box():
    """Ticking a kind includes it; the kinds overlap, and must not cancel out.

    Under an exclusion-per-cleared-box reading a deprecated-and-experimental
    tool disappears from "show me the deprecated ones", because clearing
    Experimental excludes it. Inclusion is what the label promises. The OR also
    has to not multiply the row into the count when both boxes are ticked.
    """
    _flag("gamma", deprecated=True, experimental=True)

    both = catalog_read.search_payload({"page_size": "50", "status": "deprecated,experimental"})
    deprecated_only = catalog_read.search_payload({"page_size": "50", "status": "deprecated"})

    assert both["count"] == 1
    assert [row["name"] for row in both["results"]] == ["gamma"]
    assert [row["name"] for row in deprecated_only["results"]] == ["gamma"]


def test_an_absent_status_is_every_kind_and_an_empty_one_is_none():
    """`?status=` is an answer, not a missing parameter."""
    _flag("gamma", deprecated=True)

    assert catalog_read.selected_statuses({}) == catalog_read.STATUS_VALUES
    assert catalog_read.selected_statuses({"status": ""}) == frozenset()
    assert catalog_read.search_payload({"page_size": "50", "status": ""})["count"] == 0


def test_unknown_status_words_are_dropped_rather_than_widening_the_set():
    """A stale client asking for a kind we never defined must not disable the filter."""
    _flag("gamma", deprecated=True)

    assert catalog_read.selected_statuses({"status": "active, banana ,deprecated"}) == frozenset(
        {"active", "deprecated"}
    )
    # `archived` rides `include_archived`; naming it here is not a way to widen.
    assert catalog_read.selected_statuses({"status": "archived"}) == frozenset()


def test_a_narrowed_status_recounts_the_facets_instead_of_serving_the_cache():
    """The sidebar totals have to describe the same population as the page."""
    _flag("gamma", deprecated=True)
    assert catalog_facets.rebuild_global_payload(force=True) > 0

    payload = catalog_read.search_payload({"page_size": "50", "status": "active,experimental"})

    assert catalog_read._has_catalog_filters({"status": "active,experimental"}) is True
    assert catalog_read._has_catalog_filters({"status": "active,deprecated,experimental"}) is False
    assert payload["facets"]["_filter_tool_type"]["tool_type"]["buckets"] == [
        {"key": "bot", "doc_count": 1},
        {"key": "web-app", "doc_count": 1},
    ]


def test_a_row_written_before_the_columns_existed_is_not_read_as_deprecated():
    """NULL means "not derived yet", and the conservative reading is "not flagged".

    Rows predating the columns carry NULL until the deploy backfill reaches them.
    Treating NULL as false in the exclusion keeps them visible in the default
    search; treating it as true would empty the catalogue between the schema
    upgrade and the backfill.
    """
    with db.session_scope() as session:
        session.get(CanonicalToolCache, "alpha").deprecated = None
        session.get(CanonicalToolCache, "alpha").experimental = None

    default = catalog_read.search_payload({"page_size": "50"})
    only_flagged = catalog_read.search_payload({"page_size": "50", "status": "deprecated,experimental"})

    assert "alpha" in [row["name"] for row in default["results"]]
    assert "alpha" not in [row["name"] for row in only_flagged["results"]]


def _names(**params):
    return [row["name"] for row in catalog_read.search_payload({"page_size": "50", **params})["results"]]


def test_every_word_of_a_multi_word_query_is_matched_separately():
    """The defect this replaces: the whole query was one contiguous substring.

    "alpha editor" is two words of one record and matched; "editor alpha" is
    the same two words out of order and matched nothing, which is what made
    every ordinary two-word query answer zero.
    """
    assert _names(q="alpha") == ["alpha"]
    assert _names(q="editor") == ["alpha"]
    assert _names(q="editor alpha") == ["alpha"]
    assert _names(q="alpha editor") == ["alpha"]


def test_a_query_can_span_two_fields_of_one_record():
    """`_search_text` joins name, title and description with newlines.

    No contiguous substring could ever cross one, so a query mixing a name and
    a word from its description was unanswerable however it was spelled.
    """
    assert _names(q="alpha wikidata") == ["alpha"]
    assert _names(q="beta wikipedia") == ["beta"]


def test_extra_words_widen_the_tail_and_the_complete_match_stays_first():
    """Any word can match, and the row containing every word ranks first.

    The AND this replaces answered "editor wikipedia" with nothing. Scored, the
    same query lists alpha (the editor) first, then beta (the Wikipedia bot),
    which is what a reader who half-remembers a tool needs from the page.
    """
    assert _names(q="editor") == ["alpha"]
    assert _names(q="editor wikipedia") == ["alpha", "beta"]
    assert _names(q="wikipedia editor") == ["alpha", "beta"]
    assert catalog_read.search_payload({"q": "editor wikipedia"})["count"] == 2


def test_matching_is_case_and_whitespace_insensitive():
    assert _names(q="  ALPHA   Editor  ") == ["alpha"]


def test_a_query_of_only_whitespace_filters_nothing():
    assert sorted(_names(q="   ")) == ["alpha", "beta"]


def test_punctuation_is_not_a_term_and_never_a_wildcard():
    """Tokenizing drops `%` and `_` before they can reach a LIKE pattern.

    A query that is only punctuation has no terms and reads as no query, the
    way the search box treats an empty one; it must not become a scan pattern
    that matches everything for a different reason.
    """
    assert canonical_tools.search_terms("%") == []
    assert canonical_tools.search_terms("_") == []
    assert _names(q="alpha %") == ["alpha"]
    assert sorted(_names(q="%")) == ["alpha", "beta"]
    assert catalog_read._has_catalog_filters({"q": "%"}) is True


def test_a_pasted_sentence_is_truncated_rather_than_refused():
    """The cap bounds how many LIKEs one query can build, and never errors."""
    padding = " ".join(f"w{i}" for i in range(canonical_tools.MAX_SEARCH_TERMS * 3))
    terms = canonical_tools.search_terms(f"alpha {padding}")

    assert terms[0] == "alpha"
    assert len(terms) == canonical_tools.MAX_SEARCH_TERMS
    # A working query either way -- the surviving terms still match.
    assert _names(q=f"alpha {padding}") == ["alpha"]


def test_repeated_words_do_not_multiply_the_query():
    assert canonical_tools.search_terms("alpha alpha ALPHA") == ["alpha"]


def test_the_offline_fallback_reads_a_query_the_same_way():
    """`canonical_tools.search` is what the catalog page falls back to on failure.

    It had its own copy of the single-substring match, so a fallback answered a
    two-word query with nothing while the page it replaced had found results.
    """
    assert [row["toolName"] for row in canonical_tools.search("editor alpha")] == ["alpha"]
    assert [row["toolName"] for row in canonical_tools.search("alpha wikidata")] == ["alpha"]
    assert [row["toolName"] for row in canonical_tools.search("editor wikipedia")] == ["alpha", "beta"]


def _seed(*records: dict) -> None:
    canonical_tools.upsert_records(list(records), source_url="https://toolhub.wikimedia.org/api/tools/?page=1")


def test_a_title_that_is_the_query_outranks_the_gadgets_named_after_it():
    """The defect this replaces: results came back by name, and the catalog is
    mostly census rows whose names sort before everything else.

    XTools itself sat at position 81 of 97 for "xtools", behind seventy gadgets
    that embed it. An exact title beats a longer title holding the same word,
    and that beats a description mention, whatever the names sort like.
    """
    _seed(
        {"name": "gadget-ar.wikipedia.org-xtools-articleinfo", "title": "XTools ArticleInfo", "description": "Gadget"},
        {"name": "enwiki-someone-pageinfo", "title": "Page info", "description": "Links to xtools for a page"},
        {"name": "x-tools-xtools", "title": "XTools", "description": "A suite of tools to analyze pages"},
    )

    assert _names(q="xtools") == [
        "x-tools-xtools",
        "gadget-ar.wikipedia.org-xtools-articleinfo",
        "enwiki-someone-pageinfo",
    ]


def test_a_registered_tool_outranks_the_census_rows_titled_after_it():
    """Production after the first ranking release: XTools at 8 of 98.

    Seven gadgets carry the exact title "XTools", tie with the tool on every
    signal, and sort first by name. The row somebody registered wins the tie;
    a census row wins nothing it did not earn on the signals themselves.
    """
    _seed(
        {"name": "gadget-ast.wikipedia.org-xtools", "title": "XTools", "description": "Link to XTools"},
        {"name": "gadget-es.wikipedia.org-xtools", "title": "XTools", "description": "Link to XTools"},
        {"name": "x-tools-xtools", "title": "XTools", "description": "A suite of tools to analyze pages"},
        {"name": "aaa-ores-gadget", "title": "ORES", "description": "Shows ORES scores inline"},
        {"name": "toolforge-ores-inspect", "title": "ORES Inspect", "description": "Inspect ORES scores"},
    )
    with db.session_scope() as session:
        for name in ("gadget-ast.wikipedia.org-xtools", "gadget-es.wikipedia.org-xtools", "aaa-ores-gadget"):
            session.get(CanonicalToolCache, name).source = SOURCE_WIKI_GADGET

    assert _names(q="xtools")[:3] == [
        "x-tools-xtools",
        "gadget-ast.wikipedia.org-xtools",
        "gadget-es.wikipedia.org-xtools",
    ]
    # The exact-title gadget still outscores the longer registered title; the
    # tie-break only decides ties, it never overrides a better match.
    assert _names(q="ores") == ["aaa-ores-gadget", "toolforge-ores-inspect"]


def test_a_whole_word_outranks_a_substring_of_a_longer_word():
    """ "ores" used to return 120 rows led by anything that stored, scored or
    restored something, with ORES Inspect at position 89."""
    _seed(
        {"name": "aardvark-stores", "title": "Aardvark", "description": "Stores drafts for later"},
        {"name": "toolforge-ores-inspect", "title": "ORES Inspect", "description": "Inspect ORES scores"},
    )

    assert _names(q="ores") == ["toolforge-ores-inspect", "aardvark-stores"]


def test_keywords_are_searched_and_a_plural_finds_its_singular():
    """Pileviews carries the keyword "pageviews"; its prose says "pageview data".

    Neither was reachable: keywords were never indexed, and a substring of the
    plural does not occur in the singular. The keyword ranks above the prose.
    """
    _seed(
        {"name": "pileviews", "title": "Pileviews", "description": "CSV of pageview data", "keywords": ["pageviews"]},
        {"name": "toolforge-viewer", "title": "Viewer", "description": "Shows pageview totals"},
    )

    assert _names(q="pageviews") == ["pileviews", "toolforge-viewer"]
    assert _names(q="pageview") == ["pileviews", "toolforge-viewer"]
    assert canonical_tools.search_stem("citations") == "citation"
    assert canonical_tools.search_stem("queries") == "query"
    assert canonical_tools.search_stem("ores") == "ore"
    assert canonical_tools.search_stem("class") == "class"


def test_a_partial_match_ranks_below_every_complete_one():
    """ "copyright violation" answered with three tools and nothing else.

    The copyright checkers that never say "violation" now follow the rows
    that say both words, instead of being absent.
    """
    _seed(
        {"name": "zz-infringement", "title": "Infringement assistant", "description": "Flags a copyright violation"},
        {"name": "aa-copyclear", "title": "Copyrights in Wikidata", "description": "Add copyright statements"},
        {"name": "mm-checker", "title": "Copyright status checker", "description": "Check copyright of authors"},
    )

    assert _names(q="copyright violation") == ["zz-infringement", "mm-checker", "aa-copyclear"]


def test_the_hyphenated_name_is_the_same_words_as_the_query():
    """ "x-tools" and "x tools" tokenize alike on both sides of the comparison."""
    _seed({"name": "x-tools-xtools", "title": "XTools", "description": "Suite"})

    assert _names(q="x-tools") == ["x-tools-xtools"]
    assert _names(q="x tools") == ["x-tools-xtools"]
    assert _names(q="X_TOOLS") == ["x-tools-xtools"]


def test_an_explicit_ordering_still_wins_over_relevance():
    """Asking for names by name is a choice the reader made; keep it."""
    _seed({"name": "zed", "title": "Editor", "description": "Another editor"})

    assert _names(q="editor")[0] == "zed"
    assert _names(q="editor", ordering="name") == ["alpha", "zed"]
    assert _names(q="editor", ordering="-score")[0] == "zed"


def test_a_row_not_yet_backfilled_still_matches_and_sorts_after_measured_titles():
    """Between the schema upgrade and the backfill a row has the old text and no title.

    It still has to be found -- the substring test reads the old form -- but a
    tie against a measured row goes to the measured one.
    """
    _seed({"name": "zed", "title": "Editor", "description": "Another editor"})
    with db.session_scope() as session:
        row = session.get(CanonicalToolCache, "zed")
        row.search_text = "zed\neditor\nanother editor"
        row.search_title = None
        row.search_keywords = None

    assert _names(q="editor") == ["alpha", "zed"]
    assert _names(q="another") == ["zed"]


def test_the_scheduled_jobs_read_every_stored_row_without_paging_or_enrichment():
    """`collection_payload` pages and enriches for a reader; a job wants the rows."""
    api_cache.put_success(
        "https://toolhub.wikimedia.org/api/lists/?page_size=50&page=1",
        api_cache.CacheableResponse(
            200,
            "application/json",
            json.dumps({"results": [{"id": 1, "title": "One"}, {"id": 2, "title": "Two"}]}).encode(),
        ),
    )

    assert [row["title"] for row in catalog_read.replica_rows("/api/lists/")] == ["One", "Two"]


def test_invalid_pagination_uses_the_same_defaults_as_omitted_fields():
    expected = catalog_read.search_payload({})
    actual = catalog_read.search_payload({"page": "abc", "page_size": "invalid"})
    assert actual["results"] == expected["results"]
    assert actual["next"] is actual["previous"] is None
    assert catalog_read._int(float("inf"), catalog_read.DEFAULT_PAGE_SIZE) == catalog_read.DEFAULT_PAGE_SIZE


def test_sync_error_is_safe_for_public_replica_metadata():
    with db.session_scope() as session:
        session.get(ToolCatalogSyncState, catalog_read.STATE_KEY).last_error = "SELECT private FROM users"
    assert catalog_read.replica_status()["lastError"] == "Catalog synchronization failed."
