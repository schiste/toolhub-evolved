# SPDX-License-Identifier: GPL-3.0-or-later
"""Executable examples for request projections and bounded catalog reads."""

import sys
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from tools.check_catalog_payload import READS, violations


def test_rejects_wide_reads_while_ignoring_locked_writes(tmp_path):
    path = tmp_path / "catalog_read.py"
    path.write_text("""def tool_payload(s, key):
    s.get(CanonicalToolCache, key)
    s.query(CanonicalToolCache)
    select(CanonicalToolCache.record, CanonicalToolCache.search_text)
    select(CanonicalToolCache).options(load_only(CanonicalToolCache.record))
    select(CanonicalToolCache).options(load_only(CanonicalToolCache.card_record, raiseload=True))
    select(CanonicalToolCache).options(load_only(CanonicalToolCache.record, raiseload=True))
    return s.execute(select(CanonicalToolCache.tool_name, CanonicalToolCache.record))
def save(s, key):
    return s.get(CanonicalToolCache, key, with_for_update=True)
""")
    start = time.perf_counter()
    findings = violations(path)
    assert time.perf_counter() - start < 2
    assert len(findings) == 5
    assert all(f"{path}:{line} tool_payload" in error for line, error in enumerate(findings, 2))


def test_scope_of_options_covers_only_the_annotated_query(tmp_path):
    path = tmp_path / "community_search.py"
    path.write_text("""PERSON = load_only(Person.id, raiseload=True)
def _relationship_tool_results(session):
    select(Person, ToolPersonRelationship).options(PERSON)
    select(Person, ToolPersonRelationship).options(PERSON, load_only(ToolPersonRelationship.tool_name, raiseload=True))
    select(ToolRelationshipEvidence).options(load_only(ToolRelationshipEvidence.evidence_payload, raiseload=True))
    return session.get(Person, 1, options=[load_only(Person.id, raiseload=True)])
""")
    findings = violations(path)
    assert len(findings) == 2
    assert "ToolPersonRelationship" in findings[0]
    assert "ToolRelationshipEvidence" in findings[1]


@pytest.mark.parametrize(
    ("module", "reader", "bad", "good"),
    [
        ("catalog_read", "artifact_payload", "public_artifacts(s)", "public_artifacts(s, artifact_id=artifact_id)"),
        ("skill_snapshots", "public_artifacts", "query.all()", "query.where(SkillSnapshot.artifact_id == artifact_id)"),
        (
            "catalog_facets",
            "_aggregate_rows",
            "select(counts)",
            "select(counts).where(counts.c.position <= FACET_BUCKET_LIMIT)",
        ),
        (
            "home_payload",
            "_recent_tools",
            "catalog_read.search_payload(params)",
            "catalog_read.search_payload(params, results_only=True)",
        ),
        ("api_cache", "get", "s.get(ApiCache, key)", "select(ApiCache.body).where(ApiCache.expires_at > now)"),
        (
            "tool_summaries",
            "_rows_by_name",
            "select(ToolSummaryCache)",
            "select(ToolSummaryCache.summary).where(ToolSummaryCache.expires_at > now)",
        ),
        (
            "tool_repository",
            "latest_public_health_core_statement",
            "approved_reports()",
            "approved_reports().options(load_only(SourceAnalysisReport.report, raiseload=True))",
        ),
    ],
)
def test_bounded_calls(tmp_path, module, reader, bad, good):
    path = tmp_path / f"{module}.py"
    path.write_text(f"def {reader}():\n    return {bad}\n")
    assert violations(path)
    path.write_text(f"def {reader}():\n    return {good}\n")
    assert violations(path) == []


def test_populations_require_a_projection_before_execution(tmp_path):
    path = tmp_path / "canonical_tools.py"
    source = "def search():\n    return catalog_facets.default_population()"
    path.write_text(source)
    assert violations(path)
    path.write_text(source + ".options(load_only(CanonicalToolCache.record, raiseload=True))")
    assert violations(path) == []


def test_catalog_readers():
    assert not [error for name in READS for error in violations(ROOT / "proxy/backend" / f"{name}.py")]
