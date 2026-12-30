# SPDX-License-Identifier: GPL-3.0-or-later
"""Assert what crosses the database boundary, including the public error flags."""

from contextlib import contextmanager
from datetime import timedelta

import pytest
from sqlalchemy import event
from sqlalchemy.dialects.mysql.mariadb import MariaDBDialect

from backend import (
    api_cache,
    canonical_tools,
    catalog_facets,
    catalog_projection,
    catalog_read,
    community_search,
    db,
    home_payload,
    list_revisions,
    skill_snapshots,
    sync,
    tool_assets,
    tool_facets,
    tool_repository,
    tool_summaries,
)
from backend.models import (
    CanonicalToolCache,
    CatalogFacetValue,
    CatalogToolProjection,
    ListRevisionChange,
    Person,
    ToolAssetCache,
    ToolCatalogSyncState,
    ToolPersonRelationship,
    ToolRelationshipEvidence,
    ToolSummaryCache,
    utcnow,
)


@pytest.fixture(autouse=True)
def database():
    db.configure("sqlite://")
    db.init_schema()


@contextmanager
def _reads():
    # cursor.description reports the result columns, skipping fields used only
    # to filter or order the rows. Capture all SELECTs to spot deferred loads.
    reads = []

    def record(_connection, cursor, statement, _params, context, _executemany):
        if statement.startswith("SELECT"):
            reads.append((statement, {column[0] for column in cursor.description}, context.compiled.statement))

    engine = db.engine()
    event.listen(engine, "after_cursor_execute", record)
    try:
        yield reads
    finally:
        event.remove(engine, "after_cursor_execute", record)


def _tool(name):
    now = utcnow()
    return CanonicalToolCache(
        tool_name=name,
        record={"name": name, "title": name.title(), "extra": "detail"},
        expires_at=now,
        stale_until=now,
    )


def test_detail_search_and_home_select_one_record_shape_per_tool():
    with db.session_scope() as session:
        session.add(_tool("demo"))
    with _reads() as reads:
        assert catalog_read.tool_payload("demo")["extra"] == "detail"
        assert community_tool("demo")["name"] == "demo"
        recent = home_payload._recent_tools()
        assert recent[0]["name"] == "demo"
    canonical = [columns for sql, columns, _ in reads if "FROM canonical_tool_cache" in sql and "count(" not in sql]
    assert canonical == [{"tool_name", "record"}, {"tool_name", "record"}, {"tool_name", "card_record"}]
    assert sum("count(" in sql for sql, _, _ in reads) == 1  # community candidate count only
    assert all("tool_catalog_sync_state" not in sql for sql, _, _ in reads)
    page = catalog_read.search_payload({"view": "card", "ordering": "-modified_date", "include_facets": "false"})
    assert page["count"] == 1 and page["results"] == recent

    with _reads() as reads:
        payload = canonical_tools.tools_by_name(["demo"])["demo"]
        assert canonical_tools.search("demo") == canonical_tools.search(include_archived=True) == [payload]
        assert canonical_tools.records() == [payload]
    assert len(reads) == 4
    for _, columns, _ in reads:
        assert columns == {
            "tool_name",
            "record",
            "source_url",
            "source",
            "sync_status",
            "fetched_at",
            "expires_at",
            "stale_until",
            "last_error",
        }


def community_tool(name):
    with db.session_scope() as session:
        return community_search._text_tool_results(session, name)["strong"][0]["tool"]


def test_private_evidence_stays_out_of_public_search():
    with db.session_scope() as session:
        person = Person(display_name="Demo", canonical_key="display:demo")
        session.add_all([person, _tool("demo")])
        session.flush()
        public_id = person.public_id
        attrs = dict(tool_name="demo", person_id=person.id, relationship_type=sync.PERSON_REL_AUTHOR)
        session.add(ToolPersonRelationship(**attrs, evidence_count=1))
        session.add(ToolRelationshipEvidence(**attrs, observed_name="Example", evidence_payload={"private": True}))
    with _reads() as reads, db.session_scope() as session:
        tools = community_search._relationship_tool_results(session, [{"person": {"id": public_id}}])
    assert tools[0]["relationships"][0]["evidence"][0]["observedName"] == "Example"
    assert len(reads) == 3
    assert reads[1][1] == {"tool_name", "record"}
    assert not {"evidence_payload", "last_error", "evidence_key", "canonical_key", "resolved_at"} & set.union(
        *(columns for _, columns, _ in reads)
    )


def test_projection_and_icon_have_separate_fields(tmp_path, monkeypatch):
    path = tmp_path / "icon.png"
    path.write_bytes(b"icon")
    monkeypatch.setattr(tool_assets, "cache_dir", lambda: tmp_path)
    with db.session_scope() as session:
        session.add(CatalogToolProjection(tool_name="demo", projection_version=catalog_projection.PROJECTION_VERSION))
        session.add(
            ToolAssetCache(
                tool_name="demo", cached_path=str(path), status="ready", content_type="image/png", sha256="hash"
            )
        )
    with _reads() as reads:
        assert catalog_projection.projection_payload("missing") is None
        assert catalog_projection.projection_payload("demo")["asset"]["status"] == "ready"
        assert tool_assets.cached_asset("demo") == (b"icon", "image/png", "hash")
    assert len(reads) == 4
    assert reads[0][1] == reads[1][1]
    assert not {"search_text", "next_attempt_at", "attempts"} & reads[1][1]
    assert reads[2][1] == {"status", "source_url", "source_type", "content_type", "checked_at", "last_error"}
    assert reads[3][1] == {"status", "cached_path", "content_type", "sha256"}


def test_public_metadata_reads_flags_and_only_servable_summaries(monkeypatch):
    now = utcnow()
    monkeypatch.setattr(tool_summaries, "utcnow", lambda: now)
    refresh = []
    monkeypatch.setattr(tool_summaries, "queue_refresh", lambda names, _builder: refresh.extend(names))
    with db.session_scope() as session:
        session.add(
            ToolCatalogSyncState(key=catalog_read.STATE_KEY, last_error="private SQL", recent_pending_tools=["hidden"])
        )
        for name, fresh, stale, error in (("hit", 1, 0, ""), ("stale", 0, 1, "private SQL"), ("expired", -1, 0, None)):
            session.add(
                ToolSummaryCache(
                    tool_name=name,
                    summary={"toolName": name},
                    last_error=error,
                    expires_at=now + timedelta(seconds=fresh),
                    stale_until=now + timedelta(seconds=stale),
                )
            )
    with _reads() as reads:
        assert catalog_read.replica_status(record_count=3)["lastError"] == "Catalog synchronization failed."
        result = tool_summaries.summaries_for(["stale", "hit", "expired", "missing", "stale"], None)
    assert list(result.results) == ["stale", "hit"]
    assert result.cache_meta["hit"]["lastError"] == ""
    assert result.cache_meta["stale"]["lastError"] == tool_summaries.REFRESH_FAILED
    assert result.cache_meta["expired"] == result.cache_meta["missing"] == {"status": "pending"}
    assert refresh == ["stale", "expired", "missing"]
    assert len(reads) == 2
    assert all("last_error" not in columns for _, columns, _ in reads)
    assert not {"recent_pending_tools", "detail_hydration_pending_tools"} & reads[0][1]
    assert "expires_at >" in reads[1][0] and "stale_until >" in reads[1][0]


def test_anonymous_cache_checks_expiry_before_reading_bodies(monkeypatch):
    now = utcnow()
    monkeypatch.setattr(api_cache, "utcnow", lambda: now)
    url = "https://example.org/api/lists/"
    api_cache.put_success(
        url, api_cache.CacheableResponse(200, "application/json", b"[]"), fresh_seconds=10, stale_if_error_seconds=5
    )
    with _reads() as reads:
        assert not api_cache.get(url).stale
        now += timedelta(seconds=10)
        assert api_cache.get(url) is None
        assert api_cache.get(url, allow_stale=True).stale
        now += timedelta(seconds=5)
        assert api_cache.get(url, allow_stale=True) is None
        assert api_cache.get_local(url).body == api_cache.responses_for_path("/api/lists")[0].body == b"[]"
    assert len(reads) == 6
    assert all("expires_at >" in sql for sql, _, _ in reads[:4])
    assert all("stale_until >" in sql for sql, _, _ in reads[2:4])
    assert all(
        not {"last_error", "stale_until", "detail_key", "collection", "path"} & columns for _, columns, _ in reads
    )


def test_facets_cap_each_field_in_sql_with_count_then_value_order():
    limit = catalog_facets.FACET_BUCKET_LIMIT
    with db.session_scope() as session:
        session.add_all([_tool("alpha"), _tool("beta")])
        for field in ("tool_type", "wiki"):
            session.add_all(
                CatalogFacetValue(tool_name="alpha", field=field, value=f"v{i:03}") for i in range(limit + 1)
            )
            session.add(CatalogFacetValue(tool_name="beta", field=field, value=f"v{limit:03}"))
    with _reads() as reads, db.session_scope() as session:
        rows = list(catalog_facets._aggregate_rows(session, catalog_facets.default_population()))
        matches = tool_facets.tools_matching_facets(session, {"wiki": ["v000"]})
    for field in ("tool_type", "wiki"):
        assert [(value, count) for key, value, _, count in rows if key == field] == [
            (f"v{limit:03}", 2),
            *((f"v{i:03}", 1) for i in range(limit - 1)),
        ]
    maria_sql = str(reads[0][2].compile(dialect=MariaDBDialect())).replace("`", "")
    assert "row_number() OVER (PARTITION BY" in maria_sql and "position <=" in maria_sql
    assert len(matches) == 1 and len(reads) == 3
    assert reads[-1][1] == {"tool_name", "field", "value", "confidence_basis_points"}


def test_approved_health_media_and_list_details_exclude_ownership_and_retry_metadata():
    with db.session_scope() as session:
        session.add(ListRevisionChange(revision_id=11, list_id=1, added=["demo"], last_error="private"))
    with _reads() as reads, db.session_scope() as session:
        assert tool_repository.latest_public_health_report(session, "demo") is None
        assert tool_repository.latest_public_health_target(session, "demo") is None
        assert tool_repository.public_media(session, "demo") == []
        assert list_revisions._changes_by_revision([11]) == {11: (["demo"], [])}
    assert len(reads) == 4
    assert all(not {"review_notes", "user_id", "created_by_user_id"} & columns for _, columns, _ in reads)
    assert reads[3][1] == {"revision_id", "added", "removed"}


def test_artifact_detail_limits_enrichment_to_the_requested_published_manifest():
    with db.session_scope() as session:
        for name in ("alpha", "beta"):
            body = f"---\nname: {name}\ndescription: Check tool references\n---\n# Lookup\n".encode()
            bundle = skill_snapshots.build_bundle(
                "https://example.test/skills", f"skills/{name}", "a" * 40, {"SKILL.md": body}
            )
            key, uri = bundle.snapshot.artifact_id, bundle.snapshot.uri
            skill_snapshots.store(
                session, bundle, approve_digest=bundle.snapshot.digest, reviewer="Reviewer", tools=[name]
            )
    with _reads() as reads:
        assert catalog_read.artifact_payload(key)["tool_names"] == ["beta"]
        assert catalog_read.artifact_payload("missing") is None
        with db.session_scope() as session:
            assert len(skill_snapshots.list_skills(session, 0, 1)) == 1
            assert skill_snapshots.get_skill(session, uri)["uri"] == uri
    snapshots = [(sql, columns) for sql, columns, _ in reads if "FROM skill_snapshots" in sql]
    assert len(snapshots) == 4
    assert all("skill_snapshots.artifact_id =" in sql for sql, _ in snapshots[:2])
    assert all("analysis" not in columns for _, columns in snapshots[2:])
